# Landsight: zasady pracy w repozytorium

Satelitarny raport ryzyk nieruchomości. Statyczny frontend (vanilla JS, bez bundlera) + pipeline w Pythonie.

## Układ
- `site/index.html`: szkielet strony (bez `<html>/<head>`; nagłówek dokleja build albo środowisko artefaktów Claude).
- `site/assets/app.js`: cała logika (routing po `#hash`, mapa na Canvas, raport, wykresy SVG, asystent AI).
- `site/assets/i18n.js`: słowniki PL/EN. **Każdy tekst UI dodajemy w obu językach** (`t("klucz", {zmienne})`).
- `site/assets/styles.css`: tokeny kolorów na `:root` + tryb ciemny; nie używaj kolorów spoza tokenów.
- `site/content/{pl,en}/{start,architektura,plan}.html`: treści podstron, ta sama struktura i identyfikatory w obu językach.
- `site/data/<id>/`: wyniki pipeline'u (`report.json` + warstwy PNG/JPG 400×400 px, 10 m/px).
- `pipeline/`: `extract_s2.py` (katalog scen + maska chmur), `products.py` (warstwy, wskaźniki, oceny).

## Polecenia
- Sprawdzenie tłumaczeń: `python3 scripts/check_i18n.py`
- Build Pages: `./scripts/build_pages.sh` → `_site/`; podgląd: `cd _site && python3 -m http.server 8000`
- Test dymny (Playwright): `node scripts/smoke.js http://localhost:8000/`
- Wdrożenie: push na `main` uruchamia `.github/workflows/pages.yml`; ręcznie: `./scripts/deploy_pages.sh`
- Nowa lokalizacja: dopisz do `pipeline/locations.json`, uruchom `extract_s2.py <id>` i `products.py <id>`, dodaj id do `LOCS` w `app.js` oraz `loc.<id>.name/kind` w `i18n.js`.

## Zasady
- Liczby w raporcie muszą pochodzić z danych (`report.json`); nie wpisujemy wartości na sztywno.
- Język wybierany: `?lang=` → localStorage `landsight.lang` → język przeglądarki.
- Przed commitem: `check_i18n.py` i test dymny bez błędów.
