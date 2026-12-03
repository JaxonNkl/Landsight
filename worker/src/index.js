// Landsight Worker: strona (statyczne pliki z _site/) + mały pośrednik dla silnika w przeglądarce.
//
// Raporty liczy przeglądarka użytkownika (site/assets/engine.worker.js). Worker robi tylko to, czego
// przeglądarka nie może sama:
//   GET  /api/health             test, czy wersja z API jest dostępna
//   GET  /api/geocode?q=&lang=   adres (OpenStreetMap Nominatim) albo działka: identyfikator lub obręb + numer (ULDK GUGiK), cache 7 dni
//   GET  /api/reverse?lat=&lon=  nazwa miejsca dla raportu otwartego z linku
//   GET  /api/proxy?u=<url>      odczyt fragmentów (Range) z archiwów bez CORS: ESA WorldCover, Copernicus DEM
//   POST /api/stac               zapasowy dostęp do katalogu scen Earth Search (gdy przeglądarka nie dojdzie wprost)
//   GET  /api/ortho?bbox=&px=    ortofotomapa GUGiK z cache na brzegu (przeglądarka bez API pobiera ją wprost z GUGiK)
//   GET  /api/nmt?bbox=&px=      model terenu LiDAR (GUGiK NMT, EPSG:2180, GeoTIFF float32) z cache na brzegu
//   GET  /api/tiles/z/x/y.png    nazwy ulic (CARTO, dane OSM); wymaga sekretu CARTO_KEY, inaczej 404 i warstwa się ukrywa

const UA = "Landsight/0.5 (open-source portfolio project; github.com/JaxonNkl/Landsight)";
const PROXY_HOSTS = new Set(["esa-worldcover.s3.eu-central-1.amazonaws.com", "copernicus-dem-30m.s3.amazonaws.com"]);
const TERYT = /^\d{6}_\d\.\d{4}(\.[\w/]+)*\.[\w/]+$/;
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });

// działki z ULDK: pełny identyfikator (146516_8.1037.2/52) albo "obręb numer" (S-13 84/1, Śródmieście 40/1);
// po przecinku można dopisać miejscowość, żeby zawęzić wyniki ("Śródmieście 40/1, Lublin")
const PARCEL_NR = /^(.+?)\s+(\d+[a-zA-Z]?(?:\/\d+[a-zA-Z]?)*)$/;
async function uldkParcels(q, lang, filter) {
  const r = await fetch(`https://uldk.gugik.gov.pl/?request=GetParcelByIdOrNr&id=${encodeURIComponent(q)}&result=geom_wkt,id,region,commune,county&srid=4326`, { headers: { "user-agent": UA } });
  const lines = (await r.text()).trim().split("\n");
  if (!/^\d+/.test(lines[0]) || lines[0].trim() === "0" && lines.length < 2 || lines[0].startsWith("-1")) return [];
  const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");
  const out = [];
  for (const line of lines.slice(1, 40)) {
    const [wkt, id, region, commune, county] = line.split("|");
    if (filter && !norm([commune, county, region].join(" ")).includes(norm(filter))) continue;
    const pts = [...(wkt || "").matchAll(/(-?\d+\.\d+) (-?\d+\.\d+)/g)].map(m => [+m[1], +m[2]]);
    if (!pts.length) continue;
    const lon = pts.reduce((s2, p2) => s2 + p2[0], 0) / pts.length, lat = pts.reduce((s2, p2) => s2 + p2[1], 0) / pts.length;
    const nr = (id || "").split(".").pop(), sheet = (id || "").match(/\.AR_(\w+)\./);   // ten sam numer może być na kilku arkuszach mapy
    const place = [region && (lang === "en" ? "precinct " : "obręb ") + region, sheet && (lang === "en" ? "sheet " : "arkusz ") + sheet[1], commune, county].filter(Boolean).join(", ");
    out.push({ label: `${lang === "en" ? "Plot" : "Działka"} ${nr}, ${place}`, lat, lon, kind: "parcel", id });
    if (out.length >= 8) break;
  }
  return out;
}

async function nominatim(q, lang) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=pl&limit=6&q=${encodeURIComponent(q)}`, { headers: { "user-agent": UA, "accept-language": lang } });
  if (!r.ok) throw new Error("nominatim " + r.status);
  return (await r.json()).map(x => ({ label: x.display_name, lat: +x.lat, lon: +x.lon, kind: x.type || "" }));
}

async function geocode(q, lang) {
  if (TERYT.test(q)) return uldkParcels(q, lang);
  const [main, filter] = q.split(",").map(s => s.trim());
  const m = (main || "").match(PARCEL_NR);
  // "coś + numer" może być adresem ("Długa 5") albo działką ("S-13 84/1"): pytamy oba źródła, działki na początku
  const [parcels, places] = await Promise.all([
    m ? uldkParcels(main, lang, filter).catch(() => []) : Promise.resolve([]),
    nominatim(q, lang).catch(e => (m ? [] : Promise.reject(e))),
  ]);
  return parcels.length ? parcels : places;           // znaleziona działka: adresy z OSM byłyby przypadkowe
}

async function handleApi(req, url, ctx, env) {
  const p = url.pathname;
  if (p === "/api/health") return json({ ok: true, mode: "browser-engine" });

  if (p === "/api/geocode" && req.method === "GET") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 200), lang = url.searchParams.get("lang") === "en" ? "en" : "pl";
    if (q.length < 3) return json([]);
    const key = new Request(`https://cache.landsight/geocode?v=2&lang=${lang}&q=${encodeURIComponent(q.toLowerCase())}`);
    const hit = await caches.default.match(key);
    if (hit) return hit;
    let out;
    try { out = await geocode(q, lang); } catch { return json({ error: "geocoder_unavailable" }, 502); }
    const res = json(out, 200, { "cache-control": "public, max-age=604800" });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  if (p === "/api/reverse" && req.method === "GET") {
    const lat = Number(url.searchParams.get("lat")), lon = Number(url.searchParams.get("lon")), lang = url.searchParams.get("lang") === "en" ? "en" : "pl";
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: "bad_request" }, 400);
    const key = new Request(`https://cache.landsight/reverse?lang=${lang}&p=${lat.toFixed(4)},${lon.toFixed(4)}`);
    const hit = await caches.default.match(key);
    if (hit) return hit;
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${lat}&lon=${lon}`, { headers: { "user-agent": UA, "accept-language": lang } });
    if (!r.ok) return json({ error: "geocoder_unavailable" }, 502);
    const x = await r.json();
    const res = json({ label: x.display_name || "" }, 200, { "cache-control": "public, max-age=2592000" });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  if (p === "/api/proxy" && (req.method === "GET" || req.method === "HEAD")) {
    let target;
    try { target = new URL(url.searchParams.get("u") || ""); } catch { return json({ error: "bad_request" }, 400); }
    if (target.protocol !== "https:" || !PROXY_HOSTS.has(target.hostname) || !target.pathname.endsWith(".tif")) return json({ error: "forbidden" }, 403);
    const headers = {}; const range = req.headers.get("range"); if (range) headers.range = range;
    const r = await fetch(target.toString(), { method: req.method, headers, cf: { cacheEverything: true, cacheTtl: 2592000 } });
    const out = new Headers();
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) { const v = r.headers.get(h); if (v) out.set(h, v); }
    out.set("cache-control", "public, max-age=2592000");
    return new Response(r.body, { status: r.status, headers: out });
  }

  // kafelki z nazwami ulic (CARTO): klucz w sekrecie CARTO_KEY, cache na brzegu Cloudflare 30 dni
  let tm = p.match(/^\/api\/tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/);
  if (tm && req.method === "GET") {
    if (!env.CARTO_KEY) return json({ error: "tiles_disabled" }, 404);
    const [z, x, y] = tm.slice(1).map(Number);
    if (z < 10 || z > 17 || x >= 2 ** z || y >= 2 ** z) return json({ error: "bad_request" }, 400);
    const r = await fetch(`https://basemaps.cartocdn.com/rastertiles/dark_only_labels/${z}/${x}/${y}@2x.png?key=${encodeURIComponent(env.CARTO_KEY)}`,
      { headers: { referer: url.origin + "/", "user-agent": UA }, cf: { cacheEverything: true, cacheTtl: 2592000 } });
    if (!r.ok) return json({ error: "tiles_unavailable" }, 502);
    return new Response(r.body, { headers: { "content-type": "image/png", "cache-control": "public, max-age=2592000" } });
  }

  // ortofotomapa GUGiK: ten sam obraz dla tego samego raportu, więc cache na brzegu Cloudflare skraca ~8 s do ~0,2 s
  if (p === "/api/ortho" && req.method === "GET") {
    const bbox = (url.searchParams.get("bbox") || "").split(",").map(Number), px = Number(url.searchParams.get("px"));
    if (bbox.length !== 4 || bbox.some(v => !Number.isFinite(v)) || ![1024, 2048, 4096].includes(px) || bbox[2] - bbox[0] > 20000 || bbox[3] - bbox[1] > 20000) return json({ error: "bad_request" }, 400);
    const u = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=&CRS=EPSG:3857" +
      `&BBOX=${bbox.map(v => v.toFixed(1)).join(",")}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg`;
    const key = new Request(`${url.origin}/api/ortho?bbox=${bbox.map(v => v.toFixed(1)).join(",")}&px=${px}`);
    const hit = await caches.default.match(key);
    if (hit) return hit;
    const r = await fetch(u, { headers: { "user-agent": UA } });
    if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) return json({ error: "ortho_unavailable" }, 502);
    const res = new Response(r.body, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=2592000" } });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  // numeryczny model terenu z LiDAR (GUGiK NMT, WCS bez CORS): fragment w EPSG:2180 jako GeoTIFF float32, cache 30 dni
  if (p === "/api/nmt" && req.method === "GET") {
    const bb = (url.searchParams.get("bbox") || "").split(",").map(Number), px = Number(url.searchParams.get("px"));
    if (bb.length !== 4 || bb.some(v => !Number.isFinite(v)) || !(px >= 100 && px <= 1300) || bb[2] - bb[0] > 10000 || bb[3] - bb[1] > 10000 || bb[2] <= bb[0] || bb[3] <= bb[1]) return json({ error: "bad_request" }, 400);
    const r4 = bb.map(v => Math.round(v));
    const key = new Request(`${url.origin}/api/nmt?bbox=${r4.join(",")}&px=${px}`);
    const hit = await caches.default.match(key);
    if (hit) return hit;
    const u = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModelFormatTIFF?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage" +
      `&COVERAGEID=DTM_PL-KRON86-NH_TIFF&FORMAT=image/tiff&SUBSET=x(${r4[0]},${r4[2]})&SUBSET=y(${r4[1]},${r4[3]})&SCALESIZE=x(${px}),y(${px})`;
    const r = await fetch(u, { headers: { "user-agent": UA } });
    if (!r.ok || !(r.headers.get("content-type") || "").includes("tiff")) return json({ error: "nmt_unavailable" }, 502);
    const res = new Response(r.body, { headers: { "content-type": "image/tiff", "cache-control": "public, max-age=2592000" } });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  if (p === "/api/stac" && req.method === "POST") {
    const body = await req.text();
    if (body.length > 20000) return json({ error: "bad_request" }, 400);
    const r = await fetch("https://earth-search.aws.element84.com/v1/search", { method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body });
    return new Response(r.body, { status: r.status, headers: { "content-type": "application/geo+json", "cache-control": "no-store" } });
  }

  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(req, url, ctx, env); }
      catch (e) { console.error(e); return json({ error: "internal" }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
};
