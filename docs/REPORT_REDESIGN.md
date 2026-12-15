# Przebudowa raportu: rzetelnie, po ludzku, premium (grudzień 2026)

Cel: raport to czyste zestawienie danych, warstw, wniosków i listy kontrolnej. Bez czatu AI, bez sztucznych ocen „X/100”,
z jasnym typem źródła przy każdej karcie i z tym, czego raport nie zastępuje.

## Zasady treści

- Piszemy prosto i o skutkach: teren → roboty ziemne, posadowienie, podjazd, odwodnienie; woda → ryzyko zalania i zastoisk;
  zmiany w czasie → nowa zabudowa, wycinka, zmiana pokrycia.
- Bez punktacji 0–100 i bez procentów „dopasowania”. Stany listy kontrolnej (w porządku / do sprawdzenia / ryzyko / brak danych)
  i liczby z danych (metry, dB, godziny, stopnie) zostają.
- Przybliżenia nazywamy przybliżeniami. Każda karta ma typ źródła:
  - **Rejestr / dane oficjalne** (ISOK, MPZP, plan ogólny, EGiB, ULDK, GESUT, GUNB, mapy hałasu GIOŚ, SOPO),
  - **Obraz / pomiar** z rokiem i skalą (Sentinel-2 10 m, Landsat 30 m, LiDAR 1 m / NMPT 2 m, ortofotomapa),
  - **Szacunek / model** (hałas z OSM, nasłonecznienie, prywatność, CAMS, ERA5, wskaźniki satelitarne).
- Każda karta ma zwinięty blok „Ograniczenia i źródło”: skąd dane, jaka skala/rok, czego raport nie zastępuje
  (badania gruntu, aktualnych dokumentów urzędowych i geodezyjnych, wizji lokalnej).

## Etapy i pliki

### A. Bez asystenta AI i bez punktacji (zrobione)
- `site/index.html`: usunięty panel `#ask`.
- `site/assets/app.js`: usunięte `bindAsk`, `ask`, `sample`; indeks 0–100 nie jest już pokazywany (`grade-note`, paski `cats`, PDF);
  „Dopasowanie” bez średniej w procentach: stan każdego ważnego kryterium (jego najsłabsza pozycja) i „N z M bez zastrzeżeń”.
- `site/assets/i18n.js`: bez kluczy `ask.*`; `why.heat*` opisowo zamiast „{v}/100”; `fit.*` bez procentów.
- `site/assets/styles.css`: bez `.ask`/`.answer`; `.fit-crit`.

### B. „Werdykt w 30 sekund” na górze raportu
- `site/index.html`: sekcja `#v30` w `.report-overview` zamiast karty „W skrócie” + kafla kompletności.
- `site/assets/app.js`: `renderV30(r, I)` (z `renderVerdictNow`): opis miejsca (`v30Lead`, zdania składane ze stanów listy),
  trzy kolumny „Co na plus” (good), „Na co zwrócić uwagę” (bad/warn z linkami do paneli), „Co sprawdzić przed decyzją”
  (`chk.<klucz>` dla pozycji warn/bad/na + stałe: dokumenty planistyczne, wizja lokalna), pasek kompletności warstw
  (gotowe / w toku / problem źródła, z „Spróbuj ponownie”). Zdjęcie działki zostaje (mniejsze, obok opisu).
- PDF: ta sama sekcja na okładce nad listą kontrolną.

### C. Lista kontrolna w 4 etapach
- `site/assets/app.js`: `STAGES` (1 woda, teren i zagrożenia; 2 planowanie, zabudowa i media; 3 otoczenie, hałas i mikroklimat;
  4 zmiany w czasie i weryfikacja), `renderVerdictNow` grupuje pozycje w etapy, każdy z blokiem „Potwierdź samodzielnie”
  (`chk.*`); cel „Dom/Działka” zmienia kolejność w etapie, nie etapy. PDF i tryb „Eksploruj” w tej samej kolejności.

### D. Spójne karty
- `site/index.html`: w nagłówku każdego panelu znacznik `data-src="reg|img|est"` + skala/rok (`eyebrow`).
- `site/assets/app.js`: `cardHead(id)` dopisuje „Co to oznacza w praktyce” (`pr.<panel>`) pod nagłówkiem i `limits(id)`
  („Ograniczenia i źródło”, `lim.<panel>`) na końcu; istniejące `why()` zostają jako „Jak to czytać?”.
- `site/assets/styles.css`: `.src-tag` (trzy spokojne odcienie z tokenów), większe odstępy kart, `tabular-nums` w liczbach.

### E. Porównywarka i szlif
- `renderCmp`: przełącznik „Tylko różnice” (domyślnie) / „Wszystkie pozycje” (localStorage `landsight.cmpdiff`).
- Szkielety ładowania per karta (już `skel()`), bez blokowania całego raportu; oddech i obramowania z tokenów.
