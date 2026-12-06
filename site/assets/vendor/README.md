Biblioteki dołączone do repozytorium (bez zależności od CDN), wersje z npm:

| Plik | Pakiet | Licencja |
|---|---|---|
| geotiff-2.1.3.js | geotiff@2.1.3 (`dist-browser/geotiff.js`) | MIT |
| proj4-2.15.0.js | proj4@2.15.0 (`dist/proj4.js`) | MIT |
| mgrs-2.1.0.js | mgrs@2.1.0 (`dist/mgrs.min.js`) | MIT |
| jspdf-3.0.1.js | jspdf@3.0.1 (`dist/jspdf.umd.min.js`) | MIT |
| maplibre-gl-5.24.1.js, .css | maplibre-gl@5.24.1 (`dist/maplibre-gl.js`, `dist/maplibre-gl.css`; v6 jest tylko ESM) | BSD-3-Clause (`maplibre-gl-LICENSE.txt`) |
| fonts/Inter-*.ttf | @expo-google-fonts/inter@0.2.3 (Inter, Rasmus Andersson) | SIL OFL 1.1 |
| three-0.187.0.min.js | three@0.187.0: jeden moduł ES z `three` i `OrbitControls` (paczka npm nie ma już wersji zminifikowanej): `export * from 'three'; export { OrbitControls } from 'three/addons/controls/OrbitControls.js';` zbudowane `esbuild --bundle --format=esm --minify --legal-comments=eof` (esbuild z `worker/node_modules`); ładowane przez `import()` | MIT (`three-LICENSE.txt`) |
