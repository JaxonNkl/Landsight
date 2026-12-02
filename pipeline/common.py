"""Wspólne narzędzia pipeline'u Landsight: lokalizacje, AOI, dostęp do COG-ów."""
import os, json, re, concurrent.futures as cf
import numpy as np, requests, mgrs, rasterio
from requests.adapters import HTTPAdapter, Retry
_sess = requests.Session()
_sess.mount("https://", HTTPAdapter(max_retries=Retry(total=6, backoff_factor=1, status_forcelist=[500,502,503,504]), pool_maxsize=32))
requests.get = _sess.get
from rasterio.windows import from_bounds
from rasterio.warp import reproject, Resampling, transform_bounds
from rasterio.transform import from_origin
from pyproj import Transformer

os.environ.setdefault("AWS_NO_SIGN_REQUEST", "YES")
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif,.TIF,.tiff")
os.environ.setdefault("GDAL_HTTP_MULTIRANGE", "YES")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
os.environ.setdefault("CURL_CA_BUNDLE", "/root/.ccr/ca-bundle.crt")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "4")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "1")

HERE = os.path.dirname(__file__)
CACHE = os.path.join(HERE, "cache")
os.makedirs(CACHE, exist_ok=True)

S2 = "https://sentinel-cogs.s3.us-west-2.amazonaws.com"
HALF = 2000  # AOI 4 x 4 km
RES = 10

LOCATIONS = json.load(open(os.path.join(HERE, "locations.json")))


def aoi(loc):
    """Zwraca (epsg, bounds UTM, tile id) dla lokalizacji."""
    tile = mgrs.MGRS().toMGRS(loc["lat"], loc["lon"], MGRSPrecision=0)
    zone, band, sq = int(tile[:2]), tile[2], tile[3:5]
    epsg = 32600 + zone
    x, y = Transformer.from_crs(4326, epsg, always_xy=True).transform(loc["lon"], loc["lat"])
    x, y = round(x / RES) * RES, round(y / RES) * RES
    return dict(epsg=epsg, bounds=(x - HALF, y - HALF, x + HALF, y + HALF), tile=tile,
                zone=zone, band=band, sq=sq, cx=x, cy=y)


def grid(a):
    n = 2 * HALF // RES
    return from_origin(a["bounds"][0], a["bounds"][3], RES, RES), n


def list_scenes(a, year, month):
    prefix = f"sentinel-s2-l2a-cogs/{a['zone']}/{a['band']}/{a['sq']}/{year}/{month}/"
    fn = os.path.join(CACHE, prefix.replace("/", "_") + ".json")
    if os.path.exists(fn):
        return json.load(open(fn))
    r = requests.get(S2, params={"list-type": 2, "prefix": prefix, "delimiter": "/"}, timeout=60)
    out = re.findall(r"<Prefix>(" + re.escape(prefix) + r"[^<]+)/</Prefix>", r.text)
    json.dump(out, open(fn, "w"))
    return out


def tile_info(prefix):
    fn = os.path.join(CACHE, "ti_" + prefix.split("/")[-1] + ".json")
    if os.path.exists(fn):
        return json.load(open(fn))
    try:
        name = prefix.split("/")[-1]
        d = requests.get(f"{S2}/{prefix}/{name}.json", timeout=60).json()["properties"]
        out = dict(cloud=d.get("eo:cloud_cover", 100), cov=100 - d.get("s2:nodata_pixel_percentage", 100),
                   date=d.get("datetime"))
    except Exception:
        out = dict(cloud=100, cov=0)
    json.dump(out, open(fn, "w"))
    return out


def read_band(prefix, band, a, resampling=Resampling.bilinear):
    """Czyta pasmo z COG Sentinel-2 przycięte i przeskalowane do siatki AOI (10 m)."""
    url = f"/vsicurl/{S2}/{prefix}/{band}.tif"
    tr, n = grid(a)
    with rasterio.open(url) as src:
        b = a["bounds"]
        win = from_bounds(b[0] - 40, b[1] - 40, b[2] + 40, b[3] + 40, src.transform).round_offsets().round_lengths()
        data = src.read(1, window=win, boundless=True, fill_value=0)
        wtr = src.window_transform(win)
    dst = np.zeros((n, n), np.float32)
    reproject(data.astype(np.float32), dst, src_transform=wtr, src_crs=a["epsg"], dst_transform=tr,
              dst_crs=a["epsg"], resampling=resampling)
    return dst


def read_global(url, a, resampling=Resampling.bilinear, dtype=np.float32, nodata=None):
    """Czyta fragment globalnej warstwy (EPSG:4326) i reprojektuje na siatkę AOI."""
    tr, n = grid(a)
    with rasterio.open("/vsicurl/" + url) as src:
        b = transform_bounds(a["epsg"], src.crs, *a["bounds"], densify_pts=21)
        pad = 0.01
        win = from_bounds(b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad, src.transform).round_offsets().round_lengths()
        data = src.read(1, window=win, boundless=True, fill_value=src.nodata or 0)
        wtr = src.window_transform(win)
        crs = src.crs
    dst = np.zeros((n, n), dtype)
    reproject(data, dst, src_transform=wtr, src_crs=crs, dst_transform=tr, dst_crs=a["epsg"], resampling=resampling,
              src_nodata=nodata, dst_nodata=nodata)
    return dst


def pmap(fn, items, workers=16):
    with cf.ThreadPoolExecutor(workers) as ex:
        return list(ex.map(fn, items))
