#!/usr/bin/env python3
"""Statyczny indeks OpenStreetMap dla panelu „Okolica” (linie energetyczne, usługi, obszary chronione).

Publiczne serwery Overpass są wolne (kilkadziesiąt sekund) i odrzucają ruch z Cloudflare, więc przy wdrożeniu
budujemy kafle z wyciągu Geofabrik (poland-latest.osm.pbf, ODbL) i przeglądarka pobiera jeden plik na raport.

Kafel = komórka DY × DX stopni (ok. 11 × 10 km); zawiera obiekty przycięte do komórki z zapasem, tak by
dla każdego punktu w komórce wystarczył jeden plik: linie do 0,8 km, usługi do 1,6 km, obszary do 2,1 km,
źródła hałasu (drogi główne, kolej, tramwaje) do 0,6 km, pasy startowe ≥ 1800 m do 5,1 km.
  <out>/<iy>_<ix>.json  {"L":[[voltage, power, name, [[lon,lat],...]], ...],
                         "P":[[lon, lat, "klucz=wartość", name], ...],
                         "A":[[{tagi}, [[[lon,lat],...] pierścienie wielokąta], ...]], ...],
                         "R":[[rodzaj (motorway|trunk|primary|secondary|rail|tram|runway), ref, [[lon,lat],...]], ...]}
  <out>/meta.json       {"v":2,"t":"2026-12-03T20:21:00Z","dy":0.1,"dx":0.15,"n":liczba_kafli,"c":["521_140",...]}
Kafla spoza listy "c" nie ma: w okolicy nic nie ma (przeglądarka go nie pobiera, więc nie ma błędów 404). iy = floor(lat/DY), ix = floor(lon/DX).
Zapytanie odpowiada osmQuery w site/assets/app.js: zmieniając zakres tagów, zmień w obu miejscach.

Wymaga: osmium-tool (apt), shapely (pip).
Użycie: python3 scripts/osm_index.py <katalog_wyjściowy> [plik.osm.pbf | katalog_na_pobrany_plik]
"""
import json, math, os, time, pathlib, shutil, subprocess, sys, tempfile, urllib.request
from collections import defaultdict

from shapely.geometry import box, shape, Point
from shapely.validation import make_valid

URL = "https://download.geofabrik.de/europe/poland-latest.osm.pbf"
DY, DX = 0.1, 0.15
BUF = {"L": 0.8, "P": 1.6, "A": 2.1, "R": 0.6, "RW": 5.1}   # zapas w km
ROADS = {"motorway", "trunk", "primary", "secondary"}
FILTER = ["w/power=line,minor_line,cable",
          "nwr/amenity=school,kindergarten,pharmacy,doctors,clinic,hospital,post_office",
          "nwr/shop=supermarket,convenience,bakery,greengrocer,general",
          "n/highway=bus_stop", "n/railway=station,halt,tram_stop", "nwr/leisure=park,playground,nature_reserve",
          "nwr/boundary=protected_area,national_park",
          "w/highway=motorway,trunk,primary,secondary", "w/railway=rail,tram", "w/aeroway=runway"]
AREA_TAGS = ["boundary", "leisure", "protect_class", "protection_title", "protection_title:pl", "designation", "name", "name:pl", "ref"]
POI_KEYS = [("amenity", {"school", "kindergarten", "pharmacy", "doctors", "clinic", "hospital", "post_office"}),
            ("shop", {"supermarket", "convenience", "bakery", "greengrocer", "general"}),
            ("highway", {"bus_stop"}), ("railway", {"station", "halt", "tram_stop"}), ("leisure", {"park", "playground"})]


def run(*a):
    print("+", " ".join(a), flush=True)
    subprocess.run(a, check=True)


def fetch(dst):
    p = pathlib.Path(dst)
    if p.is_file():
        return p
    p.mkdir(parents=True, exist_ok=True)
    f = p / "poland-latest.osm.pbf"
    if not f.exists() or f.stat().st_size < 10_000_000:
        req = urllib.request.Request(URL, headers={"User-Agent": "Landsight/1.0 (open-source portfolio project)"})
        with urllib.request.urlopen(req, timeout=900) as r, open(f, "wb") as o:
            shutil.copyfileobj(r, o, 1 << 22)
    return f


def margins(lat, km):
    return km / 110.54, km / (111.32 * math.cos(math.radians(lat)))


def cells(b, km):
    """Komórki, których obszar z zapasem km przecina prostokąt b = (minx, miny, maxx, maxy)."""
    my, mx = margins((b[1] + b[3]) / 2, km)
    for iy in range(math.floor((b[1] - my) / DY), math.floor((b[3] + my) / DY) + 1):
        for ix in range(math.floor((b[0] - mx) / DX), math.floor((b[2] + mx) / DX) + 1):
            yield iy, ix


def cellbox(iy, ix, km):
    my, mx = margins((iy + 0.5) * DY, km)
    return box(ix * DX - mx, iy * DY - my, (ix + 1) * DX + mx, (iy + 1) * DY + my)


R5 = lambda c: [round(c[0], 5), round(c[1], 5)]


def lines_of(g):
    if g.is_empty:
        return []
    if g.geom_type == "LineString":
        return [g]
    if g.geom_type in ("MultiLineString", "GeometryCollection"):
        return [x for p in g.geoms for x in lines_of(p)]
    return []


def polys_of(g):
    if g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    if g.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [x for p in g.geoms for x in polys_of(p)]
    return []


def main(out, src):
    out = pathlib.Path(out)
    pbf = fetch(src or os.path.join(tempfile.gettempdir(), "osm"))
    work = pathlib.Path(tempfile.mkdtemp(prefix="osmidx"))
    flt, seq = work / "f.osm.pbf", work / "f.geojsonseq"
    run("osmium", "tags-filter", "--overwrite", "-o", str(flt), str(pbf), *FILTER)
    run("osmium", "export", "--overwrite", "-f", "geojsonseq", "-o", str(seq), str(flt))
    t = subprocess.run(["osmium", "fileinfo", "-g", "header.option.osmosis_replication_timestamp", str(pbf)],
                       capture_output=True, text=True).stdout.strip() or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(pbf.stat().st_mtime))
    T = defaultdict(lambda: {"L": [], "P": [], "A": [], "R": []})
    n = defaultdict(int)
    with open(seq, encoding="utf-8") as fh:
        for row in fh:
            row = row.strip().lstrip("\x1e")
            if not row:
                continue
            f = json.loads(row)
            tg, gj = f.get("properties") or {}, f.get("geometry")
            if not gj:
                continue
            try:
                g = shape(gj)
            except Exception:
                continue
            if tg.get("power") in ("line", "minor_line", "cable") and g.geom_type in ("LineString", "MultiLineString"):
                for iy, ix in cells(g.bounds, BUF["L"]):
                    for ln in lines_of(g.intersection(cellbox(iy, ix, BUF["L"]))):
                        T[(iy, ix)]["L"].append([tg.get("voltage", ""), tg["power"], tg.get("name") or tg.get("operator") or "",
                                                 [R5(c) for c in ln.coords]])
                n["L"] += 1
                continue
            hw, rw = tg.get("highway"), tg.get("railway")
            kind = hw if hw in ROADS else rw if rw in ("rail", "tram") and not tg.get("service") else "runway" if tg.get("aeroway") == "runway" else None
            if kind and tg.get("tunnel") not in (None, "no") or kind and tg.get("covered") == "yes":
                continue                                      # tunel albo przykryty odcinek: nie słychać
            if kind and g.geom_type in ("LineString", "MultiLineString"):
                if kind == "runway":
                    c = [p for ln in lines_of(g) for p in ln.coords]
                    ln_m = sum(math.hypot((b[0] - a[0]) * 111320 * math.cos(math.radians(a[1])), (b[1] - a[1]) * 110540) for a, b in zip(c, c[1:]))
                    if ln_m < 1800 or tg.get("surface") in ("grass", "dirt", "ground", "sand"):
                        continue
                km = BUF["RW"] if kind == "runway" else BUF["R"]
                g = g.simplify(0.00003)   # ok. 3 m
                for iy, ix in cells(g.bounds, km):
                    for ln in lines_of(g.intersection(cellbox(iy, ix, km))):
                        T[(iy, ix)]["R"].append([kind, tg.get("ref", ""), [R5(c) for c in ln.coords]])
                n["R"] += 1
                continue
            if g.geom_type in ("Polygon", "MultiPolygon") and (tg.get("boundary") in ("protected_area", "national_park")
                                                                or tg.get("leisure") == "nature_reserve"):
                if not g.is_valid:
                    g = make_valid(g)
                g = g.simplify(0.00005, preserve_topology=True)   # ok. 5 m
                keep = {k: tg[k] for k in AREA_TAGS if k in tg}
                for iy, ix in cells(g.bounds, BUF["A"]):
                    P = polys_of(g.intersection(cellbox(iy, ix, BUF["A"])))
                    if P:
                        T[(iy, ix)]["A"].append([keep, [[[R5(c) for c in p.exterior.coords]] + [[R5(c) for c in r.coords] for r in p.interiors] for p in P]])
                n["A"] += 1
                continue
            kv = next((f"{k}={tg[k]}" for k, vals in POI_KEYS if tg.get(k) in vals), None)
            if kv:
                p = g if g.geom_type == "Point" else g.representative_point()
                for iy, ix in cells((p.x, p.y, p.x, p.y), BUF["P"]):
                    T[(iy, ix)]["P"].append([round(p.x, 5), round(p.y, 5), kv, tg.get("name", "")])
                n["P"] += 1
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    size = 0
    for (iy, ix), d in T.items():
        d = {k: v for k, v in d.items() if v}
        s = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
        (out / f"{iy}_{ix}.json").write_text(s, encoding="utf-8")
        size += len(s)
    (out / "meta.json").write_text(json.dumps({"v": 2, "t": t, "dy": DY, "dx": DX, "n": len(T), "c": sorted(f"{iy}_{ix}" for iy, ix in T)}), encoding="utf-8")
    shutil.rmtree(work, ignore_errors=True)
    print(f"osm: {len(T)} kafli, {size / 1e6:.1f} MB; linie {n['L']}, usługi {n['P']}, obszary {n['A']}, hałas {n['R']}; stan danych {t}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
