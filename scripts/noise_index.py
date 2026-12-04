#!/usr/bin/env python3
"""Statyczny indeks strategicznych map hałasu GIOŚ (API dane.gios.gov.pl/api/halas, CC BY 4.0) dla panelu „Hałas”.

API podaje zasięgi tylko dla całego województwa i źródła (rekord = jeden przedział Lden jednego zarządcy, wielokąty
w EPSG:2180, często kilka MB), więc przeglądarka nie może pytać o punkt. Przy wdrożeniu pobieramy wszystko raz,
upraszczamy (~3 m), przycinamy do tych samych kafli co indeks OSM (0,1° × 0,15°) z zapasem 1 km i scalamy wielokąty
tego samego źródła i przedziału. Mapy robi się co 5 lat (runda 4 = 2022), więc indeks buduje osobny workflow (noise.yml)
raz w miesiącu i trzyma w actions/cache; deploy.yml tylko go dokleja.

  <out>/<iy>_<ix>.json  {"N": [[źródło (road|rail|air|ind), poziom (55|60|65|70|75|80), [[[lon,lat],...] pierścienie]], ...]}
  <out>/meta.json       {"v": 1, "r": "4 Runda Mapowania", "t": "...", "dy": 0.1, "dx": 0.15, "n": ..., "c": ["521_140", ...]}

Wymaga: shapely 2, pyproj, numpy.
Użycie: python3 scripts/noise_index.py <katalog_wyjściowy> [województwo ...]   (bez listy: całe 16)
"""
import concurrent.futures as cf, json, math, os, pathlib, re, shutil, sys, tempfile, time, urllib.parse, urllib.request
from collections import defaultdict

import numpy as np
import shapely
from shapely.geometry import box, shape
from shapely.validation import make_valid
from pyproj import Transformer

API = "https://dane.gios.gov.pl/api/halas/v1/zasiegi-halasu"
ROUND = "4 Runda Mapowania"
WOJ = ["DOLNOŚLĄSKIE", "KUJAWSKO-POMORSKIE", "LUBELSKIE", "LUBUSKIE", "ŁÓDZKIE", "MAŁOPOLSKIE", "MAZOWIECKIE", "OPOLSKIE",
       "PODKARPACKIE", "PODLASKIE", "POMORSKIE", "ŚLĄSKIE", "ŚWIĘTOKRZYSKIE", "WARMIŃSKO-MAZURSKIE", "WIELKOPOLSKIE", "ZACHODNIOPOMORSKIE"]
SRC = {"Główne drogi z uwzględnieniem aglomeracji": "road", "Hałas drogowy wewnątrz aglomeracji": "road",
       "Główne linie kolejowe z uwzględnieniem aglomeracji": "rail", "Hałas kolejowy wewnątrz aglomeracji": "rail",
       "Główne porty lotnicze z uwzględnieniem aglomeracji": "air", "Hałas lotniczy wewnątrz aglomeracji": "air",
       "Hałas przemysłowy wewnątrz aglomeracji": "ind"}
DY, DX, BUF_KM = 0.1, 0.15, 1.0
PAGE = 10
UA = "Landsight/1.0 (https://landsight.pl; noise map index)"
TR = Transformer.from_crs(2180, 4326, always_xy=True)


def level(przedzial):
    m = re.search(r"(\d{2})", przedzial or "")
    return int(m.group(1)) // 5 * 5 if m else None


def get(params, tries=5):
    url = API + "?" + urllib.parse.urlencode(params)
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=600) as r:
                d = json.load(r)
            if (d.get("wynik") or {}).get("status") == "SUKCES":
                return d
            raise RuntimeError((d.get("wynik") or {}).get("blad"))
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  ponawiam ({e!s:.80}) za {20 * (i + 1)} s", flush=True)
            time.sleep(20 * (i + 1))


def cells(b, km):
    my, mx = km / 110.54, km / (111.32 * math.cos(math.radians((b[1] + b[3]) / 2)))
    for iy in range(math.floor((b[1] - my) / DY), math.floor((b[3] + my) / DY) + 1):
        for ix in range(math.floor((b[0] - mx) / DX), math.floor((b[2] + mx) / DX) + 1):
            yield iy, ix


def cellbox(iy, ix, km):
    my, mx = km / 110.54, km / (111.32 * math.cos(math.radians((iy + 0.5) * DY)))
    return box(ix * DX - mx, iy * DY - my, (ix + 1) * DX + mx, (iy + 1) * DY + my)


def to_ll(g):
    return shapely.transform(g, lambda a: np.column_stack(TR.transform(a[:, 0], a[:, 1])))


def polys(g):
    if g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    if hasattr(g, "geoms"):
        return [p for x in g.geoms for p in polys(x)]
    return []


def fetch_one(woj, src, tmp):
    """Wszystkie strony (województwo, źródło); każdy wielokąt od razu przycięty do kafli i dopisany do plików tymczasowych."""
    out, n, mb, page = defaultdict(list), 0, 0.0, 0
    while True:
        d = get({"wojewodztwo": woj, "rundaMapowania": ROUND, "zrodloHalasu": src, "wskaznik": "LDWN",
                 "liczbaElementowNaStronie": PAGE, "numerStrony": page})
        F = d.get("features") or []
        for f in F:
            lv, gj = level((f.get("properties") or {}).get("przedzial")), f.get("geometry")
            if not lv or lv < 55 or not gj:
                continue
            mb += len(json.dumps(gj)) / 1e6
            try:
                g = shape(gj)
                if not g.is_valid:
                    g = make_valid(g)
                g = g.simplify(3)                     # metry w EPSG:2180
            except Exception:
                continue
            for p in polys(g):
                if p.area < 100:                      # okruchy < 100 m²
                    continue
                p = to_ll(p)
                for iy, ix in cells(p.bounds, BUF_KM):
                    for q in polys(p.intersection(cellbox(iy, ix, BUF_KM))):
                        out[(iy, ix)].append(f"{SRC[src]}\t{lv}\t{shapely.to_wkb(q, hex=True)}\n")
            n += 1
        page += 1
        if len(F) < PAGE or page * PAGE >= (d.get("liczbaRekordow") or 0):
            break
    for (iy, ix), rows in out.items():
        with open(tmp / f"{iy}_{ix}.{os.getpid()}.{abs(hash((woj, src))) % 10**8}.tsv", "w") as fh:
            fh.writelines(rows)
    return woj, src, n, mb


def main(out, woj):
    out, tmp = pathlib.Path(out), pathlib.Path(tempfile.mkdtemp(prefix="noiseidx"))
    t0, total = time.time(), 0.0
    jobs = [(w, s) for w in woj for s in SRC]
    with cf.ThreadPoolExecutor(4) as ex:                  # 4 zapytania naraz: nie obciążamy serwera GIOŚ
        for fu in cf.as_completed([ex.submit(fetch_one, w, s, tmp) for w, s in jobs]):
            w, s, n, mb = fu.result()
            total += mb
            print(f"{w} · {s}: {n} rekordów, {mb:.0f} MB ({(time.time() - t0) / 60:.0f} min)", flush=True)
    files = defaultdict(list)
    for f in tmp.glob("*.tsv"):
        files[f.name.split(".")[0]].append(f)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    size = 0
    for key, fs in files.items():
        groups = defaultdict(list)
        for f in fs:
            for row in open(f):
                s, lv, h = row.rstrip("\n").split("\t")
                groups[(s, int(lv))].append(shapely.from_wkb(h))
        N = []
        for (s, lv), G in sorted(groups.items()):
            u = shapely.union_all(G).simplify(0.00002)    # ok. 2 m
            for p in polys(u):
                N.append([s, lv, [[[round(x, 5), round(y, 5)] for x, y in r.coords] for r in [p.exterior, *p.interiors]]])
        if N:
            txt = json.dumps({"N": N}, separators=(",", ":"))
            (out / f"{key}.json").write_text(txt)
            size += len(txt)
    keys = sorted(p.stem for p in out.glob("*.json"))
    (out / "meta.json").write_text(json.dumps({"v": 1, "r": ROUND, "t": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                                               "dy": DY, "dx": DX, "n": len(keys), "c": keys}))
    shutil.rmtree(tmp, ignore_errors=True)
    print(f"hałas: {len(keys)} kafli, {size / 1e6:.1f} MB (pobrano {total:.0f} MB GeoJSON) w {(time.time() - t0) / 60:.0f} min")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], [w.upper() for w in sys.argv[2:]] or WOJ)
