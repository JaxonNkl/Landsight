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

### D. Spójne karty (zrobione)
- `site/index.html`: w nagłówku każdego z 20 paneli raportu znacznik `<span class="src-tag reg|img|est|mix|osm" data-i18n="src.*">`
  („Rejestr / dane oficjalne”, „Obraz / pomiar”, „Szacunek / model”, „Mapa oficjalna lub szacunek”, „Mapa społeczności (OSM)”),
  pod nagłówkiem `p.pr-note` „Co to oznacza w praktyce:” (`pr.<panel>`), na końcu `details.lim` „Ograniczenia i źródło”
  (`lim.<panel>`: źródło, skala/rok i czego raport nie zastępuje). Elementy są poza `.panel-b`, więc funkcje `render*`
  (które nadpisują `.panel-b`) ich nie kasują; teksty statyczne przez `data-i18n`.
- `site/assets/styles.css`: `.src-tag` (rejestr w kolorze akcentu, szacunki z przerywaną ramką), `.pr-note`, `.lim`,
  `tabular-nums` w `.panel-b`.

### E. Porównywarka i szlif (zrobione)
- `renderCmp`: przełącznik `.cmp-mode` „Tylko różnice” (domyślnie) / „Wszystkie pozycje” (localStorage `landsight.cmpdiff`);
  ukryte są wiersze z tym samym stanem we wszystkich adresach (bez wczytywanych), pod tabelą „Ukryto N pozycji” + „Pokaż wszystkie”.
- Szkielety ładowania per karta (`skel()`), bez blokowania całego raportu.
- Upał: gdy okolica jest chłodna (las), a miejsce cieplejsze, ale ogólnie chłodne (ocena silnika ≥ 75), tekst `why.heatMoreLow`
  zamiast „wyraźnie mocniej”, żeby słowa nie przeczyły zielonemu statusowi.

### F. Cała strona (strona główna, porównanie, 3D, PL/EN) i odblokowanie raportu
- Strona główna: wyszukiwarka adresu na górze, przykładowe raporty jako prawdziwe podglądy (zdjęcie działki, etapy listy
  kontrolnej z liczbą ryzyk i uwag liczoną z `report.json`, jak w raporcie), sekcja „Co znajdziesz w raporcie” w tych samych
  4 etapach co lista kontrolna; bez wzmianek o asystencie.
- Spójność: te same tokeny, `tabular-nums` w liczbach, te same przełączniki (pigułki) w celu sprawdzenia, porównaniu i 3D,
  przełącznik PL/EN w nagłówku bez zmian układu.
- Odblokowanie (paywall): **na razie tylko projekt**, bez płatności w kodzie (decyzja o operatorze płatności i formie
  rozliczeń należy do właściciela). Zasady prezentacji, gdy będzie wdrażany:
  - podgląd (bez opłaty): „Werdykt w 30 sekund”, etap 1 listy (powódź, osuwiska, teren) i mapa; pozostałe etapy widoczne jako
    nagłówki z liczbą pozycji i stanem „do odblokowania”, nigdy rozmyte wyniki udające treść;
  - jeden spokojny blok „Pełny raport” pod werdyktem: co dokładnie dochodzi (lista etapów 2–4, PDF, udostępnianie linku),
    cena i jedna główna akcja, bez liczników czasu i sztucznej presji;
  - po zapłacie: ten sam raport rozwija się w miejscu (bez przeładowania), potwierdzenie i link do PDF; raport zapisany
    w przeglądarce i dostępny z linku;
  - uczciwość: przed opłatą widać, które źródła odpowiedziały (pasek kompletności), żeby nie płacić za raport z brakami.
