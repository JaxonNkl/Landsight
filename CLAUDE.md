# Landsight: zasady pracy w repozytorium

Satelitarny raport ryzyk nieruchomości. Statyczny frontend (vanilla JS, bez bundlera), silnik w Pythonie, API na Cloudflare Workers.

Architektura beta (0 zł): raporty liczy **przeglądarka użytkownika** (`site/assets/engine.worker.js`, Web Worker czytający COG-i Sentinel-2 wprost z AWS). Cloudflare Worker (`worker/`) serwuje stronę i jest małym pośrednikiem (geokodowanie, archiwa bez CORS, zapasowy STAC). Gotowe raporty zapisują się w IndexedDB przeglądarki. GitHub Pages to lustro samego demo (bez API).

## Układ
- `site/index.html`: szkielet strony (bez `<html>/<head>`; nagłówek dokleja build albo środowisko artefaktów Claude).
- `site/assets/app.js`: cała logika (routing po `#hash`, mapa na Canvas, raport, wykresy SVG, asystent AI).
- `site/assets/i18n.js`: słowniki PL/EN. **Każdy tekst UI dodajemy w obu językach** (`t("klucz", {zmienne})`).
- `site/assets/styles.css`: tokeny kolorów na `:root` + tryb ciemny; nie używaj kolorów spoza tokenów.
- `site/content/{pl,en}/start.html`: strona główna produktu (hero z wyszukiwarką `#hq`, sekcje `#co-sprawdzamy`, `#jak-to-dziala`, `#przyklady`, `#pytania`), ta sama struktura i identyfikatory w obu językach. Podstrony architektury i planu usunięte w becie (są w historii git).
- `site/data/<id>/`: wyniki pipeline'u (`report.json` + warstwy PNG/JPG 400×400 px, 10 m/px).
- `pipeline/`: skrypty, którymi policzono 4 lokalizacje demo (`site/data/`).
- `site/assets/engine.worker.js`: silnik w przeglądarce (geotiff.js, proj4, mgrs z `site/assets/vendor/`). Plan pobierania jest oszczędny (SCL 20 m, NDVI z przeglądu 20 m, ~30 MB i ~20 s na raport na produkcji); zmieniając go, mierz MB w teście e2e.
- `backend/landsight_engine.py`: silnik referencyjny w Pythonie (pełna rozdzielczość, do porównań i liczenia demo); `backend/api.py`: wersja serwerowa (nieużywana w becie: darmowe Docker Spaces na Hugging Face zniknęły).
- `worker/src/index.js`: Worker (statyczne pliki z `_site/` + `/api/health|geocode|reverse|proxy|stac|tiles|ortho`; `ortho` = GUGiK z cache 30 dni na brzegu).
- `site/assets/config.js`: generowany przez build; `api: true` tylko przy `LANDSIGHT_API=1` (wersja Cloudflare); `print: true` w każdym buildzie (w podglądzie Claude druk jest zablokowany).
- Domyślna warstwa mapy: **zdjęcie lotnicze** (`AER`, osobny stan na lokalizację; ortofotomapa GUGiK z WMS `mapy.geoportal.gov.pl` w EPSG:3857, CORS; wczytywanie stopniowe 1024 → 2048 px, przy zoomie ≥ 2 → 4096 px, zamawiane od razu w `selectLoc`; wskaźnik `#aer-load`; rzutowane afinicznie na siatkę UTM; trafia też do PDF). Sentinel-2 to warstwa „Satelita” z delikatnym wyostrzeniem (`sharpen`).
- Model terenu: **LiDAR GUGiK** (NMT, WCS `PZGIK/NMT/GRID1/WCS/DigitalTerrainModelFormatTIFF`, coverage `DTM_PL-KRON86-NH_TIFF`, EPSG:2180, float32, bez CORS → Worker `/api/nmt` z cache); silnik w przeglądarce pobiera 420×420 px i przelicza na siatkę UTM, zapasowo Copernicus GLO-30 (`dem_source` w raporcie). Demo przeliczone `scripts/lidar_demo.py`.
- Dane urzędowe (`applyGov`, `ensureGov`, `drawParcel` w `app.js`; `scripts/gov_data.py` dla demo): mapy ISOK/WORP 2025 Wód Polskich (WMS INSPIRE `wody.isok.gov.pl/wss/INSPIRE/INSPIRE_NZ_HY_WORP_WMS`, warstwy `NZ.HazardArea` i `NZ.ObservedEvent`, w EPSG:258xx = siatka raportu, CORS) oraz działka z ULDK GUGiK (`GetParcelByXY`, CORS). Pola `isok` i `parcel` w report.json + maski `isok_haz.png`/`isok_hist.png`; raporty na żądanie pobierają je w przeglądarce i zapisują do IndexedDB. `applyGov` ogranicza ocenę powodzi (zalany punkt 20, obszar zagrożenia 50, zalanie w 250 m 55, zagrożenie >20% w 250 m 70) i przelicza ocenę łączną; `scores_raw` trzyma wynik silnika. Szczegółowe mapy MZP (Q1%/Q10%) w Hydroportalu wymagają logowania (401): nie używamy ich ani nie obchodzimy zabezpieczeń.
- Plan miejscowy: Worker `/api/mpzp` (GetFeatureInfo w zbiorczej usłudze KIMPZP GUGiK, formaty gmin czytane ogólnie z tabel HTML) + warstwa `mpzp` (GetMap `raster,wektor-str`, 4 kafle 2048 px w EPSG:3857, CORS). Gminy często nie odpowiadają: panel ma komunikaty dla `none`/`no_service`/`unavailable`.
- Budowy w okolicy: `scripts/permits_index.py` buduje przy wdrożeniu `_site/permits/` z rejestru RWDZ GUNB (16 województw + zgłoszenia, od 2022 r., ~200 MB, ~7 tys. plików; limit Workers to 20 tys. plików). Przeglądarka: obręby wokół pinezki z ULDK `GetRegionByXY`, sprawy z indeksu, działki z ULDK `GetParcelById` (z `AR_` i bez), do 140 zapytań, promień 500 m.
- Temperatura (`loadLst`, `loadClimate`, `renderTemp`, `renderClimate` w `app.js`, panele `#temp-row`): temperatura powierzchni z Landsat 8/9 Collection 2 L2 (Microsoft Planetary Computer: STAC + token SAS, COG-i z `landsateuwest.blob.core.windows.net`, CORS), do 6 bezchmurnych letnich scen (QA_PIXEL) z ostatnich lat, średnia z odchyleń od średniej sceny, ~5 MB i ~7 s; zastępuje na mapie wskaźnik `heat` (warstwa „Temperatura”). Klimat: Open-Meteo archive (ERA5-Land, 10 pełnych lat, CORS, koszt ~78/600 limitu na minutę na IP), skrót w localStorage `landsight.clim.*`. Ocena `heat` nadal pochodzi z silnika.
- Widok na góry (`loadView`, `vwCompute`, `renderView`, `drawView`, warstwa `view`, panel `#view`): horyzont 360° (1440 promieni do 150 km) z oka na 1,7/4,5/7,5/10,5 m: do 2 km NMT z raportu (`dem.png`), dalej Copernicus GLO-30 przez `/api/proxy` (przeglądy 120 m do 15 km i 240 m dalej, tylko kafle na drodze do szczytów), krzywizna z refrakcją k = 0,13. Szczyty z `site/data/peaks.json` (`scripts/peaks_index.py`, GeoNames CC BY 4.0); widoczność z tolerancją ~25 m (las na grani). Wysokość zasłaniająca najwyższy szczyt w 30–500 m, budowy GUNB w kierunku widoku i plan miejscowy co ~150 m w jego stronie. Bez API panel ukryty (bucket DEM bez CORS).
- Osuwiska (`loadSlide`, `drawSlide`, warstwa `slide`): OGC API Features PIG-PIB „Zagrożenia geologiczne” (`inspire.pgi.gov.pl/ows/datasets/org.2.2cdb57ed-…_ogcapi`, kolekcje `ObservedEvent` = osuwiska SOPO i `HazardArea` = tereny zagrożone, CORS, ~1,4 MB na raport). Usługi WMS `cbdgmapa.pgi.gov.pl` i GDOŚ `sdi.gdos.gov.pl` są za ochroną antybotową/blokadą: nie obchodzimy jej.
- Media przy działce (`loadMedia`, `renderMedia`, `mediaVerdict`, warstwa `media`, panel `#media`): KIUT GUGiK (`integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu`, warstwy `przewod_*`) przekierowuje GetMap do serwera GESUT powiatu (często bez CORS, bywa 522) → Worker `/api/kiut` (EPSG:2180, okno ≤ 500 m, przekierowania krok po kroku, jedna ponowna próba, cache 7 dni; zapasowo przeglądarka prosto z KIUT). Sieci rysują się tylko w skali ≤ 1:1000, więc okno 200 × 200 m przy 800 px; odległość od granicy działki z kanału alfa. Usługa KGESUT (`MapServer_KGESUT_WMS`: turbiny, wieże, hydranty, stacje ładowania) ma wybiórcze dane (0 turbin pod Margoninem), a jej WFS zwraca 401: nie używamy. Napięcia linii (WN) jeszcze nie rozróżniamy.
- PDF: po miniaturach satelitarnych rząd „Mapy z rejestrów urzędowych” (ISOK, plan miejscowy, osuwiska, media w zbliżeniu ×10), tylko warstwy już wczytane; `exportPdf` czeka do ~20 s na plan i ISOK.
- Łączna ocena (`verdictItems`, `renderVerdict`, panel `#verdict` pod mapą, też w PDF i dla asystenta): lista kontrolna powódź, osuwiska, plan miejscowy, budowy, teren, upał, zieleń, widok; statusy good/warn/bad/wait/na odświeżane, gdy dochodzą dane asynchroniczne. Hałas, linie WN i ochrona przyrody: jeszcze nie (KIUT GUGiK przy dużej skali odsyła do serwerów powiatów, usługi EEA bywały niedostępne).
- Funkcje w `app.js`: podkład z nazwami ulic (`LBL`; kafelki CARTO przez Workera `/api/tiles/z/x/y.png` z sekretem `CARTO_KEY`, rzutowane afinicznie na siatkę UTM; bez API warstwa wyłączona), eksport raportu do PDF (`exportPdf`: jsPDF 3.0.1 + Inter TTF z `vendor/`, ładowane leniwie po kliknięciu „Zapisz raport”), lista „Twoje raporty” (`recent` w localStorage; pełne raporty w IndexedDB).
- Adresy: `#<demo-id>`, `#r-<lat*1e4>-<lon*1e4>` (raport na żądanie), `#start|demo`, kotwice sekcji strony głównej, `#szukaj` (fokus na wyszukiwarce).
- Wyszukiwarka: `bindSearch(input, lista)` używana w hero (`#hq`) i w raporcie (`#q`); wybór adresu ustawia `#r-…` (`pendingLabel` przenosi nazwę).
- Domena produkcyjna: **https://landsight.pl** (+ www), podpięta w panelu Cloudflare (Workers → landsight → Settings → Domains & Routes), nie w `wrangler.toml`. Zmienna `CUSTOM_DOMAIN` w workflow jest opcjonalna i wymaga tokenu z uprawnieniami strefy (Zone Read, Workers Routes Edit, DNS Edit); obecnie nieustawiona.
- Sekret `CARTO_API_KEY` (GitHub) → `CARTO_KEY` (Worker): klucz basemaps CARTO ograniczony do domen landsight.pl, www.landsight.pl, landsight.jaceknykiel.workers.dev.

## Polecenia
- Sprawdzenie tłumaczeń: `python3 scripts/check_i18n.py`
- Build Pages: `./scripts/build_pages.sh` → `_site/`; podgląd: `cd _site && python3 -m http.server 8000`
- Test dymny (Playwright): `node scripts/smoke.js http://localhost:8000/` (podmienia kafelki CARTO, obejmuje widok mobilny)
- Wdrożenie: push na `main` uruchamia `pages.yml` (GitHub Pages) i `deploy.yml` (Cloudflare Worker; sekrety CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).
- Backend lokalnie: `cd backend && pip install -r requirements.txt && uvicorn api:app --port 7860`
- Worker lokalnie: `LANDSIGHT_API=1 ./scripts/build_pages.sh && cd worker && npm ci && npx wrangler dev`
- Test silnika: `python3 -c "import landsight_engine as e; print(e.compute_report(52.23, 21.01)[0]['scores'])"` w `backend/`
- Nowa lokalizacja: dopisz do `pipeline/locations.json`, uruchom `extract_s2.py <id>` i `products.py <id>`, dodaj id do `LOCS` w `app.js` oraz `loc.<id>.name/kind` w `i18n.js`.

## Zasady
- Liczby w raporcie muszą pochodzić z danych (`report.json`); nie wpisujemy wartości na sztywno.
- Język wybierany: `?lang=` → localStorage `landsight.lang` → język przeglądarki.
- Przed commitem: `check_i18n.py` i test dymny bez błędów (dla zmian w API także na `wrangler dev`).
- Zmieniając format `report.json`, podbij `ENGINE_VERSION` w obu silnikach; raporty zapisane w IndexedDB użytkowników zostają, więc frontend musi czytać stare formaty.
- Nowe hosty danych: jeśli bucket nie ma CORS, dodaj go do `PROXY_HOSTS` w Workerze.
