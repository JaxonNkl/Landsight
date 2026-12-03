# Landsight

**[▶ Zobacz demo na żywo](https://jaxonnkl.github.io/Landsight/)** · **See the land before you sign.** Landsight zamienia otwarte dane satelitarne w czytelny raport ryzyk dla konkretnej nieruchomości: powódź, upał, zieleń, zmiany w okolicy i stabilność terenu, z oceną 0–100.

<p align="center"><img src="docs/demo.webp" width="520" alt="Landsight: oś czasu Wilanowa 2018–2025, warstwa zmian i powódź w Nysie we wrześniu 2024"></p>

**Na żywo:** [landsight.pl](https://landsight.pl) (raport dla dowolnego adresu) · [demo na GitHub Pages](https://jaxonnkl.github.io/Landsight/) · [English](https://jaxonnkl.github.io/Landsight/?lang=en)

![Landsight — strona produktu](docs/hero.jpg)

## Co tu jest

To działający prototyp na **prawdziwych danych**. Dla 4 lokalizacji w Polsce przeliczyłem 557 bezchmurnych scen Sentinel-2 L2A z lat 2017–2025, plus warstwy globalne.

| Lokalizacja | Co pokazuje |
|---|---|
| Nysa, Śródmieście | Automatycznie wykryty zalew po powodzi z 15.09.2024 (scena z 18.09.2024): 38 ha wody poza korytem |
| Warszawa, Wilanów | 64 ha zieleni utraconej od 2018 r. pod nowe osiedla |
| Kraków, Kazimierz | Wyraźna miejska wyspa ciepła |
| Szczyrk | Dużo zieleni, ale stok ~15°, czyli ryzyko geotechniczne |

![Demo — raport dla Nysy z warstwą powodzi 2024](docs/demo.jpg)

**Funkcje aplikacji:** raport dla dowolnego adresu lub działki (liczony w przeglądarce), ostre zdjęcie lotnicze GUGiK (~25 cm/px) jako podkład, oficjalne obszary zagrożenia powodziowego i historyczne powodzie (Wody Polskie, WORP 2025), granice działki z ULDK, eksport raportu do PDF jednym kliknięciem, nazwy ulic na zdjęciu satelitarnym, mapa z 9 warstwami (RGB, NDVI, zmiany, pokrycie terenu, strefa zalewowa, historia wód, upał, rzeźba terenu, zdarzenie powodziowe), oś czasu z odtwarzaniem, porównanie przed/po, inspektor pikseli, ocena 0–100 z 5 składowymi, wykresy NDVI i utraty zieleni, lista wykrytych zmian, asystent AI odpowiadający na podstawie danych raportu oraz pełna proweniencja (ID każdej sceny źródłowej).

Strona zawiera też **dokument architektury** i **plan MVP** (roadmapa, sprinty, model biznesowy, ryzyka).

![Architektura](docs/architecture.jpg)

## Struktura

```
pipeline/                 przetwarzanie danych (Python)
  locations.json          lokalizacje demo
  common.py               AOI 4×4 km, odczyt fragmentów COG przez HTTP range requests
  extract_s2.py           katalog scen Sentinel-2 (AWS Open Data), maska chmur SCL
  products.py             warstwy, wskaźniki, oceny → site/data/<id>/
site/
  index.html              szkielet aplikacji
  assets/app.js           logika (vanilla JS + Canvas, bez frameworków)
  assets/i18n.js          słowniki PL / EN
  assets/styles.css       style i tokeny kolorów (tryb jasny i ciemny)
  content/{pl,en}/        treści podstron: start, architektura, plan
  data/                   wyniki pipeline'u: warstwy i report.json
scripts/                  build, wdrożenie, test tłumaczeń, test dymny
```

Strona jest dwujęzyczna (PL / EN): przełącznik w nawigacji albo `?lang=en` w adresie, np. [wersja angielska](https://jaxonnkl.github.io/Landsight/?lang=en).

## Raport dla dowolnego adresu (beta)

Wersja na Cloudflare liczy raport dla każdego adresu lub numeru działki w Polsce **bezpośrednio w przeglądarce użytkownika**: Web Worker czyta fragmenty scen Sentinel-2 (Cloud-Optimized GeoTIFF) prosto z AWS Open Data, liczy wskaźniki i zapisuje gotowy raport w IndexedDB. Nowy raport trwa zwykle 20–40 s i pobiera ok. 30 MB (pomiar na produkcji: 19 s, 28 MB); ponowne otwarcie jest natychmiastowe. Nie ma serwera obliczeniowego, więc projekt kosztuje 0 zł niezależnie od ruchu.

| Element | Gdzie | Plik |
|---|---|---|
| Silnik raportu | przeglądarka (Web Worker, geotiff.js + proj4) | `site/assets/engine.worker.js` |
| Strona + pośrednik API (geokodowanie, archiwa bez CORS) | Cloudflare Workers, plan darmowy | `worker/src/index.js` |
| Silnik referencyjny (pełna rozdzielczość, demo) | Python | `backend/landsight_engine.py` |

Wdrożenie jest automatyczne (`.github/workflows/deploy.yml`) po dodaniu sekretów `CLOUDFLARE_API_TOKEN` i `CLOUDFLARE_ACCOUNT_ID`.

## Dane i metodyka

| Źródło | Użycie |
|---|---|
| Sentinel-2 L2A (`sentinel-cogs`, AWS) | RGB, NDVI (mediana letnia), MNDWI (zalew), detekcja zmian |
| ESA WorldCover 2021, 10 m | Pokrycie terenu |
| Copernicus DEM GLO-30 | Wysokość, nachylenie, HAND (wysokość nad najbliższą wodą) |
| JRC Global Surface Water 1984–2021 | Historia występowania wody |

- **NDVI** = (B08 − B04) / (B08 + B04). Używane są tylko sceny z ≥ 97% czystych pikseli w AOI (maska SCL).
- **Zalew** to MNDWI = (B03 − B11) / (B03 + B11) > 0,05 po zdarzeniu, przy czym przed zdarzeniem był tam ląd, a piksel nie należy do stałych wód JRC.
- **Zmiany** to spadek letniej mediany NDVI o > 0,22 względem roku bazowego. Szum usuwa otwarcie morfologiczne.
- **Ograniczenia prototypu:** HAND liczony z DSM (w miastach zawyżony o budynki), a wskaźnik upału to przybliżenie z pokrycia terenu. W MVP: LiDAR GUGiK, mapy ISOK, Landsat LST.

## Uruchomienie

```bash
pip install rasterio mgrs pyproj scipy pillow requests numpy
cd pipeline
python3 extract_s2.py      # katalog i maska chmur (~1–2 min / lokalizację)
python3 products.py        # warstwy i raporty → site/data/
cd .. && ./scripts/build_pages.sh && cd _site && python3 -m http.server 8000
```

Otwórz `http://localhost:8000/#demo`.

Wersja na GitHub Pages (gałąź `gh-pages`) powstaje skryptem `./scripts/build_pages.sh` (katalog `_site/`). Każdy push na `main` wdraża ją automatycznie przez GitHub Actions; ręcznie: `./scripts/deploy_pages.sh`. Zasady pracy w repo: [CLAUDE.md](CLAUDE.md).

## Atrybucja

Zawiera zmodyfikowane dane Copernicus Sentinel (2017–2025). ESA WorldCover 2021 (CC BY 4.0). Copernicus DEM GLO-30. JRC Global Surface Water (Pekel i in., 2016, *Nature*). Ortofotomapa i granice działek: © GUGiK (geoportal.gov.pl, ULDK). Obszary zagrożenia powodziowego: Wody Polskie (WORP 2025, usługa INSPIRE). Raport ma charakter informacyjny i nie zastępuje ekspertyzy.
