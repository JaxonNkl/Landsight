"""Krok 1: katalog scen Sentinel-2 L2A dla AOI, maska chmur (SCL), szereg NDVI, roczne kompozycje."""
import sys, json, os, numpy as np, requests, rasterio
from rasterio.enums import Resampling
from common import *

YEARS = range(2017, 2026)
MONTHS = range(3, 11)
CLEAR = {4, 5, 6}          # roślinność, gleba/zabudowa, woda
SNOWOK = {11}


def item_offset(prefix):
    name = prefix.split("/")[-1]
    fn = os.path.join(CACHE, "it_" + name + ".json")
    if os.path.exists(fn):
        return json.load(open(fn))
    d = requests.get(f"{S2}/{prefix}/{name}.json", timeout=60).json()
    off = 0.0
    try:
        rb = d["assets"]["red"]["raster:bands"][0]
        off = rb.get("offset", 0.0)
    except Exception:
        pass
    out = dict(offset=off)
    json.dump(out, open(fn, "w"))
    return out


def scl_stats(args):
    prefix, a = args
    fn = os.path.join(CACHE, "scl_" + a["tile"] + "_" + str(a["cx"]) + "_" + prefix.split("/")[-1] + ".json")
    if os.path.exists(fn):
        return json.load(open(fn))
    try:
        scl = read_band(prefix, "SCL", a, Resampling.nearest)
        valid = scl > 0
        clear = np.isin(scl, list(CLEAR))
        out = dict(valid=float(valid.mean()), clear=float(clear.sum() / max(valid.sum(), 1)),
                   snow=float(np.isin(scl, list(SNOWOK)).mean()))
    except Exception as e:
        out = dict(valid=0, clear=0, snow=0, err=str(e))
    json.dump(out, open(fn, "w"))
    return out


def catalog(loc):
    a = aoi(loc)
    cands = []
    for y in YEARS:
        for m in MONTHS:
            cands += list_scenes(a, y, m)
    # dedupe po dacie (preferuj najnowszy processing)
    bydate = {}
    for p in cands:
        name = p.split("/")[-1]
        d = name.split("_")[2]
        bydate.setdefault(d, []).append(p)
    cands = [sorted(v)[-1] for v in bydate.values()]
    infos = pmap(tile_info, cands, 24)
    pre = [(p, i) for p, i in zip(cands, infos) if i["cloud"] < 60 and i["cov"] > 15]
    print(loc["id"], "kandydaci", len(cands), "po filtrze kafla", len(pre), flush=True)
    stats = pmap(scl_stats, [(p, a) for p, _ in pre], 16)
    scenes = []
    for (p, i), s in zip(pre, stats):
        if s["valid"] > 0.99 and s["clear"] > 0.97 and s["snow"] < 0.01:
            scenes.append(dict(prefix=p, date=p.split("/")[-1].split("_")[2], tcloud=i["cloud"], **s))
    scenes.sort(key=lambda s: s["date"])
    print(loc["id"], "czyste sceny:", len(scenes), flush=True)
    return a, scenes


def ndvi_arr(prefix, a):
    # COG-i w sentinel-cogs są już zharmonizowane (bez +1000 DN), więc offset ze STAC pomijamy
    off = 0.0
    red = read_band(prefix, "B04", a) * 1e-4 + off
    nir = read_band(prefix, "B08", a) * 1e-4 + off
    return np.clip((nir - red) / np.maximum(nir + red, 1e-4), -1, 1), red, nir


def main(ids):
    for loc in LOCATIONS:
        if ids and loc["id"] not in ids:
            continue
        a, scenes = catalog(loc)
        out = os.path.join(CACHE, f"catalog_{loc['id']}.json")
        json.dump(dict(aoi=a, scenes=scenes), open(out, "w"), indent=1)


if __name__ == "__main__":
    main(sys.argv[1:])
