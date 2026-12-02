"""Landsight engine: raport satelitarny dla dowolnego punktu w Polsce.

compute_report(lat, lon) -> (report: dict, layers: dict[nazwa_pliku, bytes])

Źródła (wszystkie publiczne, bez kluczy):
  Sentinel-2 L2A COG (AWS Open Data, bucket sentinel-cogs), ESA WorldCover 2021,
  Copernicus DEM GLO-30, JRC Global Surface Water 1984-2021.
Dane czytamy fragmentami (HTTP range requests), nie pobieramy całych scen.
"""
from __future__ import annotations

import concurrent.futures as cf
import datetime as dt
import io
import math
import os
import re
import threading
import time

import mgrs
import numpy as np
import rasterio
import requests
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_bounds
from rasterio.windows import from_bounds
from requests.adapters import HTTPAdapter, Retry
from scipy import ndimage

# ---------------------------------------------------------------- konfiguracja
for k, v in {
    "AWS_NO_SIGN_REQUEST": "YES", "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.TIF,.tiff", "GDAL_HTTP_MULTIRANGE": "YES",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_HTTP_MAX_RETRY": "4", "GDAL_HTTP_RETRY_DELAY": "1",
    "VSI_CACHE": "TRUE", "GDAL_CACHEMAX": "256",
}.items():
    os.environ.setdefault(k, v)
for ca in ("/root/.ccr/ca-bundle.crt",):  # środowiska z proxy TLS
    if os.path.exists(ca):
        os.environ.setdefault("CURL_CA_BUNDLE", ca)

S2 = "https://sentinel-cogs.s3.us-west-2.amazonaws.com"
HALF, RES = 2000, 10                      # obszar 4 x 4 km, piksel 10 m
N = 2 * HALF // RES                       # 400 px
CLEAR, SNOW = (4, 5, 6), (11,)            # klasy SCL: roślinność, grunt/zabudowa, woda; śnieg
SUMMER = ("06", "07", "08")
POLAND = (49.0, 14.1, 54.9, 24.2)         # lat_min, lon_min, lat_max, lon_max
WC_CLASSES = {10: "Las", 20: "Zarośla", 30: "Łąki i trawy", 40: "Uprawy", 50: "Zabudowa", 60: "Grunt odsłonięty",
              70: "Śnieg i lód", 80: "Woda", 90: "Mokradła", 95: "Namorzyny", 100: "Mchy i porosty"}
# Zdarzenia powodziowe sprawdzane automatycznie (okno sceny "po", okno sceny "przed", obszar lat/lon)
EVENTS = [dict(id="2024-09", name="Powódź, wrzesień 2024", post=("20240916", "20240926"), pre=("20240801", "20240914"),
               bbox=(49.6, 15.0, 51.9, 19.2))]
ENGINE_VERSION = "0.4.0"

_session = requests.Session()
_session.mount("https://", HTTPAdapter(max_retries=Retry(total=5, backoff_factor=0.8, status_forcelist=[429, 500, 502, 503, 504]),
                                       pool_maxsize=48))
_list_cache: dict = {}
_info_cache: dict = {}
_cache_lock = threading.Lock()


class EngineError(Exception):
    """Błąd zrozumiały dla użytkownika (np. punkt poza Polską, brak bezchmurnych scen)."""


def pmap(fn, items, workers=16):
    with cf.ThreadPoolExecutor(workers) as ex:
        return list(ex.map(fn, items))


# ---------------------------------------------------------------- geometria
def make_aoi(lat: float, lon: float) -> dict:
    zone = int((lon + 180) // 6) + 1
    epsg = 32600 + zone
    x, y = Transformer.from_crs(4326, epsg, always_xy=True).transform(lon, lat)
    x, y = round(x / RES) * RES, round(y / RES) * RES
    return dict(epsg=epsg, bounds=(x - HALF, y - HALF, x + HALF, y + HALF), cx=x, cy=y, lat=lat, lon=lon)


def grid(a):
    return from_origin(a["bounds"][0], a["bounds"][3], RES, RES)


def aoi_lonlat_bbox(a, pad=0.0):
    b = transform_bounds(a["epsg"], 4326, *a["bounds"], densify_pts=21)
    return b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad


def candidate_tiles(a) -> list[str]:
    """Kafle MGRS obejmujące środek i narożniki obszaru (obszar przy granicy kafla bierze z kilku)."""
    lo0, la0, lo1, la1 = aoi_lonlat_bbox(a)
    m = mgrs.MGRS()
    pts = [(a["lat"], a["lon"]), (la0, lo0), (la0, lo1), (la1, lo0), (la1, lo1)]
    tiles = []
    for la, lo in pts:
        t = m.toMGRS(la, lo, MGRSPrecision=0)
        if t not in tiles:
            tiles.append(t)
    return tiles


# ---------------------------------------------------------------- katalog scen
def list_scenes(tile: str, year: int, month: int) -> list[str]:
    prefix = f"sentinel-s2-l2a-cogs/{int(tile[:2])}/{tile[2]}/{tile[3:5]}/{year}/{month}/"
    with _cache_lock:
        if prefix in _list_cache:
            return _list_cache[prefix]
    r = _session.get(S2, params={"list-type": 2, "prefix": prefix, "delimiter": "/"}, timeout=60)
    r.raise_for_status()
    out = re.findall(r"<Prefix>(" + re.escape(prefix) + r"[^<]+)/</Prefix>", r.text)
    with _cache_lock:
        _list_cache[prefix] = out
    return out


def scene_info(prefix: str) -> dict:
    with _cache_lock:
        if prefix in _info_cache:
            return _info_cache[prefix]
    name = prefix.split("/")[-1]
    try:
        p = _session.get(f"{S2}/{prefix}/{name}.json", timeout=60).json()["properties"]
        out = dict(cloud=p.get("eo:cloud_cover", 100), cov=100 - p.get("s2:nodata_pixel_percentage", 100))
    except Exception:
        out = dict(cloud=100, cov=0)
    with _cache_lock:
        _info_cache[prefix] = out
    return out


def scene_date(prefix: str) -> str:
    return prefix.split("/")[-1].split("_")[2]


# ---------------------------------------------------------------- odczyt rastrów
def read_band(prefix: str, band: str, a: dict, resampling=Resampling.bilinear) -> np.ndarray:
    """Pasmo Sentinel-2 przycięte do obszaru i przeliczone na siatkę 10 m (także z innej strefy UTM)."""
    with rasterio.open(f"/vsicurl/{S2}/{prefix}/{band}.tif") as src:
        b = transform_bounds(a["epsg"], src.crs, *a["bounds"], densify_pts=11)
        win = from_bounds(b[0] - 60, b[1] - 60, b[2] + 60, b[3] + 60, src.transform).round_offsets().round_lengths()
        data = src.read(1, window=win, boundless=True, fill_value=0)
        wtr, crs = src.window_transform(win), src.crs
    dst = np.zeros((N, N), np.float32)
    reproject(data.astype(np.float32), dst, src_transform=wtr, src_crs=crs, dst_transform=grid(a), dst_crs=a["epsg"],
              resampling=resampling, src_nodata=0, dst_nodata=0)
    return dst


def read_tci(prefix: str, a: dict) -> np.ndarray:
    with rasterio.open(f"/vsicurl/{S2}/{prefix}/TCI.tif") as src:
        b = transform_bounds(a["epsg"], src.crs, *a["bounds"], densify_pts=11)
        win = from_bounds(b[0] - 60, b[1] - 60, b[2] + 60, b[3] + 60, src.transform).round_offsets().round_lengths()
        data = src.read(window=win, boundless=True, fill_value=0)
        wtr, crs = src.window_transform(win), src.crs
    out = np.zeros((3, N, N), np.uint8)
    for i in range(3):
        reproject(data[i], out[i], src_transform=wtr, src_crs=crs, dst_transform=grid(a), dst_crs=a["epsg"],
                  resampling=Resampling.bilinear)
    return out


def read_global_mosaic(urls: list[str], a: dict, resampling, dtype, nodata) -> np.ndarray:
    """Fragment warstwy globalnej (EPSG:4326) złożony z kilku kafli, jeśli obszar leży na ich granicy."""
    dst = np.full((N, N), nodata if nodata is not None else 0, dtype)
    for url in urls:
        try:
            with rasterio.open("/vsicurl/" + url) as src:
                b = transform_bounds(a["epsg"], src.crs, *a["bounds"], densify_pts=21)
                pad = 0.01
                win = from_bounds(b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad, src.transform).round_offsets().round_lengths()
                fill = src.nodata if src.nodata is not None else (nodata if nodata is not None else 0)
                data = src.read(1, window=win, boundless=True, fill_value=fill)
                part = np.full((N, N), nodata if nodata is not None else 0, dtype)
                reproject(data, part, src_transform=src.window_transform(win), src_crs=src.crs, dst_transform=grid(a),
                          dst_crs=a["epsg"], resampling=resampling, src_nodata=src.nodata if src.nodata is not None else nodata,
                          dst_nodata=nodata)
        except rasterio.errors.RasterioIOError:
            continue  # kafel nie istnieje (np. morze)
        hole = dst == (nodata if nodata is not None else 0)
        dst[hole] = part[hole]
    return dst


def _tiles_ll(a, step, pad=0.02):
    lo0, la0, lo1, la1 = aoi_lonlat_bbox(a, pad)
    out = []
    for la in sorted({math.floor(la0 / step) * step, math.floor(la1 / step) * step}):
        for lo in sorted({math.floor(lo0 / step) * step, math.floor(lo1 / step) * step}):
            out.append((int(la), int(lo)))
    return out


def worldcover_urls(a):
    return [f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N{la:02d}E{lo:03d}_Map.tif"
            for la, lo in _tiles_ll(a, 3)]


def dem_urls(a):
    out = []
    for la, lo in _tiles_ll(a, 1):
        t = f"Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM"
        out.append(f"https://copernicus-dem-30m.s3.amazonaws.com/{t}/{t}.tif")
    return out


def gsw_urls(a):
    lo0, la0, lo1, la1 = aoi_lonlat_bbox(a, 0.02)
    out = []
    for lo in sorted({math.floor(lo0 / 10) * 10, math.floor(lo1 / 10) * 10}):
        for la in sorted({math.ceil(la0 / 10) * 10, math.ceil(la1 / 10) * 10}):
            out.append(f"https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_{lo}E_{la}Nv1_4_2021.tif")
    return out


# ---------------------------------------------------------------- kodowanie warstw
def png_gray(arr) -> bytes:
    b = io.BytesIO()
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "L").save(b, "PNG", optimize=True)
    return b.getvalue()


def jpg_rgb(rgb3) -> bytes:
    x = rgb3.astype(np.float32) / 255.0
    x = np.clip((x - 0.02) / 0.62, 0, 1) ** 0.85           # wspólny stretch dla wszystkich lat
    b = io.BytesIO()
    Image.fromarray((np.moveaxis(x, 0, -1) * 255).astype(np.uint8)).save(b, "JPEG", quality=84, optimize=True)
    return b.getvalue()


def disk(py, px, radius_m):
    yy, xx = np.mgrid[0:N, 0:N]
    return ((yy - py) ** 2 + (xx - px) ** 2) * RES * RES <= radius_m ** 2


# ---------------------------------------------------------------- główna funkcja
def compute_report(lat: float, lon: float, *, years=range(2018, 2026), months=range(4, 10), label: str | None = None,
                   progress=None, workers: int = 16, pin: tuple[float, float] | None = None):
    """Liczy raport. progress(stage, fraction) jest wołane w trakcie (stage: list|clouds|ndvi|layers|scores)."""
    t_start = time.time()
    say = progress or (lambda s, f: None)
    if not (POLAND[0] <= lat <= POLAND[2] and POLAND[1] <= lon <= POLAND[3]):
        raise EngineError("outside_poland")
    a = make_aoi(lat, lon)
    plon, plat = pin or (lon, lat)
    X, Y = Transformer.from_crs(4326, a["epsg"], always_xy=True).transform(plon, plat)
    py, px = int((a["bounds"][3] - Y) / RES), int((X - a["bounds"][0]) / RES)
    b250, b500, b1k = disk(py, px, 250), disk(py, px, 500), disk(py, px, 1000)

    # 1. katalog scen ze wszystkich kafli obejmujących obszar
    say("list", 0.0)
    tiles = candidate_tiles(a)
    jobs = [(t, y, m) for t in tiles for y in years for m in months]
    lists = pmap(lambda j: list_scenes(*j), jobs, workers)
    bydate: dict[str, list[str]] = {}
    for lst in lists:
        for p in lst:
            bydate.setdefault(scene_date(p) + "_" + p.split("/")[-1].split("_")[1], []).append(p)
    cands = [sorted(v)[-1] for v in bydate.values()]          # najnowsze przetworzenie danej sceny
    infos = pmap(scene_info, cands, workers)
    pre = [p for p, i in zip(cands, infos) if i["cloud"] < 60 and i["cov"] > 15]
    say("list", 1.0)

    # 2. maska chmur SCL dla samego obszaru
    done = [0]

    def scl(p):
        try:
            s = read_band(p, "SCL", a, Resampling.nearest)
            v = s > 0
            r = dict(valid=float(v.mean()), clear=float(np.isin(s, CLEAR).sum() / max(v.sum(), 1)), snow=float(np.isin(s, SNOW).mean()))
        except Exception:
            r = dict(valid=0, clear=0, snow=0)
        done[0] += 1
        say("clouds", done[0] / max(len(pre), 1))
        return r

    stats = pmap(scl, pre, workers)
    scenes, seen = [], set()
    for p, s in sorted(zip(pre, stats), key=lambda x: scene_date(x[0])):
        d = scene_date(p)
        if s["valid"] > 0.99 and s["clear"] > 0.97 and s["snow"] < 0.01 and d not in seen:
            seen.add(d)
            scenes.append(dict(prefix=p, date=d, clear=s["clear"]))
    if len(scenes) < 6:
        raise EngineError("too_few_scenes")

    # 3. NDVI z każdej czystej sceny
    done[0] = 0

    def ndvi(s):
        red, nir = read_band(s["prefix"], "B04", a), read_band(s["prefix"], "B08", a)
        done[0] += 1
        say("ndvi", done[0] / len(scenes))
        return np.clip((nir - red) / np.maximum(nir + red, 1), -1, 1).astype(np.float16)

    ndvis = pmap(ndvi, scenes, workers)
    layers: dict[str, bytes] = {}
    series = [dict(d=f"{s['date'][:4]}-{s['date'][4:6]}-{s['date'][6:]}", aoi=round(float(v.astype(np.float32).mean()), 3),
                   near=round(float(v.astype(np.float32)[b500].mean()), 3), scene=s["prefix"].split("/")[-1])
              for s, v in zip(scenes, ndvis)]

    # 4. kompozycje letnie per rok
    say("layers", 0.0)
    yearly, rgb_years, best_by_year = {}, [], {}
    for y in sorted({s["date"][:4] for s in scenes}):
        ss = [(s, v) for s, v in zip(scenes, ndvis) if s["date"][:4] == y and s["date"][4:6] in SUMMER]
        if not ss:
            continue
        yearly[y] = np.median(np.stack([v.astype(np.float32) for _, v in ss]), axis=0)
        best_by_year[y] = (sorted(ss, key=lambda sv: abs(int(sv[0]["date"][4:8]) - 715) / 30 + (1 - sv[0]["clear"]) * 600)[0][0], len(ss))
    if len(yearly) < 3:
        raise EngineError("too_few_scenes")
    tcis = pmap(lambda y: read_tci(best_by_year[y][0]["prefix"], a), list(yearly), workers)
    for y, rgb in zip(yearly, tcis):
        best, n_ = best_by_year[y]
        layers[f"rgb_{y}.jpg"] = jpg_rgb(rgb)
        layers[f"ndvi_{y}.png"] = png_gray((yearly[y] + 1) * 127.5)
        rgb_years.append(dict(year=int(y), scene=best["prefix"].split("/")[-1],
                              date=f"{best['date'][:4]}-{best['date'][4:6]}-{best['date'][6:]}", n=n_))
    say("layers", 0.4)

    # 5. warstwy globalne
    wc, dem, gsw = pmap(lambda f: f(), [
        lambda: read_global_mosaic(worldcover_urls(a), a, Resampling.nearest, np.uint8, 0),
        lambda: read_global_mosaic(dem_urls(a), a, Resampling.bilinear, np.float32, -32767.0),
        lambda: read_global_mosaic(gsw_urls(a), a, Resampling.nearest, np.uint8, 255),
    ], 3)
    dem = np.where(dem <= -1000, np.nan, dem)
    dem = np.where(np.isnan(dem), np.nanmedian(dem) if np.isfinite(dem).any() else 0, dem).astype(np.float32)
    gsw = np.where(gsw > 100, 0, gsw)
    layers["landcover.png"] = png_gray(wc)
    layers["water.png"] = png_gray(gsw)
    dmin, dmax = float(dem.min()), float(dem.max())
    layers["dem.png"] = png_gray(np.round((dem - dmin) / max(dmax - dmin, 1) * 255))
    say("layers", 0.7)

    # 6. teren, woda, HAND, zmiany, upał
    gy, gx = np.gradient(ndimage.gaussian_filter(dem, 1.5), RES)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    water = (gsw > 40) | (wc == 80)
    water = ndimage.binary_opening(water, iterations=1) | (gsw > 75)
    if water.any():
        dist, (iy, ix) = ndimage.distance_transform_edt(~water, return_indices=True)
        wlev = np.where(water, np.minimum(dem, ndimage.minimum_filter(np.where(water, dem, 1e4), size=5)), 1e4)
        hand = np.clip(dem - wlev[iy, ix], 0, None)
        dist = dist * RES
    else:
        hand, dist = np.full_like(dem, 50.0), np.full_like(dem, 5000.0)
    flood_idx = np.clip(1 - hand / 7.0, 0, 1) * np.exp(-dist / 700.0)
    flood_idx = np.where(water, 0, ndimage.gaussian_filter(flood_idx, 1))
    layers["flood.png"] = png_gray(np.round(flood_idx * 255))

    ys = list(yearly)
    y0, y1 = ys[0], ys[-1]
    d = yearly[y1] - yearly[y0]
    loss = ndimage.binary_opening((d < -0.22) & (yearly[y0] > 0.45), iterations=1)
    gain = ndimage.binary_opening((d > 0.22) & (yearly[y1] > 0.45), iterations=1)
    layers["change.png"] = png_gray(np.clip(128 + d * 160, 0, 255))
    lab, nlab = ndimage.label(loss)
    patches = []
    if nlab:
        sizes = ndimage.sum(loss, lab, range(1, nlab + 1))
        cms = ndimage.center_of_mass(loss, lab, range(1, nlab + 1))
        for sz, (cy_, cx_) in zip(sizes, cms):
            if sz * RES * RES >= 4000:
                patches.append(dict(x=round(cx_ / N, 4), y=round(cy_ / N, 4), ha=round(float(sz) * RES * RES / 1e4, 1)))
    patches.sort(key=lambda p: -p["ha"])
    sealed = []
    for y in ys:
        lo = ndimage.binary_opening((yearly[y0] - yearly[y] > 0.22) & (yearly[y0] > 0.45), iterations=1)
        sealed.append(dict(year=int(y), lost=round(float(lo.sum()) * RES * RES / 1e4, 1),
                           green=round(float((yearly[y][b1k] > 0.5).mean() * 100), 1)))

    last = yearly[y1]
    imperv = ndimage.uniform_filter(np.clip((0.6 - last) / 0.5, 0, 1), 15)
    bfrac = ndimage.uniform_filter((wc == 50).astype(np.float32), 25)
    heat = np.clip(0.55 * imperv + 0.45 * bfrac, 0, 1)
    heat = np.where(water, heat * 0.3, heat)
    layers["heat.png"] = png_gray(np.round(heat * 255))
    say("layers", 0.85)

    # 7. zdarzenia powodziowe (jeśli punkt leży w obszarze zdarzenia)
    event = None
    for ev in EVENTS:
        la0, lo0, la1, lo1 = ev["bbox"]
        if not (la0 <= lat <= la1 and lo0 <= lon <= lo1):
            continue
        event = detect_flood(ev, a, tiles, scenes, water, b500, b250, workers, layers)
        if event:
            break

    # 8. wskaźniki i oceny
    say("scores", 0.0)
    comp = {}
    for code, name in WC_CLASSES.items():
        pn, pa = float((wc[b500] == code).mean() * 100), float((wc == code).mean() * 100)
        if pa > 0.3 or pn > 0.3:
            comp[name] = dict(code=code, near=round(pn, 1), aoi=round(pa, 1))
    green500 = float((last[b500] > 0.5).mean() * 100)
    green_first = float((yearly[y0][b500] > 0.5).mean() * 100)
    land250 = b250 & ~water
    hand_pt = float(np.percentile(hand[land250], 10)) if land250.any() else 0.0
    slope_pt = float(np.percentile(slope[b250], 75))
    heat_pt = float(heat[b500].mean())
    chg_1k = float(((loss | gain) & b1k).sum() / b1k.sum() * 100)
    flood_risk = float(np.clip(np.percentile(flood_idx[b250], 75) * 1.4, 0, 1))
    if event and event["near_pct"] > 2:
        flood_risk = max(flood_risk, 0.85)
    sc = dict(flood=round(100 * (1 - flood_risk)), heat=round(100 * (1 - float(np.clip(heat_pt * 1.15, 0, 1)))),
              green=round(float(np.clip(green500 / 55, 0, 1)) * 100),
              terrain=round(100 * float(np.clip(1 - max(slope_pt - 8, 0) / 22, 0, 1))),
              stability=round(100 * float(np.clip(1 - chg_1k / 18, 0, 1))))
    total = round(sc["flood"] * 0.32 + sc["heat"] * 0.2 + sc["green"] * 0.2 + sc["terrain"] * 0.16 + sc["stability"] * 0.12)
    if sc["flood"] < 40:
        total = min(total, 55)
    sc["total"] = total

    report = dict(
        id=f"r-{round(lat * 1e4)}-{round(lon * 1e4)}", name=label or f"{lat:.4f}, {lon:.4f}", addr=label or "", kind="",
        lat=round(lat, 5), lon=round(lon, 5), pin=[round(px / N, 4), round(py / N, 4)],
        tile=tiles[0], epsg=a["epsg"], bounds=a["bounds"], size_m=2 * HALF, px=N,
        years=rgb_years, first=int(y0), last=int(y1),
        dem=dict(min=round(dmin, 1), max=round(dmax, 1), at=round(float(dem[py, px]), 1)),
        series=series, sealed=sealed, landcover=comp, patches=patches[:8], event=event,
        metrics=dict(green500=round(green500, 1), green_first=round(green_first, 1), hand=round(hand_pt, 1),
                     water_dist=round(float(dist[py, px])), gsw_near=round(float((gsw[b500] > 20).mean() * 100), 1),
                     slope=round(slope_pt, 1), heat=round(heat_pt, 3), heat_aoi=round(float(heat.mean()), 3),
                     change_1k=round(chg_1k, 1), loss_ha=round(float(loss.sum()) * RES * RES / 1e4, 1),
                     gain_ha=round(float(gain.sum()) * RES * RES / 1e4, 1), n_scenes=len(scenes)),
        scores=sc, generated=dt.date.today().isoformat(), engine=ENGINE_VERSION,
        compute_s=round(time.time() - t_start, 1), dynamic=True,
    )
    say("scores", 1.0)
    return report, layers


def detect_flood(ev, a, tiles, scenes, water, b500, b250, workers, layers):
    """Szuka bezchmurnej sceny tuż po zdarzeniu i porównuje MNDWI ze sceną sprzed zdarzenia."""
    pre = [s for s in scenes if ev["pre"][0] <= s["date"] < ev["pre"][1]]
    if not pre:
        return None
    pre = pre[-1]
    y, mths = int(ev["post"][0][:4]), sorted({int(ev["post"][0][4:6]), int(ev["post"][1][4:6])})
    posts = [p for t in tiles for m in mths for p in list_scenes(t, y, m) if ev["post"][0] <= scene_date(p) <= ev["post"][1]]
    # wszystkie sceny po zdarzeniu, które widzą choć połowę obszaru bez chmur (także krawędź pasa przelotu)
    def check(p):
        try:
            s = read_band(p, "SCL", a, Resampling.nearest)
        except Exception:
            return None
        ok = np.isin(s, CLEAR)
        return (p, ok) if ok.mean() > 0.5 else None

    usable = [u for u in pmap(check, sorted(set(posts), key=scene_date), workers) if u]
    if not usable:
        return None

    def mndwi(prefix):
        g, sw = read_band(prefix, "B03", a), read_band(prefix, "B11", a)
        return (g - sw) / np.maximum(g + sw, 1)

    w_pre = mndwi(pre["prefix"])
    fl = np.zeros((N, N), bool)
    per_scene = []
    for (p, ok), w_post in zip(usable, pmap(lambda u: mndwi(u[0]), usable, workers)):
        m = ndimage.binary_opening((w_post > 0.05) & (w_pre < 0.0) & ~water & ok, iterations=1)
        per_scene.append((int(m.sum()), p))
        fl |= m
    ha = float(fl.sum()) * RES * RES / 1e4
    if ha < 1.0:
        return None
    best = max(per_scene)[1]                    # do podglądu: scena, która pokazuje najwięcej wody
    layers["event.png"] = png_gray(fl * 255)
    layers["rgb_event.jpg"] = jpg_rgb(read_tci(best, a))
    layers["rgb_event_pre.jpg"] = jpg_rgb(read_tci(pre["prefix"], a))
    dd = scene_date(best)
    return dict(id=ev["id"], name=ev["name"], date=f"{dd[:4]}-{dd[4:6]}-{dd[6:]}", scene=best.split("/")[-1],
                scenes=[p.split("/")[-1] for _, p in sorted(per_scene, key=lambda x: scene_date(x[1]))],
                pre=pre["prefix"].split("/")[-1], pre_date=f"{pre['date'][:4]}-{pre['date'][4:6]}-{pre['date'][6:]}",
                ha=round(ha, 1), near_pct=round(float(fl[b500].mean() * 100), 1), at_point=bool(fl[b250].mean() > 0.05))
