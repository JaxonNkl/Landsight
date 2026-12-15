// Test źródeł danych: z wnętrza strony produkcyjnej (ten sam CORS co u użytkownika) odpytuje endpointy Workera
// i zewnętrzne usługi, z których korzysta raport. Każde źródło dostaje jedno małe zapytanie (z jedną ponowną próbą).
// Użycie: node scripts/health.js [url-bazowy] [plik-raportu.md]   → kod wyjścia 1, gdy coś nie działa.
const { chromium } = require("playwright");
const fs = require("fs");
const base = (process.argv[2] || "https://landsight.pl/").replace(/\/?$/, "/");
const out = process.argv[3] || "";

// punkt testowy: Kraków, Rynek Główny (50,0614 N, 19,9366 E)
const P = { lat: 50.0614, lon: 19.9366, x92: 567017, y92: 244213, e34: 423887, n34: 5545999, mx: 2219332, my: 6456916 };
const bb92 = (h, dx = 0) => [P.x92 - h + dx, P.y92 - h, P.x92 + h + dx, P.y92 + h].join(",");
const year = new Date().getUTCFullYear();

// [nazwa, co sprawdza w raporcie, url, opcje]; opcje: method, body, headers, type (prefiks content-type), min (bajty), json (funkcja jako tekst), range,
// timeout (ms, domyślnie 45 s), maxMs (cel czasu całej odpowiedzi), optional (⚠️ zamiast błędu: zapasowe źródło, gdy główne ma własny test)
const CHECKS = [
  ["Worker: health", "API strony", "api/health", { json: "j => j.ok === true" }],
  ["Worker: geokodowanie", "wyszukiwarka adresów", "api/geocode?lang=pl&q=" + encodeURIComponent("Rynek Główny, Kraków"), { json: "j => Array.isArray(j) && j.length > 0" }],
  ["Worker: adres z punktu", "nazwa raportu", `api/reverse?lang=pl&lat=${P.lat}&lon=${P.lon}`, { json: "j => !!j.label" }],
  ["Worker: ortofotomapa", "zdjęcie lotnicze", `api/ortho?bbox=${[P.mx - 500, P.my - 500, P.mx + 500, P.my + 500].join(",")}&px=1024`, { type: "image/", min: 20000 }],
  ["Worker: NMT LiDAR", "teren, widok", `api/nmt?bbox=${bb92(300)}&px=200`, { type: "image/tiff", min: 20000, timeout: 70000 }],
  ["Worker: NMPT LiDAR (budynki, drzewa)", "nasłonecznienie", `api/nmpt?x=${P.x92}&y=${P.y92}`, { type: "text/plain", min: 300000, timeout: 160000 }],   // GUGiK liczy nowy wycinek do ~90 s (Worker czeka do 140 s)
  // krok 0 strategii: ponowne otwarcie adresu bierze NMT i NMPT z cache (brzeg, R2 albo KV) w mniej niż 3 s
  ["Cache: NMT ponownie", "ponowne otwarcie raportu", `api/nmt?bbox=${bb92(300)}&px=200`, { type: "image/tiff", min: 20000, maxMs: 3000 }],
  ["Cache: NMPT ponownie", "ponowne otwarcie raportu", `api/nmpt?x=${P.x92}&y=${P.y92}`, { type: "text/plain", min: 300000, maxMs: 3000 }],
  ["Worker: plan miejscowy", "panel planu (KIMPZP)", `api/mpzp?lat=${P.lat}&lon=${P.lon}`, { json: "j => j.status !== 'unavailable'" }],
  // KIUT w Poznaniu: dane w bazie centralnej GUGiK (integracja01), bez serwera powiatu. Serwery części powiatów (np. Krakowa)
  // odrzucają ruch spoza Polski, a test działa z USA (GitHub, serwerownia Cloudflare w USA), więc dałyby fałszywy alarm.
  ["Worker: uzbrojenie KIUT", "media przy działce", "api/kiut?layer=przewod_wodociagowy&bbox=359131,506471,359331,506671&px=800", { type: "image/", min: 1000 }],
  ["Overpass API (OpenStreetMap)", "linie, przyroda, usługi (prosto z przeglądarki)", "https://overpass-api.de/api/interpreter", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent('[out:json][timeout:10];way["power"="line"](around:300,50.0614,19.9366);out ids 1;'), json: "j => Array.isArray(j.elements)", optional: true }],   // publiczny serwer bywa przeciążony; raport czyta najpierw indeks OSM (osobny test)
  ["Worker: OpenStreetMap (Overpass, zapasowo)", "linie, przyroda, usługi", `api/osm?lat=${P.lat}&lon=${P.lon}`, { json: "j => Array.isArray(j.elements) && j.elements.length > 0", optional: true }],
  ["Worker: drogi przy działce (Overpass)", "dojazd do działki", `api/osm?kind=road&lat=${P.lat}&lon=${P.lon}&r=200`, { json: "j => Array.isArray(j.elements) && j.elements.length > 0", timeout: 60000 }],
  // plan ogólny gminy: Potęgowo ma uchwalony plan (strefa SJ, obszar uzupełnienia zabudowy), Czosnów projekt; tylko GML (JSON nieobsługiwany)
  ["Plany ogólne gmin GUGiK", "plan ogólny i warunki zabudowy", "https://mapy.geoportal.gov.pl/wss/ext/PlanyOgolneGmin?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=strefaPlanistyczna&QUERY_LAYERS=strefaPlanistyczna&STYLES=&CRS=EPSG:2180&BBOX=734949,405588,734969,405608&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=application/vnd.ogc.gml&FEATURE_COUNT=1", { text: "t => t.includes('strefaPlanistyczna_feature')", timeout: 30000 }],
  ["Projekty planów ogólnych GUGiK", "plan ogólny (projekt)", "https://mapy.geoportal.gov.pl/wss/ext/ProjektowanePlanyOgolneGmin?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=strefaPlanistyczna&QUERY_LAYERS=strefaPlanistyczna&STYLES=&CRS=EPSG:2180&BBOX=498520,614822,498540,614842&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=application/vnd.ogc.gml&FEATURE_COUNT=1", { text: "t => t.includes('strefaPlanistyczna_feature')", timeout: 30000, optional: true }],
  // Rejestr Urbanistyczny (od 1.07.2026): WFS 2.0 z aktami planowania (plany ogólne uchwalone i w opracowaniu, pole status), tylko GML, CORS *;
  // BBOX z urn EPSG::2180 w kolejności północ, wschód. W raporcie jeszcze nieużywany (źródło do porównania z usługą GUGiK), więc ostrzeżenie zamiast błędu.
  ["Rejestr Urbanistyczny WFS (plany ogólne)", "plan ogólny (źródło do oceny)", "https://rejestr-urbanistyczny.gov.pl/uslugi-sieciowe/app-pog/wfs?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=app-pog:ObszarUzupelnieniaZabudowy&COUNT=1&BBOX=734958,405597,734960,405599,urn:ogc:def:crs:EPSG::2180", { text: "t => /numberMatched=\"[1-9]/.test(t) && t.includes('ObszarUzupelnieniaZabudowy')", timeout: 60000, optional: true }],
  ["Worker: GLO-30 (proxy)", "widok na góry", "api/proxy?u=" + encodeURIComponent("https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N50_00_E019_00_DEM/Copernicus_DSM_COG_10_N50_00_E019_00_DEM.tif"), { range: "bytes=0-16383", min: 16000 }],
  ["Worker: WorldCover (proxy)", "pokrycie terenu", "api/proxy?u=" + encodeURIComponent("https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N48E018_Map.tif"), { range: "bytes=0-16383", min: 16000 }],
  ["Worker: kafelki z nazwami ulic", "podkład z nazwami", "api/tiles/15/18198/11155.png", { type: "image/png", min: 100, optional: true }],
  ["Indeks OpenStreetMap", "linie, przyroda, usługi, dojazd (Geofabrik, co tydzień)", "osm/meta.json", { json: "j => j.v >= 3 && !!j.t && (Date.now() - Date.parse(j.t)) < 21 * 864e5" }],
  ["Indeks budów GUNB", "budowy w okolicy", "permits/meta.json", { json: "j => !!j.d && (Date.now() - Date.parse(j.d)) < 4 * 864e5" }],
  ["Szczyty (GeoNames)", "widok na góry", "data/peaks.json", { json: "j => j.p && j.p.length > 1000" }],
  ["STAC Sentinel-2 (Element 84)", "silnik raportu", "https://earth-search.aws.element84.com/v1/search",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ collections: ["sentinel-2-l2a"], intersects: { type: "Point", coordinates: [P.lon, P.lat] }, limit: 1 }), json: "j => j.features && j.features.length === 1" }],
  ["Sentinel-2 COG (AWS)", "silnik raportu", "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/34/U/DA/2024/7/S2B_34UDA_20240715_0_L2A/SCL.tif", { range: "bytes=0-16383", min: 16000 }],
  ["Global Surface Water", "woda w okolicy", "https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_10E_60Nv1_4_2021.tif", { range: "bytes=0-16383", min: 16000 }],
  ["KIEG GUGiK (ewidencja gruntów)", "grunt w ewidencji (użytek, klasa)", `https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaEwidencjiGruntow?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=uzytki&QUERY_LAYERS=uzytki&STYLES=&CRS=EPSG:2180&BBOX=${P.y92 - 1},${P.x92 - 1},${P.y92 + 1},${P.x92 + 1}&WIDTH=5&HEIGHT=5&I=2&J=2&INFO_FORMAT=text/html&FEATURE_COUNT=1&FORMAT=image/png`, { text: "t => t.includes('Oznaczenie konturu')", timeout: 30000 }],
  ["Rejestr Urbanistyczny WFS (plany miejscowe)", "plan miejscowy, gdy gmina nie odpowiada w KIMPZP", "https://rejestr-urbanistyczny.gov.pl/uslugi-sieciowe/app-mpzp/wfs?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=app-mpzp:AktPlanowaniaPrzestrzennego&COUNT=1&BBOX=361952,362727,361956,362731,urn:ogc:def:crs:EPSG::2180", { text: "t => t.includes('AktPlanowaniaPrzestrzennego')", timeout: 60000, optional: true }],
  ["ULDK GUGiK", "działka, obręby", `https://uldk.gugik.gov.pl/?request=GetParcelByXY&xy=${P.x92},${P.y92}&result=id`, { text: "t => t.startsWith('0')" }],
  ["ISOK Wody Polskie", "mapy powodziowe", `https://wody.isok.gov.pl/wss/INSPIRE/INSPIRE_NZ_HY_WORP_WMS?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=NZ.HazardArea&STYLES=&CRS=EPSG:25834&BBOX=${[P.e34 - 500, P.n34 - 500, P.e34 + 500, P.n34 + 500].join(",")}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=TRUE`, { type: "image/png", min: 100 }],
  ["Ortofotomapa GUGiK (bezpośrednio)", "zdjęcie lotnicze bez API", `https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=&CRS=EPSG:3857&BBOX=${[P.mx - 200, P.my - 200, P.mx + 200, P.my + 200].join(",")}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg`, { type: "image/", min: 5000 }],
  ["KIMPZP rysunek planu", "warstwa planu", `https://mapy.geoportal.gov.pl/wss/ext/KrajowaIntegracjaMiejscowychPlanowZagospodarowaniaPrzestrzennego?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=raster,wektor-str&STYLES=&CRS=EPSG:3857&BBOX=${[P.mx - 1000, P.my - 1000, P.mx + 1000, P.my + 1000].join(",")}&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=TRUE`, { type: "image/png", min: 100 }],
  ["SOPO PIG-PIB (osuwiska)", "osuwiska", "https://inspire.pgi.gov.pl/ows/datasets/org.2.2cdb57ed-6490-4a04-af42-a030bb52cc2c_ogcapi/collections/ObservedEvent/items?f=json&limit=1&bbox=19.0,49.6,19.2,49.8", { json: "j => Array.isArray(j.features)" }],
  ["Planetary Computer STAC", "temperatura (Landsat)", "https://planetarycomputer.microsoft.com/api/stac/v1/search",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ collections: ["landsat-c2-l2"], intersects: { type: "Point", coordinates: [P.lon, P.lat] }, datetime: `${year - 1}-06-01/${year - 1}-08-31`, limit: 1 }), json: "j => j.features && j.features.length === 1" }],
  ["Planetary Computer token SAS", "temperatura (Landsat)", "https://planetarycomputer.microsoft.com/api/sas/v1/token/landsateuwest/landsat-c2", { json: "j => !!j.token" }],
  ["Planetary Computer token SAS (zapasowy adres)", "temperatura (Landsat)", "https://planetarycomputer.microsoft.com/api/sas/v1/token/landsat-c2-l2", { json: "j => !!j.token", optional: true }],
  ["Open-Meteo jakość powietrza", "powietrze (CAMS)", `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${P.lat}&longitude=${P.lon}&hourly=pm2_5&start_date=${year - 1}-07-01&end_date=${year - 1}-07-01&domains=cams_europe`, { json: "j => j.hourly && j.hourly.pm2_5.filter(v => v != null).length >= 20" }],
  ["Open-Meteo archiwum", "klimat", `https://archive-api.open-meteo.com/v1/archive?latitude=${P.lat}&longitude=${P.lon}&start_date=${year - 1}-07-01&end_date=${year - 1}-07-02&daily=temperature_2m_max&models=era5_land`, { json: "j => j.daily && j.daily.temperature_2m_max.length === 2" }],
];

(async () => {
  const b = await chromium.launch(); const p = await b.newPage(); const jsErr = [];
  p.on("pageerror", e => jsErr.push(e.message));
  await p.goto(base + "?lang=pl#krakow", { waitUntil: "load", timeout: 60000 });
  await p.waitForTimeout(4000);
  const run = async c => p.evaluate(async ([name, , url, o]) => {
    const t0 = performance.now();
    try {
      const headers = { ...(o.headers || {}) }; if (o.range) headers.range = o.range;
      const r = await fetch(url, { method: o.method || "GET", headers, body: o.body, signal: AbortSignal.timeout(o.timeout || 45000) });
      const ms = Math.round(performance.now() - t0), ct = r.headers.get("content-type") || "";
      if (!r.ok) return { ok: false, ms, why: `HTTP ${r.status} ${(await r.text()).replace(/\s+/g, " ").slice(0, 120)}` };
      if (o.type && !ct.startsWith(o.type)) return { ok: false, ms, why: `typ ${ct}: ${(await r.text()).replace(/\s+/g, " ").slice(0, 120)}` };
      if (o.json) { const j = await r.json(); return (0, eval)(o.json)(j) ? { ok: true, ms } : { ok: false, ms, why: "nieoczekiwana treść: " + JSON.stringify(j).slice(0, 140) }; }
      if (o.text) { const t = await r.text(); return (0, eval)(o.text)(t) ? { ok: true, ms } : { ok: false, ms, why: "nieoczekiwana treść: " + t.slice(0, 140) }; }
      const n = (await r.arrayBuffer()).byteLength, all = Math.round(performance.now() - t0);
      if (n < (o.min || 1)) return { ok: false, ms, why: `za mało danych: ${n} B` };
      return o.maxMs && all > o.maxMs ? { ok: false, ms: all, why: `wolno: ${all} ms (cel < ${o.maxMs} ms)` } : { ok: true, ms: all };
    } catch (e) { return { ok: false, ms: Math.round(performance.now() - t0), why: String(e).slice(0, 140) }; }
  }, c);
  const res = [];
  for (const c of CHECKS) {
    let r = await run(c);
    if (!r.ok && !c[3].maxMs) { await p.waitForTimeout(5000);   // cel czasu sprawdzamy bez ponawiania
      const r2 = await run(c); r = r2.ok ? { ...r2, retried: true } : r2; }
    res.push({ name: c[0], use: c[1], optional: !!c[3].optional, ...r });
    console.log(`${r.ok ? "OK  " : c[3].optional ? "UWAGA" : "BŁĄD"} ${c[0]} (${r.ms} ms)${r.retried ? " [po ponowieniu]" : ""}${r.ok ? "" : " — " + r.why}`);
  }
  await b.close();
  const bad = res.filter(r => !r.ok && !r.optional);
  const md = [`Test źródeł danych ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, ${base}`, "",
    `Działa: ${res.filter(r => r.ok).length}/${res.length}` + (jsErr.length ? `. Błędy JS na stronie: ${jsErr.length}` : ""), "",
    "| Źródło | Do czego | Wynik | Czas |", "|---|---|---|---|",
    ...res.map(r => `| ${r.name} | ${r.use} | ${r.ok ? "✅" : r.optional ? "⚠️ " + r.why : "❌ " + r.why.replace(/\|/g, "/")} | ${r.ms} ms |`),
    ...(jsErr.length ? ["", "Błędy JS:", ...jsErr.map(e => "- " + e.slice(0, 200))] : [])].join("\n");
  if (out) fs.writeFileSync(out, md + "\n");
  console.log(bad.length || jsErr.length ? `\nNIE DZIAŁA: ${bad.map(r => r.name).join(", ")}${jsErr.length ? " + błędy JS" : ""}` : "\nWszystkie źródła działają.");
  process.exit(bad.length || jsErr.length ? 1 : 0);
})();
