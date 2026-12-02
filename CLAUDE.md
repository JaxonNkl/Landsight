# Landsight: zasady pracy w repozytorium

Satelitarny raport ryzyk nieruchomości. Statyczny frontend (vanilla JS, bez bundlera), silnik w Pythonie, API na Cloudflare Workers.

Architektura beta (0 zł): strona + API = Cloudflare Worker (`worker/`), cache raportów = R2, obliczenia = Hugging Face Space (`backend/`, Docker). GitHub Pages to lustro samego demo (bez API).

## Układ
- `site/index.html`: szkielet strony (bez `<html>/<head>`; nagłówek dokleja build albo środowisko artefaktów Claude).
- `site/assets/app.js`: cała logika (routing po `#hash`, mapa na Canvas, raport, wykresy SVG, asystent AI).
- `site/assets/i18n.js`: słowniki PL/EN. **Każdy tekst UI dodajemy w obu językach** (`t("klucz", {zmienne})`).
- `site/assets/styles.css`: tokeny kolorów na `:root` + tryb ciemny; nie używaj kolorów spoza tokenów.
- `site/content/{pl,en}/{start,architektura,plan}.html`: treści podstron, ta sama struktura i identyfikatory w obu językach.
- `site/data/<id>/`: wyniki pipeline'u (`report.json` + warstwy PNG/JPG 400×400 px, 10 m/px).
- `pipeline/`: skrypty, którymi policzono 4 lokalizacje demo (`site/data/`).
- `backend/landsight_engine.py`: silnik raportu dla dowolnego punktu w Polsce (`compute_report(lat, lon)`); `backend/api.py`: FastAPI z kolejką i geokodowaniem.
- `worker/src/index.js`: Worker (statyczne pliki z `_site/` + `/api/*`: limit dzienny na IP, cache w R2, proxy do Space).
- `site/assets/config.js`: generowany przez build; `api: true` tylko przy `LANDSIGHT_API=1` (wersja Cloudflare).

## Polecenia
- Sprawdzenie tłumaczeń: `python3 scripts/check_i18n.py`
- Build Pages: `./scripts/build_pages.sh` → `_site/`; podgląd: `cd _site && python3 -m http.server 8000`
- Test dymny (Playwright): `node scripts/smoke.js http://localhost:8000/`
- Wdrożenie: push na `main` uruchamia `pages.yml` (GitHub Pages) i `deploy.yml` (Space + Worker; wymaga sekretów HF_TOKEN, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).
- Backend lokalnie: `cd backend && pip install -r requirements.txt && uvicorn api:app --port 7860`
- Worker lokalnie: `LANDSIGHT_API=1 ./scripts/build_pages.sh && cd worker && npm ci && npx wrangler dev` (SPACE_URL w wrangler.toml wskazuje na localhost:7860)
- Test silnika: `python3 -c "import landsight_engine as e; print(e.compute_report(52.23, 21.01)[0]['scores'])"` w `backend/`
- Nowa lokalizacja: dopisz do `pipeline/locations.json`, uruchom `extract_s2.py <id>` i `products.py <id>`, dodaj id do `LOCS` w `app.js` oraz `loc.<id>.name/kind` w `i18n.js`.

## Zasady
- Liczby w raporcie muszą pochodzić z danych (`report.json`); nie wpisujemy wartości na sztywno.
- Język wybierany: `?lang=` → localStorage `landsight.lang` → język przeglądarki.
- Przed commitem: `check_i18n.py` i test dymny bez błędów (dla zmian w API także na `wrangler dev`).
- Zmieniając format `report.json`, podbij `ENGINE_VERSION` w silniku; stare raporty w R2 zostają, więc frontend musi czytać oba formaty.
