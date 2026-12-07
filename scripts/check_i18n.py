#!/usr/bin/env python3
"""Sprawdza spójność tłumaczeń: klucze PL/EN w assets/i18n.js, użyte klucze w HTML/JS i komplet plików treści."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent / "site"
src = (root / "assets/i18n.js").read_text()
blocks = dict(re.findall(r"\n  (pl|en): \{(.*?)\n  \},", src, re.S))
keys = {lang: set(re.findall(r'"([\w.]+)":', body)) for lang, body in blocks.items()}
err = []
for a, b in (("pl", "en"), ("en", "pl")):
    for k in sorted(keys[a] - keys[b]):
        err.append(f"brak klucza w {b}: {k}")
used = set(re.findall(r'data-i18n="([\w.]+)"', (root / "index.html").read_text()))
used |= {k for pair in re.findall(r'data-i18n-attr="([^"]+)"', (root / "index.html").read_text()) for k in re.findall(r":([\w.]+)", pair)}
used |= set(re.findall(r'\bt\("([\w.]+)"', (root / "assets/app.js").read_text()))
for module in ("terrain3d.js", "living-atlas.js"):
    used |= set(re.findall(r'\bt\("([\w.]+)"', (root / "assets" / module).read_text()))
for page in ("teren3d.html",):
    h = (root / page).read_text()
    used |= set(re.findall(r'data-i18n="([\w.]+)"', h))
    used |= {k for pair in re.findall(r'data-i18n-attr="([^"]+)"', h) for k in re.findall(r":([\w.]+)", pair)}
for k in sorted(k for k in used - keys["pl"] if not k.endswith(".")):  # dynamiczne prefiksy, np. "ly." + id
    err.append(f"klucz użyty w kodzie, ale nie zdefiniowany: {k}")
for lang in ("pl", "en"):
    for v in ("start",):
        if not (root / f"content/{lang}/{v}.html").exists():
            err.append(f"brak pliku treści: content/{lang}/{v}.html")
print("\n".join(err) if err else f"OK: {len(keys['pl'])} kluczy w obu językach, {len(used)} użytych statycznie.")
sys.exit(1 if err else 0)
