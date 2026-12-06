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

**Funkcje aplikacji** (stan z grudnia 2026):

- **Raport i lista kontrolna:** raport dla dowolnego adresu lub działki, liczony w przeglądarce. Lista kontrolna „czy to dobre miejsce do budowy i zamieszkania” rozróżnia „brak danych” od „brak ryzyka”.
- **Zagrożenia:** powódź (mapy ISOK Wód Polskich, powódź 2024 z Sentinel-2), osuwiska (SOPO PIG-PIB), hałas (mapy akustyczne GIOŚ, a bez nich szacunek z OSM), jakość powietrza (CAMS), upał (temperatura powierzchni z Landsat, klimat ERA5-Land).
- **Planowanie:** plan miejscowy (KIMPZP), granice działki (ULDK), budowy w promieniu 500 m (rejestr GUNB).
- **Otoczenie:** media przy działce (GESUT powiatów przez KIUT), linie energetyczne, ochrona przyrody, usługi i przystanki (OpenStreetMap).
- **Teren i światło:** nasłonecznienie z modelu budynków i drzew (LiDAR NMPT), widok na góry.
- **Mapa i historia:** zdjęcie lotnicze GUGiK z archiwum roczników i porównaniem przed/po, warstwy satelitarne (NDVI, zmiany, pokrycie terenu, woda).
- **Teren 3D:** model z LiDAR GUGiK z warstwicami, zbliżenie działki z siatką 1 m i przelot.
- **Narzędzia:** porównanie do 3 adresów, eksport do PDF, udostępniany link, asystent AI odpowiadający na podstawie danych raportu i pełna proweniencja (ID każdej sceny źródłowej).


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
  content/{pl,en}/        treść strony głównej (PL / EN)
  data/                   wyniki pipeline'u: warstwy i report.json
scripts/                  build, wdrożenie, test tłumaczeń, test dymny
```

Strona jest dwujęzyczna (PL / EN): przełącznik w nawigacji albo `?lang=en` w adresie, np. [wersja angielska](https://jaxonnkl.github.io/Landsight/?lang=en).

## Raport dla dowolnego adresu (beta)

Wersja na Cloudflare liczy raport dla każdego adresu lub numeru działki w Polsce **bezpośrednio w przeglądarce użytkownika**: Web Worker czyta fragmenty scen Sentinel-2 (Cloud-Optimized GeoTIFF) prosto z AWS Open Data, liczy wskaźniki i zapisuje gotowy raport w IndexedDB. Silnik pobiera ok. 40 MB, a jego praca trwa ok. 11 s (zbiory danych pobierane równolegle). Ponowne otwarcie jest natychmiastowe. Nie ma serwera obliczeniowego, więc projekt kosztuje 0 zł niezależnie od ruchu (plany darmowe Cloudflare).

| Element | Gdzie | Plik |
|---|---|---|
| Silnik raportu | przeglądarka (Web Worker, geotiff.js + proj4) | `site/assets/engine.worker.js` |
| Strona + pośrednik API (geokodowanie, usługi bez CORS, cache wolnych źródeł) | Cloudflare Workers + KV, plan darmowy | `worker/src/index.js` |
| Silnik referencyjny (pełna rozdzielczość, demo) | Python | `backend/landsight_engine.py` |

**Niezawodność źródeł.** Raport korzysta z kilkunastu publicznych usług. Niektóre bywają wolne (GUGiK liczy model budynków i drzew dla nowego miejsca od 15 s do ponad 90 s) albo niedostępne (serwery powiatów, gmin, Overpass).

- Wolne i zawodne wyniki (modele terenu GUGiK, mapy uzbrojenia powiatów, plany miejscowe) Worker zapisuje w cache brzegu i w R2 (bez R2: KV, tylko modele terenu). Model terenu liczy się raz na 30 dni, a gdy powiat albo gmina nie odpowiada, raport dostaje ostatnią dobrą kopię (do 35 dni).
- Model terenu do widoku 3D zamawiamy z wyprzedzeniem.
- Czego nie udało się sprawdzić, raport i PDF pokazują jako „brak danych” albo „nie sprawdzono”.
- Codzienny test 28 źródeł (`scripts/health.js`, workflow `health.yml`) zakłada zgłoszenie, gdy coś przestaje działać.

Wdrożenie jest automatyczne (`.github/workflows/deploy.yml`) po dodaniu sekretów `CLOUDFLARE_API_TOKEN` i `CLOUDFLARE_ACCOUNT_ID`.

## Dane i metodyka

| Źródło | Użycie |
|---|---|
| Sentinel-2 L2A (`sentinel-cogs`, AWS) | RGB, NDVI (mediana letnia), MNDWI (zalew), detekcja zmian |
| ESA WorldCover 2021, 10 m | Pokrycie terenu |
| LiDAR GUGiK: NMT (teren) i NMPT (budynki, drzewa) | Wysokość, nachylenie, HAND, nasłonecznienie, teren 3D (zapasowo Copernicus DEM GLO-30) |
| Rejestry urzędowe | ISOK (Wody Polskie), SOPO (PIG-PIB), KIMPZP, ULDK, KIUT/GESUT (GUGiK), RWDZ (GUNB), mapy akustyczne (GIOŚ) |
| Landsat 8/9 (Planetary Computer), CAMS i ERA5-Land (Open-Meteo), OpenStreetMap | Temperatura powierzchni, powietrze, klimat, otoczenie |
| JRC Global Surface Water 1984–2021 | Historia występowania wody |

- **NDVI** = (B08 − B04) / (B08 + B04). Używane są tylko sceny z ≥ 97% czystych pikseli w AOI (maska SCL).
- **Zalew** to MNDWI = (B03 − B11) / (B03 + B11) > 0,05 po zdarzeniu, przy czym przed zdarzeniem był tam ląd, a piksel nie należy do stałych wód JRC.
- **Zmiany** to spadek letniej mediany NDVI o > 0,22 względem roku bazowego. Szum usuwa otwarcie morfologiczne.
- **Ograniczenia:**
  - Siatka raportu ma 10 m (1 m tylko w zbliżeniu 3D).
  - Ocena upału w składowej oceny pochodzi z pokrycia terenu (temperatura z Landsat jest osobnym panelem).
  - Dane rejestrów bywają niepełne albo chwilowo niedostępne.

  Strategia produktu i dalsze kroki: [docs/PRODUCT_STRATEGY.md](docs/PRODUCT_STRATEGY.md).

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

Zawiera zmodyfikowane dane Copernicus Sentinel (2017–2025). ESA WorldCover 2021 (CC BY 4.0). Copernicus DEM GLO-30. JRC Global Surface Water (Pekel i in., 2016, *Nature*). Ortofotomapa, NMT, NMPT, granice działek i uzbrojenie terenu: © GUGiK (geoportal.gov.pl, ULDK, KIUT). Obszary zagrożenia powodziowego: Wody Polskie (WORP 2025, usługa INSPIRE). Osuwiska: PIG-PIB (SOPO). Mapy akustyczne: GIOŚ (CC BY 4.0). Rejestr budów: GUNB. © współtwórcy OpenStreetMap (ODbL). Szczyty: GeoNames (CC BY 4.0). Landsat: USGS przez Microsoft Planetary Computer. Powietrze i klimat: Copernicus CAMS i ERA5-Land przez Open-Meteo. Raport ma charakter informacyjny i nie zastępuje ekspertyzy.
