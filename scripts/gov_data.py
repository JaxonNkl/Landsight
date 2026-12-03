#!/usr/bin/env python3
"""Dane urzędowe dla raportów demo: mapy ISOK/WORP (Wody Polskie) i obrys działki (ULDK GUGiK).

Dopisuje do site/data/<id>/report.json pola `isok` i `parcel` oraz warstwy isok_haz.png / isok_hist.png
(maski 400×400 na siatce raportu). Raporty na żądanie liczą to samo w przeglądarce (app.js: ensureGov),
więc logika musi być taka sama w obu miejscach.

Użycie: python3 scripts/gov_data.py [id ...]
"""
import io, json, math, pathlib, re, sys
import numpy as np, requests
from PIL import Image
from pyproj import Transformer

ROOT = pathlib.Path(__file__).resolve().parent.parent / "site" / "data"
WORP = "https://wody.isok.gov.pl/wss/INSPIRE/INSPIRE_NZ_HY_WORP_WMS"
ULDK = "https://uldk.gugik.gov.pl/"
N = 400
UA = {"User-Agent": "Landsight/0.6 (open-source portfolio project)"}


def wms_mask(layer, epsg, b):
    q = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetMap", LAYERS=layer, STYLES="", CRS=f"EPSG:{epsg}",
             BBOX=",".join(str(v) for v in b), WIDTH=N, HEIGHT=N, FORMAT="image/png", TRANSPARENT="TRUE")
    r = requests.get(WORP, params=q, headers=UA, timeout=60)
    r.raise_for_status()
    a = np.array(Image.open(io.BytesIO(r.content)).convert("RGBA"))[:, :, 3] > 0
    return a


def feature_date(layer, epsg, b, i, j):
    q = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetFeatureInfo", LAYERS=layer, QUERY_LAYERS=layer, STYLES="",
             CRS=f"EPSG:{epsg}", BBOX=",".join(str(v) for v in b), WIDTH=N, HEIGHT=N, I=i, J=j,
             INFO_FORMAT="text/plain", FEATURE_COUNT=5)
    t = requests.get(WORP, params=q, headers=UA, timeout=60).text
    dates = sorted(set(re.findall(r"validfrom = (\d{4}-\d{2})", t)))
    return dates


def disk(px, py, radius_m):
    yy, xx = np.mgrid[0:N, 0:N]
    return ((yy - py) ** 2 + (xx - px) ** 2) * 100 <= radius_m ** 2


def hist_dates(hist, d, epsg, b, px, py):
    """Data historycznej powodzi: pytamy w najbliższym zalanym pikselu w promieniu 250 m."""
    ys, xs = np.where(hist & d)
    if not len(xs):
        return []
    k = int(np.argmin((xs - px) ** 2 + (ys - py) ** 2))
    return feature_date("NZ.ObservedEvent", epsg, b, int(xs[k]), int(ys[k]))


def isok_for(r):
    b, epsg = r["bounds"], 25800 + r["epsg"] % 100          # ETRS89 / UTM: ta sama siatka co raport (różnica < 1 m)
    haz, hist = wms_mask("NZ.HazardArea", epsg, b), wms_mask("NZ.ObservedEvent", epsg, b)
    px, py = int(r["pin"][0] * N), int(r["pin"][1] * N)
    d = disk(px, py, 250)
    out = dict(haz_pt=bool(haz[py, px]), hist_pt=bool(hist[py, px]),
               haz_near=round(float(haz[d].mean() * 100), 1), hist_near=round(float(hist[d].mean() * 100), 1),
               hist_dates=hist_dates(hist, d, epsg, b, px, py),
               source="WORP 2025, Wody Polskie (INSPIRE)")
    return out, haz, hist


def parcel_for(r):
    b = r["bounds"]                                   # działka pod pinezką (nie w środku obszaru analizy)
    plon, plat = Transformer.from_crs(r["epsg"], 4326, always_xy=True).transform(b[0] + r["pin"][0] * (b[2] - b[0]), b[3] - r["pin"][1] * (b[3] - b[1]))
    q = dict(request="GetParcelByXY", xy=f"{plon},{plat},4326", result="geom_wkt,id,voivodeship,county,commune,region,parcel", srid="4326")
    lines = requests.get(ULDK, params=q, headers=UA, timeout=60).text.strip().splitlines()
    if not lines or lines[0].strip() != "0" or len(lines) < 2:
        return None
    parts = lines[1].split("|")
    pts = [tuple(map(float, p.split())) for p in re.findall(r"-?\d+\.\d+ -?\d+\.\d+", parts[0])]
    tr = Transformer.from_crs(4326, r["epsg"], always_xy=True)
    utm = [tr.transform(lo, la) for lo, la in pts]
    area = abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(utm, utm[1:] + utm[:1]))) / 2
    b = r["bounds"]
    ring = [[round((x - b[0]) / 10, 2), round((b[3] - y) / 10, 2)] for x, y in utm]
    keys = ["id", "voivodeship", "county", "commune", "region", "parcel"]
    info = dict(zip(keys, parts[1:1 + len(keys)]))
    return dict(id=info.get("id", ""), commune=info.get("commune", ""), region=info.get("region", ""), number=info.get("parcel", ""),
                area_m2=round(area), ring=ring, source="ULDK GUGiK")


def save_mask(m, path):
    Image.fromarray((m * 255).astype(np.uint8), "L").save(path, optimize=True)


def main(ids):
    for d in sorted(ROOT.iterdir()):
        if ids and d.name not in ids:
            continue
        p = d / "report.json"
        r = json.loads(p.read_text())
        isok, haz, hist = isok_for(r)
        save_mask(haz, d / "isok_haz.png"); save_mask(hist, d / "isok_hist.png")
        r["isok"], r["parcel"] = isok, parcel_for(r)
        p.write_text(json.dumps(r, ensure_ascii=False, separators=(",", ":")))
        par = r["parcel"]
        print(d.name, isok, "| działka:", par and (par["id"], par["area_m2"], len(par["ring"])))


if __name__ == "__main__":
    main(sys.argv[1:])
