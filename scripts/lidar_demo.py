#!/usr/bin/env python3
"""Przelicza raporty demo z modelem terenu z LiDAR (GUGiK NMT) zamiast Copernicus DSM.

Aktualizuje w site/data/<id>/: dem.png, flood.png oraz w report.json pola dem, metrics.hand/water_dist/slope,
scores.flood/terrain/total (wynik silnika; dane urzędowe nakłada potem applyGov w app.js) i dem_source.
Logika jak w backend/landsight_engine.py i site/assets/engine.worker.js.
Użycie: python3 scripts/lidar_demo.py [id ...]
"""
import io, json, pathlib, sys
import numpy as np, requests, rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
from scipy import ndimage

ROOT = pathlib.Path(__file__).resolve().parent.parent / "site" / "data"
WCS = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModelFormatTIFF"
N, RES = 400, 10


def lidar(r):
    b = r["bounds"]; t = Transformer.from_crs(r["epsg"], 2180, always_xy=True)
    xs, ys = zip(*[t.transform(x, y) for x in (b[0], b[2]) for y in (b[1], b[3])])
    e0, e1, n0, n1 = int(min(xs) - 40), int(max(xs) + 40), int(min(ys) - 40), int(max(ys) + 40)
    q = dict(SERVICE="WCS", VERSION="2.0.1", REQUEST="GetCoverage", COVERAGEID="DTM_PL-KRON86-NH_TIFF", FORMAT="image/tiff")
    url = WCS + "?" + "&".join(f"{k}={v}" for k, v in q.items()) + f"&SUBSET=x({e0},{e1})&SUBSET=y({n0},{n1})&SCALESIZE=x(420),y(420)"
    res = requests.get(url, timeout=180); res.raise_for_status()
    with rasterio.open(io.BytesIO(res.content)) as src:
        dst = np.full((N, N), np.nan, np.float32)
        reproject(src.read(1).astype(np.float32), dst, src_transform=src.transform, src_crs=src.crs,
                  dst_transform=from_origin(b[0], b[3], RES, RES), dst_crs=r["epsg"], resampling=Resampling.bilinear, dst_nodata=np.nan)
    dst[(dst < -100) | (dst > 3000)] = np.nan
    if np.isnan(dst).mean() > 0.05:
        raise RuntimeError("brak pokrycia LiDAR")
    return np.where(np.isnan(dst), np.nanmedian(dst), dst).astype(np.float32)


def disk(px, py, radius):
    yy, xx = np.mgrid[0:N, 0:N]
    return ((yy - py) ** 2 + (xx - px) ** 2) * RES * RES <= radius ** 2


def main(ids):
    for d in sorted(ROOT.iterdir()):
        if ids and d.name not in ids:
            continue
        p = d / "report.json"; r = json.loads(p.read_text())
        dem = lidar(r)
        gsw = np.array(Image.open(d / "water.png")).astype(np.float32)
        wc = np.array(Image.open(d / "landcover.png"))
        water = (gsw > 40) | (wc == 80)
        water = ndimage.binary_opening(water, iterations=1) | (gsw > 75)
        px, py = int(r["pin"][0] * N), int(r["pin"][1] * N)
        b250 = disk(px, py, 250)
        gy, gx = np.gradient(ndimage.gaussian_filter(dem, 1.5), RES)
        slope = np.degrees(np.arctan(np.hypot(gx, gy)))
        if water.any():
            dist, (iy, ix) = ndimage.distance_transform_edt(~water, return_indices=True)
            wlev = np.where(water, np.minimum(dem, ndimage.minimum_filter(np.where(water, dem, 1e4), size=5)), 1e4)
            hand = np.clip(dem - wlev[iy, ix], 0, None); dist = dist * RES
        else:
            hand, dist = np.full_like(dem, 50.0), np.full_like(dem, 5000.0)
        fi = np.clip(1 - hand / 7.0, 0, 1) * np.exp(-dist / 700.0)
        fi = np.where(water, 0, ndimage.gaussian_filter(fi, 1))
        land = b250 & ~water
        m, s = r["metrics"], r.get("scores_raw", r["scores"])
        old = dict(flood=s["flood"], terrain=s["terrain"], total=s["total"], hand=m["hand"], slope=m["slope"], at=r["dem"]["at"])
        m["hand"] = round(float(np.percentile(hand[land], 10)) if land.any() else 0.0, 1)
        m["water_dist"] = round(float(dist[py, px])); m["slope"] = round(float(np.percentile(slope[b250], 75)), 1)
        dmin, dmax = float(dem.min()), float(dem.max())
        r["dem"] = dict(min=round(dmin, 1), max=round(dmax, 1), at=round(float(dem[py, px]), 1))
        flood_risk = float(np.clip(np.percentile(fi[b250], 75) * 1.4, 0, 1))
        if r.get("event") and r["event"]["near_pct"] > 2:
            flood_risk = max(flood_risk, 0.85)
        s["flood"] = round(100 * (1 - flood_risk))
        s["terrain"] = round(100 * float(np.clip(1 - max(m["slope"] - 8, 0) / 22, 0, 1)))
        tot = round(s["flood"] * 0.32 + s["heat"] * 0.2 + s["green"] * 0.2 + s["terrain"] * 0.16 + s["stability"] * 0.12)
        s["total"] = min(tot, 55) if s["flood"] < 40 else tot
        r["scores"] = s; r.pop("scores_raw", None); r["dem_source"] = "LiDAR GUGiK (NMT)"
        Image.fromarray(np.round((dem - dmin) / max(dmax - dmin, 1) * 255).astype(np.uint8), "L").save(d / "dem.png", optimize=True)
        Image.fromarray(np.round(fi * 255).astype(np.uint8), "L").save(d / "flood.png", optimize=True)
        p.write_text(json.dumps(r, ensure_ascii=False, separators=(",", ":")))
        print(f"{d.name}: wysokość {old['at']}→{r['dem']['at']} m, HAND {old['hand']}→{m['hand']} m, nachylenie {old['slope']}→{m['slope']}°, "
              f"powódź {old['flood']}→{s['flood']}, teren {old['terrain']}→{s['terrain']}, ocena (bez danych urzędowych) {old['total']}→{s['total']}")


if __name__ == "__main__":
    main(sys.argv[1:])
