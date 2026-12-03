#!/usr/bin/env python3
"""Lista nazwanych szczytów dla analizy widoku na góry (site/data/peaks.json).

Źródło: GeoNames (CC BY 4.0), zrzuty krajów PL, CZ, SK, DE, UA, AT, HU, LT, BY z download.geonames.org/export/dump/.
Zostawia szczyty, góry i wzgórza (PK, MT, HLL, ...) od 350 m n.p.m. w pasie ok. 150 km wokół Polski. Duplikaty z sąsiednich
krajów (np. Śnieżka/Sněžka) i bliskie punkty usuwa: zostaje wyższy, a przy równej wysokości polska nazwa.
Wynik: {"v":1,"src":"GeoNames","p":[[lat, lon, wysokość, nazwa], ...]} posortowane malejąco po wysokości.

Użycie: python3 scripts/peaks_index.py <katalog_z_zip> [site/data/peaks.json]
"""
import io, json, math, pathlib, re, sys, urllib.request, zipfile

COUNTRIES = ["PL", "CZ", "SK", "DE", "UA", "AT", "HU", "LT", "BY"]
CODES = {"PK", "PKS", "MT", "MTS", "HLL", "HLLS"}
BBOX = (47.6, 12.0, 56.2, 26.6)
MIN_ELE, MIN_SEP_M = 350, 1500


def clean(name):
    """Porządkuje nazwy z dopiskami użytkowników GeoNames, np. "Smogornia - 1490 m npm Karkonosze", "Čupel [Staré Hamry 1]", "k.891"."""
    n = re.sub(r"\s*[\[(].*$", "", name)                       # dopiski w nawiasach (także niedomknięte)
    n = re.sub(r"\s+[-–]\s+(correct|.*\d.*)$", "", n, flags=re.I)  # " - Karkonosze 1198 mnpm", " - correct"
    n = re.sub(r"\s*\d+\s*m\s*n\.?\s*p\.?\s*m\.?.*$|\d+$", "", n, flags=re.I).strip(" -–,")
    if not re.search(r"[^\W\d_]{3}", n) or re.match(r"^(k\.|kota\b|[A-Za-z]\d)", n, re.I):
        return ""
    return n


def load(cache):
    rows = []
    for c in COUNTRIES:
        p = pathlib.Path(cache) / f"{c}.zip"
        if not p.exists():
            urllib.request.urlretrieve(f"https://download.geonames.org/export/dump/{c}.zip", p)
        with zipfile.ZipFile(p) as z:
            for line in io.TextIOWrapper(z.open(f"{c}.txt"), encoding="utf-8"):
                f = line.rstrip("\n").split("\t")
                if f[6] != "T" or f[7] not in CODES:
                    continue
                lat, lon = float(f[4]), float(f[5])
                ele = f[15] or (f[16] if f[16] not in ("", "-9999") else "")
                if not (BBOX[0] <= lat <= BBOX[2] and BBOX[1] <= lon <= BBOX[3]) or not ele or int(ele) < MIN_ELE:
                    continue
                name = clean(f[1])
                if name:
                    rows.append((int(ele), c != "PL", name, lat, lon))
    return rows


def main(cache, out):
    rows = sorted(load(cache))
    rows.sort(key=lambda r: (-r[0], r[1]))
    kept, grid = [], {}
    for ele, _, name, lat, lon in rows:
        cell = (round(lat * 50), round(lon * 30))        # komórki ok. 2 km
        near = [k for dy in (-1, 0, 1) for dx in (-1, 0, 1) for k in grid.get((cell[0] + dy, cell[1] + dx), [])]
        if any(math.hypot((lat - q[0]) * 111320, (lon - q[1]) * 111320 * math.cos(math.radians(lat))) < MIN_SEP_M for q in near):
            continue
        p = [round(lat, 5), round(lon, 5), ele, name]
        kept.append(p); grid.setdefault(cell, []).append(p)
    pathlib.Path(out).write_text(json.dumps({"v": 1, "src": "GeoNames (CC BY 4.0)", "p": kept}, ensure_ascii=False, separators=(",", ":")))
    print(f"szczyty: {len(kept)}, {pathlib.Path(out).stat().st_size / 1e3:.0f} kB", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "site/data/peaks.json")
