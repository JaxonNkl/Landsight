#!/usr/bin/env python3
"""Indeks decyzji i zgłoszeń budowlanych (rejestr RWDZ GUNB, dane.gov.pl) dla raportów: co się buduje w okolicy.

Pobiera pliki CSV GUNB (16 województw + zgłoszenia od 2022 r.), zostawia budowy, rozbudowy, nadbudowy,
odbudowy i rozbiórki od 2022 r. (bez sieci uzbrojenia, kat. XXVI) i zapisuje je jako JSON pogrupowane
po jednostce ewidencyjnej, a w dużych jednostkach po obrębie:
  <out>/<jednostka>.json          {"v":1,"o":{"0003":[rekord, ...]}}  albo  {"v":1,"chunks":{"0001":"0","0002":"0","0003":"1",...}}
  <out>/<jednostka>/<paczka>.json {"v":1,"o":{"0001":[...],"0002":[...]}}  (kolejne obręby po ok. 600 rekordów)
  <out>/meta.json                 {"v":1,"d":"2026-12-02","n":rekordy}  (data tylko tutaj: niezmienione pliki nie są wysyłane ponownie)
rekord: [działka (np. "212" albo "AR_38.118"), rodzaj B/R/N/O/D, kategoria, data, opis, adres, kubatura, inwestor, p/z, numer sprawy]
Działki lokalizuje przeglądarka przez ULDK (GetParcelById), więc indeks nie ma współrzędnych.

Użycie: python3 scripts/permits_index.py <katalog_wyjściowy> [katalog_z_pobranymi_zip]
"""
import csv, io, json, os, pathlib, re, sys, time, urllib.request, zipfile
from collections import defaultdict

BASE = "https://wyszukiwarka.gunb.gov.pl/pliki_pobranie/"
WOJ = ["dolnoslaskie", "kujawsko-pomorskie", "lubelskie", "lubuskie", "lodzkie", "malopolskie", "mazowieckie", "opolskie",
       "podkarpackie", "podlaskie", "pomorskie", "slaskie", "swietokrzyskie", "warminsko-mazurskie", "wielkopolskie", "zachodniopomorskie"]
SINCE = "2022-01-01"
KIND = {"budowa": "B", "rozbudowa": "R", "nadbudowa": "N", "odbudowa": "O", "rozbiórka": "D"}
SPLIT = 600                      # jednostki z większą liczbą rekordów dzielimy na pliki obrębów
UNIT = re.compile(r"^\d{6}_\d$")
BUILDINGS = {"I", "II", "III", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII"}
NETWORK = re.compile(r"sie(ć|ci)\b|światłowod|kabl|kanalizac|wodociąg|gazociąg|instalacj|przyłącz|oświetleni|radiokomunikac", re.I)
csv.field_size_limit(10_000_000)


def fetch(name, cache):
    p = pathlib.Path(cache) / f"wynik_{name}.zip"
    if not p.exists() or p.stat().st_size < 1000:
        for attempt in range(4):
            try:
                req = urllib.request.Request(BASE + p.name, headers={"User-Agent": "Landsight/1.0 (open-source portfolio project)"})
                with urllib.request.urlopen(req, timeout=600) as r, open(p, "wb") as f:
                    while chunk := r.read(1 << 20):
                        f.write(chunk)
                break
            except Exception as e:                                  # serwer GUNB bywa wolny: ponawiamy z przerwą
                print("retry", p.name, e, file=sys.stderr); time.sleep(10 * (attempt + 1))
    return p


def rows(zpath):
    with zipfile.ZipFile(zpath) as z:
        with z.open(z.namelist()[0]) as raw:
            r = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""), delimiter=";")
            head = next(r)
            for row in r:
                if len(row) == len(head):
                    yield dict(zip(head, row))


def clean(s, n):
    s = re.sub(r"\s+", " ", (s or "").replace('"', "")).strip(" ,;")
    return s[:n]


def addr(d):
    ul = clean(d.get("ulica", ""), 60)                              # "ulica_dalej" to początek nazwy (np. "ks. Bernarda" + "Sychty")
    street = " ".join(x for x in [clean(d.get("cecha", ""), 8) if ul else "", clean(d.get("ulica_dalej", ""), 40), ul, clean(d.get("nr_domu", ""), 12)] if x)
    return ", ".join(x for x in [street, clean(d.get("miasto", ""), 40)] if x)


def record(d, src):
    kind = KIND.get((d.get("nazwa_zamierzenia_bud") or d.get("rodzaj_zam_budowlanego") or "").split(" ")[0].lower())
    cat = (d.get("kategoria") or "").strip()
    if not kind or cat == "XXVI" or (src == "z" and cat == "VIII"):
        return None
    desc = clean(d.get("nazwa_zam_budowlanego"), 160)
    if cat not in BUILDINGS and NETWORK.search(desc):                # sieci i instalacje opisane w innych kategoriach
        return None
    date = (d.get("data_wydania_decyzji") if src == "p" else d.get("data_wplywu_wniosku_do_urzedu")) or d.get("data_wplywu_wniosku") or ""
    date = date[:10]
    if date < SINCE:
        return None
    unit, obr, nr = (d.get("jednosta_numer_ew") or d.get("jednostki_numer") or "").strip(), (d.get("obreb_numer") or "").strip(), (d.get("numer_dzialki") or "").strip()
    if not UNIT.match(unit) or not re.fullmatch(r"\d{4}", obr) or not re.fullmatch(r"[\w/]{1,20}", nr):
        return None
    ark = (d.get("numer_arkusza_dzialki") or "").strip()
    pid = f"AR_{ark}.{nr}" if re.fullmatch(r"\w{1,6}", ark) else nr
    kub = d.get("kubatura", "").replace(",", ".").strip()
    try: kub = round(float(kub)) if kub else 0
    except ValueError: kub = 0
    inv = clean(d.get("nazwa_inwestor", ""), 70)                    # GUNB publikuje tylko inwestorów niebędących osobami fizycznymi
    case = clean(d.get("numer_gunb") or d.get("numer_ewidencyjny_system"), 48)
    return unit, obr, [pid, kind, cat, date, desc, addr(d), kub, inv, src, case]


def main(out, cache):
    out = pathlib.Path(out); out.mkdir(parents=True, exist_ok=True); pathlib.Path(cache).mkdir(parents=True, exist_ok=True)
    data = defaultdict(lambda: defaultdict(list)); n = 0
    sources = [(w, "p") for w in WOJ] + [("zgloszenia_2022_up", "z")]
    for name, src in sources:
        zp = fetch(name, cache); k = 0
        for d in rows(zp):
            rec = record(d, src)
            if rec:
                data[rec[0]][rec[1]].append(rec[2]); k += 1
        n += k; print(f"{name}: {k}", file=sys.stderr)
    files = 0; size = 0
    def dump(path, obj):
        nonlocal files, size
        path.parent.mkdir(parents=True, exist_ok=True); b = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
        path.write_bytes(b); files += 1; size += len(b)
    for unit, obr in data.items():
        for lst in obr.values():
            lst.sort(key=lambda r: r[3], reverse=True)
        total = sum(len(v) for v in obr.values())
        if total > SPLIT:
            chunks, cur, cnt, idx = {}, {}, 0, 0
            for o in sorted(obr):
                if cur and cnt + len(obr[o]) > SPLIT:
                    dump(out / unit / f"{idx}.json", {"v": 1, "o": cur}); idx += 1; cur, cnt = {}, 0
                cur[o] = obr[o]; cnt += len(obr[o]); chunks[o] = str(idx)
            dump(out / unit / f"{idx}.json", {"v": 1, "o": cur})
            dump(out / f"{unit}.json", {"v": 1, "chunks": chunks})
        else:
            dump(out / f"{unit}.json", {"v": 1, "o": obr})
    dump(out / "meta.json", {"v": 1, "d": time.strftime("%Y-%m-%d"), "n": n})
    print(f"rekordy {n}, jednostki {len(data)}, pliki {files}, {size / 1e6:.1f} MB", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.environ.get("GUNB_CACHE", "/tmp/gunb"))
