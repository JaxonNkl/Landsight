"""Krok 2: warstwy i wskaźniki dla raportu Landsight (dla każdej lokalizacji z katalogu)."""
import sys, json, os, math, datetime as dt
import numpy as np
from PIL import Image
from scipy import ndimage
import rasterio
from rasterio.enums import Resampling
from common import *
from extract_s2 import ndvi_arr

OUT = os.path.join(HERE, "..", "site", "data")
SUMMER = ("06", "07", "08")
WC_CLASSES = {10: "Las", 20: "Zarośla", 30: "Łąki i trawy", 40: "Uprawy", 50: "Zabudowa", 60: "Grunt odsłonięty",
              70: "Śnieg i lód", 80: "Woda", 90: "Mokradła", 95: "Namorzyny", 100: "Mchy i porosty"}


def npcache(key, fn):
    p = os.path.join(CACHE, key + ".npy")
    if os.path.exists(p):
        return np.load(p)
    arr = fn()
    np.save(p, arr)
    return arr


def read_tci(prefix, a):
    url = f"/vsicurl/{S2}/{prefix}/TCI.tif"
    tr, n = grid(a)
    out = np.zeros((3, n, n), np.uint8)
    with rasterio.open(url) as src:
        b = a["bounds"]
        win = rasterio.windows.from_bounds(*b, src.transform).round_offsets().round_lengths()
        out = src.read(window=win, out_shape=(3, n, n), resampling=Resampling.bilinear)
    return out


def tone(rgb):
    """Delikatny, wspólny dla wszystkich lat stretch, by obrazy wyglądały spójnie."""
    x = rgb.astype(np.float32) / 255.0
    x = np.clip((x - 0.02) / 0.62, 0, 1) ** 0.85
    return (x * 255).astype(np.uint8)


def save_gray(arr, path):
    Image.fromarray(arr.astype(np.uint8), "L").save(path, optimize=True)


PIN = None


def buffer_mask(n, radius_m):
    yy, xx = np.mgrid[0:n, 0:n]
    py, px = PIN
    return ((yy - py) ** 2 + (xx - px) ** 2) * RES * RES <= radius_m ** 2


def wc_url(lat, lon):
    la, lo = int(math.floor(lat / 3) * 3), int(math.floor(lon / 3) * 3)
    return f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N{la:02d}E{lo:03d}_Map.tif"


def dem_url(lat, lon):
    la, lo = int(math.floor(lat)), int(math.floor(lon))
    t = f"Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM"
    return f"https://copernicus-dem-30m.s3.amazonaws.com/{t}/{t}.tif"


def gsw_url(lat, lon):
    lo, la = int(math.floor(lon / 10) * 10), int(math.ceil(lat / 10) * 10)
    return f"https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_{lo}E_{la}Nv1_4_2021.tif"


def level(v, lo, hi):
    return "niskie" if v < lo else ("umiarkowane" if v < hi else "wysokie")


def run(loc):
    cat = json.load(open(os.path.join(CACHE, f"catalog_{loc['id']}.json")))
    a, scenes = cat["aoi"], cat["scenes"]
    a["bounds"] = tuple(a["bounds"])
    tr, n = grid(a)
    global PIN
    from pyproj import Transformer
    plon, plat = loc.get("pin", [loc["lon"], loc["lat"]])
    X, Y = Transformer.from_crs(4326, a["epsg"], always_xy=True).transform(plon, plat)
    PIN = (int((a["bounds"][3] - Y) / RES), int((X - a["bounds"][0]) / RES))
    od = os.path.join(OUT, loc["id"])
    os.makedirs(od, exist_ok=True)
    b500, b250, b1k = buffer_mask(n, 500), buffer_mask(n, 250), buffer_mask(n, 1000)
    lid = loc["id"]

    # --- NDVI dla wszystkich czystych scen (szereg czasowy) ---
    def nd(s):
        return npcache(f"ndvi_{lid}_{s['date']}", lambda: ndvi_arr(s["prefix"], a)[0].astype(np.float16))

    ndvis = pmap(nd, scenes, 16)
    series = []
    for s, v in zip(scenes, ndvis):
        v = v.astype(np.float32)
        series.append(dict(d=f"{s['date'][:4]}-{s['date'][4:6]}-{s['date'][6:]}",
                           aoi=round(float(v.mean()), 3), near=round(float(v[b500].mean()), 3),
                           scene=s["prefix"].split("/")[-1]))
    print(lid, "szereg NDVI", len(series), flush=True)

    # --- kompozycje letnie per rok ---
    years = sorted({s["date"][:4] for s in scenes})
    yearly, rgb_years = {}, []
    for y in years:
        ss = [(s, v) for s, v in zip(scenes, ndvis) if s["date"][:4] == y and s["date"][4:6] in SUMMER]
        if len(ss) < 1:
            continue
        med = np.median(np.stack([v.astype(np.float32) for _, v in ss]), axis=0)
        # najlepsza scena RGB: najbliżej 15 lipca, najczystsza
        best = sorted(ss, key=lambda sv: (abs(int(sv[0]["date"][4:8]) - 715) / 30 + (1 - sv[0]["clear"]) * 600))[0][0]
        rgb = npcache(f"tci_{lid}_{best['date']}", lambda: read_tci(best["prefix"], a))
        Image.fromarray(np.moveaxis(tone(rgb), 0, -1)).save(os.path.join(od, f"rgb_{y}.jpg"), quality=86, optimize=True)
        save_gray(np.clip((med + 1) * 127.5, 0, 255), os.path.join(od, f"ndvi_{y}.png"))
        yearly[y] = med
        rgb_years.append(dict(year=int(y), scene=best["prefix"].split("/")[-1],
                              date=f"{best['date'][:4]}-{best['date'][4:6]}-{best['date'][6:]}", n=len(ss)))
    print(lid, "lata", list(yearly), flush=True)

    # --- warstwy globalne ---
    wc = npcache(f"wc_{lid}", lambda: read_global(wc_url(loc["lat"], loc["lon"]), a, Resampling.nearest, np.uint8, 0))
    dem = npcache(f"dem_{lid}", lambda: read_global(dem_url(loc["lat"], loc["lon"]), a, Resampling.bilinear, np.float32))
    gsw = npcache(f"gsw_{lid}", lambda: read_global(gsw_url(loc["lat"], loc["lon"]), a, Resampling.nearest, np.uint8, 255))
    gsw = np.where(gsw > 100, 0, gsw)
    save_gray(wc, os.path.join(od, "landcover.png"))
    save_gray(gsw, os.path.join(od, "water.png"))
    dmin, dmax = float(dem.min()), float(dem.max())
    save_gray(np.round((dem - dmin) / max(dmax - dmin, 1) * 255), os.path.join(od, "dem.png"))

    # nachylenie
    gy, gx = np.gradient(ndimage.gaussian_filter(dem, 1.5), RES)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    # wysokość nad najbliższym ciekiem/zbiornikiem (HAND, przybliżenie): woda = JRC > 40% lub WorldCover woda
    water = (gsw > 40) | (wc == 80)
    water = ndimage.binary_opening(water, iterations=1) | (gsw > 75)
    if water.any():
        dist, (iy, ix) = ndimage.distance_transform_edt(~water, return_indices=True)
        wlev = ndimage.minimum_filter(np.where(water, dem, 1e4), size=5)
        wlev = np.where(water, np.minimum(dem, wlev), 1e4)
        hand = np.clip(dem - wlev[iy, ix], 0, None)
        dist = dist * RES
    else:
        hand = np.full_like(dem, 50.0)
        dist = np.full_like(dem, 5000.0)
    # strefa narażenia: nisko nad wodą i blisko
    flood_idx = np.clip((1 - hand / 7.0), 0, 1) * np.exp(-dist / 700.0)
    flood_idx = np.where(water, 0, ndimage.gaussian_filter(flood_idx, 1))
    save_gray(np.round(flood_idx * 255), os.path.join(od, "flood.png"))

    # --- zmiany: pierwszy vs ostatni rok ---
    y0, y1 = years[0] if years[0] in yearly else list(yearly)[0], list(yearly)[-1]
    d = yearly[y1] - yearly[y0]
    loss = (d < -0.22) & (yearly[y0] > 0.45)
    gain = (d > 0.22) & (yearly[y1] > 0.45)
    loss = ndimage.binary_opening(loss, iterations=1)
    gain = ndimage.binary_opening(gain, iterations=1)
    chg = np.full((n, n), 128, np.uint8)
    chg = np.clip(128 + d * 160, 0, 255).astype(np.uint8)
    save_gray(chg, os.path.join(od, "change.png"))
    lab, nlab = ndimage.label(loss)
    sizes = ndimage.sum(loss, lab, range(1, nlab + 1)) if nlab else []
    patches = []
    for i, sz in enumerate(sizes, 1):
        if sz * RES * RES >= 4000:
            yy, xx = np.where(lab == i)
            patches.append(dict(x=round(float(xx.mean()) / n, 4), y=round(float(yy.mean()) / n, 4),
                                ha=round(float(sz) * RES * RES / 1e4, 1)))
    patches.sort(key=lambda p: -p["ha"])

    # "uszczelnienie" terenu w czasie: udział pikseli bez roślinności latem (NDVI<0.35), bez wody
    nowater = ~water
    sealed = []
    for y, v in yearly.items():
        l = (yearly[y0] - v > 0.22) & (yearly[y0] > 0.45)
        l = ndimage.binary_opening(l, iterations=1)
        sealed.append(dict(year=int(y), lost=round(float(l.sum()) * RES * RES / 1e4, 1),
                           green=round(float((v[b1k] > 0.5).mean() * 100), 1)))

    # --- wskaźnik ekspozycji na upał (proxy) ---
    last = yearly[y1]
    built = (wc == 50).astype(np.float32)
    imperv = ndimage.uniform_filter(np.clip((0.6 - last) / 0.5, 0, 1), 15)
    bfrac = ndimage.uniform_filter(built, 25)
    heat = np.clip(0.55 * imperv + 0.45 * bfrac, 0, 1)
    heat = np.where(water, heat * 0.3, heat)
    save_gray(np.round(heat * 255), os.path.join(od, "heat.png"))

    # --- powódź 2024 (tylko Nysa): woda poza korytem na scenie po kulminacji ---
    event = None
    if lid == "nysa":
        pre_p = [s for s in scenes if "20240801" <= s["date"] < "20240914"][-1]
        post_p = [p for p in list_scenes(a, 2024, 9) if "20240918" in p][0]
        def mndwi(prefix):
            off = 0.0
            g = read_band(prefix, "B03", a) * 1e-4 + off
            sw = read_band(prefix, "B11", a) * 1e-4 + off
            return (g - sw) / np.maximum(g + sw, 1e-4)
        w_post = npcache("mndwi_nysa_post", lambda: mndwi(post_p).astype(np.float32))
        w_pre = npcache("mndwi_nysa_pre", lambda: mndwi(pre_p["prefix"]).astype(np.float32))
        print("mndwi post pct", np.percentile(w_post, [5, 50, 95]), "pre", np.percentile(w_pre, [5, 50, 95]))
        fl = (w_post > 0.05) & (w_pre < 0.0) & ~water
        fl = ndimage.binary_opening(fl, iterations=1)
        save_gray(fl * 255, os.path.join(od, "event.png"))
        rgbp = npcache("tci_nysa_post", lambda: read_tci(post_p, a))
        Image.fromarray(np.moveaxis(tone(rgbp), 0, -1)).save(os.path.join(od, "rgb_event.jpg"), quality=86)
        event = dict(name="Powódź, wrzesień 2024", date="2024-09-18", scene=post_p.split("/")[-1],
                     pre=pre_p["prefix"].split("/")[-1], ha=round(float(fl.sum()) * RES * RES / 1e4, 1),
                     near_pct=round(float(fl[b500].mean() * 100), 1), at_point=bool(fl[b250].mean() > 0.05))

    # --- statystyki dla raportu ---
    cy, cx = PIN
    comp = {}
    for code, name in WC_CLASSES.items():
        p500 = float((wc[b500] == code).mean() * 100)
        pa = float((wc == code).mean() * 100)
        if pa > 0.3 or p500 > 0.3:
            comp[name] = dict(code=code, near=round(p500, 1), aoi=round(pa, 1))
    green500 = float((last[b500] > 0.5).mean() * 100)
    green_first = float((yearly[y0][b500] > 0.5).mean() * 100)
    pt = lambda arr, m=b250: float(arr[m].mean())
    hand_pt = float(np.percentile(hand[b250 & ~water], 10)) if (b250 & ~water).any() else 0.0
    gsw_near = float((gsw[b500] > 20).mean() * 100)
    dist_pt = float(dist[cy, cx])
    slope_pt = float(np.percentile(slope[b250], 75))
    heat_pt = pt(heat, b500)
    heat_city = float(heat.mean())
    chg_1k = float(((loss | gain) & b1k).sum() / b1k.sum() * 100)

    # oceny 0-100 (100 = najlepiej)
    flood_risk = float(np.clip(np.percentile(flood_idx[b250], 75) * 1.4, 0, 1))
    if event and event["near_pct"] > 2:
        flood_risk = max(flood_risk, 0.85)
    s_flood = round(100 * (1 - flood_risk))
    s_heat = round(100 * (1 - np.clip(heat_pt * 1.15, 0, 1)))
    s_green = round(float(np.clip(green500 / 55, 0, 1)) * 100)
    s_terrain = round(100 * float(np.clip(1 - max(slope_pt - 8, 0) / 22, 0, 1)))
    s_stab = round(100 * float(np.clip(1 - chg_1k / 18, 0, 1)))
    w = dict(flood=0.32, heat=0.2, green=0.2, terrain=0.16, stability=0.12)
    total = round(s_flood * w["flood"] + s_heat * w["heat"] + s_green * w["green"] + s_terrain * w["terrain"] + s_stab * w["stability"])
    if s_flood < 40:
        total = min(total, 55)  # ryzyko powodzi dominuje ocenę

    ser_n = series
    res = dict(pin=[round(PIN[1] / n, 4), round(PIN[0] / n, 4)],
        id=lid, name=loc["name"], addr=loc["addr"], kind=loc["kind"], lat=loc["lat"], lon=loc["lon"],
        tile=a["tile"], epsg=a["epsg"], bounds=a["bounds"], size_m=2 * HALF, px=n,
        years=rgb_years, first=int(y0), last=int(y1),
        dem=dict(min=round(dmin, 1), max=round(dmax, 1), at=round(float(dem[cy, cx]), 1)),
        series=ser_n, sealed=sealed, landcover=comp, patches=patches[:8], event=event,
        metrics=dict(green500=round(green500, 1), green_first=round(green_first, 1), hand=round(hand_pt, 1),
                     water_dist=round(dist_pt), gsw_near=round(gsw_near, 1), slope=round(slope_pt, 1),
                     heat=round(heat_pt, 3), heat_aoi=round(heat_city, 3), change_1k=round(chg_1k, 1),
                     loss_ha=round(float(loss.sum()) * RES * RES / 1e4, 1), gain_ha=round(float(gain.sum()) * RES * RES / 1e4, 1),
                     n_scenes=len(scenes)),
        scores=dict(total=total, flood=s_flood, heat=s_heat, green=s_green, terrain=s_terrain, stability=s_stab),
        generated=dt.date.today().isoformat(),
    )
    json.dump(res, open(os.path.join(od, "report.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print(lid, "wyniki", res["scores"], res["metrics"], event, flush=True)


if __name__ == "__main__":
    for loc in LOCATIONS:
        if len(sys.argv) > 1 and loc["id"] not in sys.argv[1:]:
            continue
        run(loc)
