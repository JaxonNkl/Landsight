# Nadir — satelitarny raport nieruchomości (prototyp)

- `pipeline/` — przetwarzanie danych (Python: rasterio, numpy, scipy)
  - `locations.json` — lokalizacje demo
  - `extract_s2.py` — katalog scen Sentinel-2 L2A z AWS (sentinel-cogs), maska chmur SCL dla AOI 4×4 km
  - `products.py` — warstwy (RGB, NDVI, zmiany, WorldCover, JRC GSW, DEM/HAND, upał, powódź 2024) i report.json
- `site/` — aplikacja web (jedna strona HTML + `data/`)

Uruchomienie: `pip install rasterio mgrs pyproj scipy pillow requests`, potem
`python3 extract_s2.py && python3 products.py` w katalogu `pipeline/`.
