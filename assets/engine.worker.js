/* Landsight: silnik raportu w przeglądarce (Web Worker).
 *
 * Wejście:  postMessage({ lat, lon, label, api })   api = bezwzględny adres "…/api/" (pośrednik Cloudflare)
 * Wyjście:  { type: "progress", stage, pct, mb } | { type: "done", bundle } | { type: "error", code }
 *
 * Ten sam algorytm co backend/landsight_engine.py (wersja referencyjna w Pythonie), z oszczędnym planem
 * pobierania: maska chmur SCL (20 m), NDVI z przeglądu 20 m, do 2 bezchmurnych scen na lato, zdjęcie 10 m
 * tylko dla ostatniego roku. Dane czytane fragmentami (HTTP Range) prosto z AWS Open Data.
 */
/* global GeoTIFF, proj4, mgrs */
importScripts("vendor/geotiff-2.1.3.js", "vendor/proj4-2.15.0.js", "vendor/mgrs-2.1.0.js");

const ENGINE_VERSION = "0.6.0-web";
const S2 = "https://sentinel-cogs.s3.us-west-2.amazonaws.com";
const STAC = "https://earth-search.aws.element84.com/v1/search";
const HALF = 2000, RES = 10, N = 400, NN = N * N;
const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const CLEAR = new Set([4, 5, 6]), SNOW = 11;
const MAX_CHECKS_PER_YEAR = 7;
// 2 sceny na lato tam, gdzie liczymy zmiany (początek i koniec okresu), 1 na lata środkowe: oszczędza ~10 MB
const perSummer = y => (y <= YEARS[1] || y >= YEARS[YEARS.length - 2] ? 2 : 1);
const POLAND = [49.0, 14.1, 54.9, 24.2];
const WC_CLASSES = { 10: "Las", 20: "Zarośla", 30: "Łąki i trawy", 40: "Uprawy", 50: "Zabudowa", 60: "Grunt odsłonięty", 70: "Śnieg i lód", 80: "Woda", 90: "Mokradła", 95: "Namorzyny", 100: "Mchy i porosty" };
const EVENTS = [{ id: "2024-09", name: "Powódź, wrzesień 2024", post: ["20240916", "20240926"], pre: ["20240801", "20240914"], bbox: [49.6, 15.0, 51.9, 19.2] }];

class EngineError extends Error { constructor(code) { super(code); this.code = code; } }

// ---------------------------------------------------------------- licznik pobranych danych
let BYTES = 0;
const _fetch = self.fetch.bind(self);
// ponawianie: silnik czyta ~40 MB setkami zapytań o zakresy bajtów (geotiff.js też woła ten fetch), a na telefonie pojedyncze
// połączenie bywa zrywane (słaby zasięg, przełączenie aplikacji usypia kartę); bez ponowień jedno zerwane zapytanie kończyło cały raport
const sleep = ms => new Promise(f => setTimeout(f, ms));
// zapasowa droga do zdjęć Sentinel-2: gdy przeglądarka nie może połączyć się z AWS (sieć, rozszerzenie blokujące, operator),
// po dwóch nieudanych próbach wszystkie dalsze odczyty COG idą przez pośrednika /api/proxy na landsight.pl
let API = "", VIA = false, FAILS = 0;
self.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input && input.url || "";
  const s2 = !!API && url.startsWith(S2) && /\.tif(\?|$)/.test(url);   // pośrednik przyjmuje tylko pliki .tif
  for (let i = 0; ; i++) {
    try {
      const r = await _fetch(s2 && VIA ? API + "proxy?u=" + encodeURIComponent(url) : input, init);
      if ((r.status >= 500 || r.status === 429) && i < 3) { await sleep([600, 1800, 4000][i]); continue; }
      BYTES += Number(r.headers.get("content-length") || 0);
      return r;
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      FAILS++;
      if (s2 && !VIA && i >= 1) { VIA = true; continue; }
      if (i >= 3) throw e;
      await sleep([600, 1800, 4000][i]);
    }
  }
};
let lastPct = 0;
let STAGE = "";
const say = (stage, pct) => { lastPct = pct; STAGE = stage; postMessage({ type: "progress", stage, pct, mb: Math.round(BYTES / 1e5) / 10 }); };

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---------------------------------------------------------------- geometria
const WGS = "EPSG:4326";
const PL1992 = "EPSG:2180";
proj4.defs(PL1992, "+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
function utmDef(epsg) {
  const z = epsg % 100, south = epsg >= 32700;
  const name = "EPSG:" + epsg;
  if (!proj4.defs(name)) proj4.defs(name, `+proj=utm +zone=${z}${south ? " +south" : ""} +datum=WGS84 +units=m +no_defs`);
  return name;
}
function makeAoi(lat, lon) {
  const zone = Math.floor((lon + 180) / 6) + 1, epsg = 32600 + zone, crs = utmDef(epsg);
  let [x, y] = proj4(WGS, crs, [lon, lat]);
  x = Math.round(x / RES) * RES; y = Math.round(y / RES) * RES;
  return { epsg, crs, x0: x - HALF, y0: y - HALF, x1: x + HALF, y1: y + HALF, lat, lon };
}
function aoiLonLat(a, pad = 0) {
  const pts = [];
  for (let i = 0; i <= 4; i++) for (const [px, py] of [[a.x0 + (a.x1 - a.x0) * i / 4, a.y0], [a.x0 + (a.x1 - a.x0) * i / 4, a.y1], [a.x0, a.y0 + (a.y1 - a.y0) * i / 4], [a.x1, a.y0 + (a.y1 - a.y0) * i / 4]]) pts.push(proj4(a.crs, WGS, [px, py]));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
}
// współrzędne środków pikseli siatki raportu w danym układzie (z pamięcią podręczną)
const coordCache = new Map();
function gridCoords(a, crs) {
  if (coordCache.has(crs)) return coordCache.get(crs);
  const X = new Float64Array(NN), Y = new Float64Array(NN);
  const conv = crs === a.crs ? null : proj4(a.crs, crs);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i, px = a.x0 + (i + 0.5) * RES, py = a.y1 - (j + 0.5) * RES;
    if (conv) { const p = conv.forward([px, py]); X[k] = p[0]; Y[k] = p[1]; } else { X[k] = px; Y[k] = py; }
  }
  const out = { X, Y }; coordCache.set(crs, out); return out;
}

// ---------------------------------------------------------------- odczyt COG
const tiffs = new Map();
function openTiff(url) {
  if (!tiffs.has(url)) tiffs.set(url, GeoTIFF.fromUrl(url, { allowFullFile: false, cacheSize: 200 }).catch(e => { tiffs.delete(url); throw e; }));
  return tiffs.get(url);
}
async function imageGeo(tiff, level) {
  const base = await tiff.getImage(0), img = await tiff.getImage(Math.min(level, (await tiff.getImageCount()) - 1));
  const [ox, oy] = base.getOrigin(), [rx, ry] = base.getResolution();
  const f = base.getWidth() / img.getWidth();
  const gk = base.getGeoKeys() || {};
  const epsg = gk.ProjectedCSTypeGeoKey || gk.GeographicTypeGeoKey || 4326;
  const crs = epsg === 4326 ? WGS : epsg === 2180 ? PL1992 : utmDef(epsg);
  return { img, ox, oy, rx: rx * f, ry: Math.abs(ry) * f, crs, nodata: base.getGDALNoData() };
}
/** Czyta pasmo(a) i przelicza na siatkę 400×400 (10 m) raportu. Zwraca tablicę Float32Array (po jednej na pasmo). */
async function readToGrid(url, a, { level = 0, samples = [0], method = "bilinear", fill = 0 } = {}) {
  const tiff = typeof url === "string" ? await openTiff(url) : url;     // url albo gotowy obiekt GeoTIFF (np. z fromArrayBuffer)
  const g = await imageGeo(tiff, level);
  const { X, Y } = gridCoords(a, g.crs);
  let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
  for (let k = 0; k < NN; k += 7) { if (X[k] < mnx) mnx = X[k]; if (X[k] > mxx) mxx = X[k]; if (Y[k] < mny) mny = Y[k]; if (Y[k] > mxy) mxy = Y[k]; }
  for (const k of [NN - 1, N - 1, NN - N]) { mnx = Math.min(mnx, X[k]); mxx = Math.max(mxx, X[k]); mny = Math.min(mny, Y[k]); mxy = Math.max(mxy, Y[k]); }
  const W = g.img.getWidth(), H = g.img.getHeight();
  const c0 = Math.max(0, Math.floor((mnx - g.ox) / g.rx) - 2), c1 = Math.min(W, Math.ceil((mxx - g.ox) / g.rx) + 2);
  const r0 = Math.max(0, Math.floor((g.oy - mxy) / g.ry) - 2), r1 = Math.min(H, Math.ceil((g.oy - mny) / g.ry) + 2);
  const outs = samples.map(() => new Float32Array(NN).fill(fill));
  if (c1 <= c0 || r1 <= r0) return outs;
  const ras = await g.img.readRasters({ window: [c0, r0, c1, r1], samples, interleave: false });
  const w = c1 - c0, h = r1 - r0, nod = g.nodata;
  for (let s = 0; s < samples.length; s++) {
    const src = ras[s], dst = outs[s];
    for (let k = 0; k < NN; k++) {
      const fx = (X[k] - g.ox) / g.rx - c0 - 0.5, fy = (g.oy - Y[k]) / g.ry - r0 - 0.5;
      if (method === "nearest") {
        const ix = Math.round(fx), iy = Math.round(fy);
        if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
        const v = src[iy * w + ix]; if (nod !== null && v === nod) continue; dst[k] = v;
      } else {
        const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
        if (ix < 0 || iy < 0 || ix + 1 >= w || iy + 1 >= h) continue;
        const i0 = iy * w + ix, v00 = src[i0], v10 = src[i0 + 1], v01 = src[i0 + w], v11 = src[i0 + w + 1];
        if (nod !== null && (v00 === nod || v10 === nod || v01 === nod || v11 === nod)) continue;
        dst[k] = (v00 * (1 - dx) + v10 * dx) * (1 - dy) + (v01 * (1 - dx) + v11 * dx) * dy;
      }
    }
  }
  return outs;
}
const band = (prefix, b) => `${S2}/${prefix}/${b}.tif`;

// ---------------------------------------------------------------- katalog scen
function prefixOf(id) {
  const [, tile, date] = id.split("_");
  return `sentinel-s2-l2a-cogs/${parseInt(tile.slice(0, 2), 10)}/${tile[2]}/${tile.slice(3, 5)}/${date.slice(0, 4)}/${parseInt(date.slice(4, 6), 10)}/${id}`;
}
// Zasięg kafla Sentinel-2 w jego strefie UTM: kwadrat MGRS 100 km wydłużony do 109,8 km na wschód i na południe
// (zakładka jest tylko z tych dwóch stron), z marginesem 40 m na przesunięcia siatki kafli. Obszar przy zachodniej
// albo północnej krawędzi kwadratu wystaje więc poza „swój” kafel i trzeba go brać z sąsiedniego.
const MGRS_COLS = ["STUVWXYZ", "ABCDEFGH", "JKLMNPQR"], MGRS_ROWS = "ABCDEFGHJKLMNPQRSTUV";
function tileCovers(tile, a) {
  const zone = parseInt(tile.slice(0, 2), 10), col = MGRS_COLS[zone % 3].indexOf(tile[3]);
  const row = (MGRS_ROWS.indexOf(tile[4]) - (zone % 2 ? 0 : 5) + 20) % 20;
  if (col < 0 || row < 0) return false;
  const crs = utmDef(32600 + zone);
  const pts = [[a.x0, a.y0], [a.x1, a.y0], [a.x0, a.y1], [a.x1, a.y1]].map(p => proj4(a.crs, crs, p));
  const ym = pts.reduce((s, p) => s + p[1], 0) / 4;
  const n0 = row * 1e5 + Math.round((ym - row * 1e5 - 5e4) / 2e6) * 2e6;      // litera wiersza powtarza się co 2000 km
  const e0 = (col + 1) * 1e5;
  return pts.every(([x, y]) => x >= e0 && x <= e0 + 109760 && y <= n0 + 1e5 && y >= n0 + 1e5 - 109760);
}
async function stacSearch(a, api) {
  const body = {
    collections: ["sentinel-2-l2a"], bbox: aoiLonLat(a), limit: 250,
    datetime: `${YEARS[0]}-04-01T00:00:00Z/${YEARS[YEARS.length - 1]}-09-30T23:59:59Z`,
    query: { "eo:cloud_cover": { lt: 60 } },
    fields: { include: ["id", "properties.eo:cloud_cover", "properties.s2:nodata_pixel_percentage"], exclude: ["assets", "links", "geometry", "bbox"] },
  };
  // osobne zapytanie dla każdego roku, wszystkie naraz (zamiast kolejnych stron jednego dużego zapytania)
  const one = async (url, b0) => {
    const items = []; let b = b0;
    for (let page = 0; page < 4 && b; page++) {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
      if (!r.ok) throw new Error("stac " + r.status);
      const j = await r.json();
      items.push(...(j.features || []));
      const next = (j.links || []).find(l => l.rel === "next");
      b = next && next.body ? { ...b0, ...next.body } : null;
    }
    return items;
  };
  for (const url of [STAC, api + "stac"]) {
    try {
      const items = (await Promise.all(YEARS.map(y => one(url, { ...body, datetime: `${y}-04-01T00:00:00Z/${y}-09-30T23:59:59Z` })))).flat();
      return items.map(f => ({ id: f.id, cloud: f.properties["eo:cloud_cover"], nodata: f.properties["s2:nodata_pixel_percentage"] ?? 0 }));
    } catch (e) { /* spróbuj następnego źródła */ }
  }
  return null;
}
async function s3Catalog(a) {
  // zapasowo: listing bucketu + metadane każdej sceny (wolniejsze, ale bez zależności od API STAC)
  const [lo0, la0, lo1, la1] = aoiLonLat(a);
  const tiles = [...new Set([[a.lat, a.lon], [la0, lo0], [la0, lo1], [la1, lo0], [la1, lo1]].map(([la, lo]) => mgrs.forward([lo, la], 0)))];
  const jobs = []; for (const t of tiles) for (const y of YEARS) for (let m = 4; m <= 9; m++) jobs.push([t, y, m]);
  const lists = await pool(jobs, 8, async ([t, y, m]) => {
    const prefix = `sentinel-s2-l2a-cogs/${parseInt(t.slice(0, 2), 10)}/${t[2]}/${t.slice(3, 5)}/${y}/${m}/`;
    const r = await fetch(`${S2}/?list-type=2&delimiter=/&prefix=${encodeURIComponent(prefix)}`);
    return [...(await r.text()).matchAll(/<Prefix>[^<]*\/([^/<]+)\/<\/Prefix>/g)].map(x => x[1]);
  });
  const ids = [...new Set(lists.flat())];
  const infos = await pool(ids, 10, async id => {
    try { const p = (await (await fetch(`${S2}/${prefixOf(id)}/${id}.json`)).json()).properties; return { id, cloud: p["eo:cloud_cover"], nodata: p["s2:nodata_pixel_percentage"] ?? 0 }; }
    catch (e) { return null; }
  });
  return infos.filter(x => x && x.cloud < 60);
}

// ---------------------------------------------------------------- operacje rastrowe
function boxBlur(src, r) {           // filtr uśredniający (okno 2r+1) przez obraz całkowy
  const I = new Float64Array((N + 1) * (N + 1)), out = new Float32Array(NN);
  for (let y = 0; y < N; y++) { let row = 0; for (let x = 0; x < N; x++) { row += src[y * N + x]; I[(y + 1) * (N + 1) + x + 1] = I[y * (N + 1) + x + 1] + row; } }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const xa = Math.max(0, x - r), xb = Math.min(N - 1, x + r), ya = Math.max(0, y - r), yb = Math.min(N - 1, y + r);
    const s = I[(yb + 1) * (N + 1) + xb + 1] - I[ya * (N + 1) + xb + 1] - I[(yb + 1) * (N + 1) + xa] + I[ya * (N + 1) + xa];
    out[y * N + x] = s / ((xb - xa + 1) * (yb - ya + 1));
  }
  return out;
}
const gauss = (src, sigma) => { let o = src; const r = Math.max(1, Math.round(sigma)); for (let i = 0; i < 3; i++) o = boxBlur(o, r); return o; };
function erode(m) { const o = new Uint8Array(NN); for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) { const k = y * N + x; o[k] = m[k] && m[k - 1] && m[k + 1] && m[k - N] && m[k + N] ? 1 : 0; } return o; }
function dilate(m) { const o = new Uint8Array(NN); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = y * N + x; o[k] = m[k] || (x > 0 && m[k - 1]) || (x < N - 1 && m[k + 1]) || (y > 0 && m[k - N]) || (y < N - 1 && m[k + N]) ? 1 : 0; } return o; }
const opening = m => dilate(erode(m));
function percentile(arr, mask, q) {
  const v = []; for (let k = 0; k < NN; k++) if (!mask || mask[k]) v.push(arr[k]);
  if (!v.length) return 0; v.sort((p, r) => p - r);
  return v[Math.min(v.length - 1, Math.max(0, Math.round((q / 100) * (v.length - 1))))];
}
const meanIn = (arr, mask) => { let s = 0, n = 0; for (let k = 0; k < NN; k++) if (mask[k]) { s += arr[k]; n++; } return n ? s / n : 0; };
const fracIn = (pred, mask) => { let s = 0, n = 0; for (let k = 0; k < NN; k++) if (mask[k]) { n++; if (pred(k)) s++; } return n ? s / n : 0; };
function disk(px, py, radius) { const m = new Uint8Array(NN); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) m[y * N + x] = ((y - py) ** 2 + (x - px) ** 2) * RES * RES <= radius * radius ? 1 : 0; return m; }
/** Odległość do najbliższego piksela źródłowego i jego indeks: dwuprzebiegowa propagacja najbliższego źródła (8SSEDT). */
function nearestSource(src) {
  const near = new Int32Array(NN).fill(-1), dist = new Float32Array(NN).fill(Infinity);
  for (let k = 0; k < NN; k++) if (src[k]) { near[k] = k; dist[k] = 0; }
  const relax = (x, y, nx, ny) => {
    if (nx < 0 || ny < 0 || nx >= N || ny >= N) return;
    const s = near[ny * N + nx]; if (s < 0) return;
    const d = Math.hypot(x - (s % N), y - ((s / N) | 0)), k = y * N + x;
    if (d < dist[k]) { dist[k] = d; near[k] = s; }
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) { relax(x, y, x - 1, y); relax(x, y, x - 1, y - 1); relax(x, y, x, y - 1); relax(x, y, x + 1, y - 1); }
    for (let x = N - 1; x >= 0; x--) relax(x, y, x + 1, y);
  }
  for (let y = N - 1; y >= 0; y--) {
    for (let x = N - 1; x >= 0; x--) { relax(x, y, x + 1, y); relax(x, y, x + 1, y + 1); relax(x, y, x, y + 1); relax(x, y, x - 1, y + 1); }
    for (let x = 0; x < N; x++) relax(x, y, x - 1, y);
  }
  return { near, dist };
}
function components(mask) {          // etykiety 4-spójne: [{n, cx, cy}]
  const lab = new Int32Array(NN), out = [], st = new Int32Array(NN);
  for (let k = 0; k < NN; k++) if (mask[k] && !lab[k]) {
    const id = out.length + 1; let sp = 0, n = 0, sx = 0, sy = 0; st[sp++] = k; lab[k] = id;
    while (sp) { const c = st[--sp], x = c % N, y = (c / N) | 0; n++; sx += x; sy += y;
      for (const nk of [x > 0 ? c - 1 : -1, x < N - 1 ? c + 1 : -1, y > 0 ? c - N : -1, y < N - 1 ? c + N : -1]) if (nk >= 0 && mask[nk] && !lab[nk]) { lab[nk] = id; st[sp++] = nk; } }
    out.push({ n, cx: sx / n, cy: sy / n });
  }
  return out;
}

// ---------------------------------------------------------------- kodowanie warstw
const canvas = new OffscreenCanvas(N, N), cx2d = canvas.getContext("2d");
async function toDataUri(type, quality) {
  const blob = await canvas.convertToBlob({ type, quality });
  return new FileReaderSync().readAsDataURL(blob);
}
async function pngGray(fn) {
  const img = cx2d.createImageData(N, N), p = img.data;
  for (let k = 0; k < NN; k++) { const v = Math.max(0, Math.min(255, Math.round(fn(k)))); p[k * 4] = p[k * 4 + 1] = p[k * 4 + 2] = v; p[k * 4 + 3] = 255; }
  cx2d.putImageData(img, 0, 0); return toDataUri("image/png");
}
async function jpgRgb(r, g, b) {
  const img = cx2d.createImageData(N, N), p = img.data;
  const tone = v => 255 * Math.pow(Math.max(0, Math.min(1, (v / 255 - 0.02) / 0.62)), 0.85);
  for (let k = 0; k < NN; k++) { p[k * 4] = tone(r[k]); p[k * 4 + 1] = tone(g[k]); p[k * 4 + 2] = tone(b[k]); p[k * 4 + 3] = 255; }
  cx2d.putImageData(img, 0, 0); return toDataUri("image/jpeg", 0.84);
}

// ---------------------------------------------------------------- główna funkcja
async function compute({ lat, lon, label, api }) {
  const t0 = Date.now(); API = api || "";
  if (!(lat >= POLAND[0] && lat <= POLAND[2] && lon >= POLAND[1] && lon <= POLAND[3])) throw new EngineError("outside_poland");
  const a = makeAoi(lat, lon);
  const [pxF, pyF] = (() => { const [x, y] = proj4(WGS, a.crs, [lon, lat]); return [(x - a.x0) / RES, (a.y1 - y) / RES]; })();
  const px = Math.min(N - 1, Math.max(0, Math.floor(pxF))), py = Math.min(N - 1, Math.max(0, Math.floor(pyF)));
  const b250 = disk(px, py, 250), b500 = disk(px, py, 500), b1k = disk(px, py, 1000);

  // 5. warstwy globalne (WorldCover i DEM przez pośrednika, bo ich buckety nie mają CORS): nie zależą od scen Sentinel-2,
  // więc ruszają od razu, równolegle z katalogiem i chmurami (LiDAR z GUGiK potrafi iść kilka sekund)
  const [lo0, la0, lo1, la1] = aoiLonLat(a, 0.02);
  const cells = (step, f) => { const out = new Set(); for (const la of [la0, la1]) for (const lo of [lo0, lo1]) out.add(f(Math.floor(la / step) * step, Math.floor(lo / step) * step)); return [...out]; };
  const pad2 = n => String(n).padStart(2, "0"), pad3 = n => String(n).padStart(3, "0");
  const proxy = u => api + "proxy?u=" + encodeURIComponent(u);
  const wcUrls = cells(3, (la, lo) => proxy(`https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N${pad2(la)}E${pad3(lo)}_Map.tif`));
  const demUrls = cells(1, (la, lo) => { const t = `Copernicus_DSM_COG_10_N${pad2(la)}_00_E${pad3(lo)}_00_DEM`; return proxy(`https://copernicus-dem-30m.s3.amazonaws.com/${t}/${t}.tif`); });
  const gswUrls = [...new Set([lo0, lo1].flatMap(lo => [la0, la1].map(la => `https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_${Math.floor(lo / 10) * 10}E_${Math.ceil(la / 10) * 10}Nv1_4_2021.tif`)))];
  const mosaic = async (urls, opts) => { let acc = null; for (const u of urls) { try { const [v] = await readToGrid(u, a, opts); if (!acc) acc = v; else for (let k = 0; k < NN; k++) if (acc[k] === opts.fill) acc[k] = v[k]; } catch (e) { /* brak kafla */ } } return acc || new Float32Array(NN).fill(opts.fill); };
  // model terenu: LiDAR GUGiK (NMT, grunt bez budynków i drzew) przez Workera; zapasowo Copernicus GLO-30 (model pokrycia)
  let demSource = "LiDAR GUGiK (NMT)";
  const lidar = async () => {
    const pts = [[a.x0, a.y0], [a.x1, a.y0], [a.x0, a.y1], [a.x1, a.y1]].map(p => proj4(a.crs, PL1992, p));
    const e0 = Math.floor(Math.min(...pts.map(p => p[0])) - 40), e1 = Math.ceil(Math.max(...pts.map(p => p[0])) + 40);
    const n0 = Math.floor(Math.min(...pts.map(p => p[1])) - 40), n1 = Math.ceil(Math.max(...pts.map(p => p[1])) + 40);
    const res = await fetch(`${api}nmt?bbox=${e0},${n0},${e1},${n1}&px=420`);
    if (!res.ok) throw new Error("nmt " + res.status);
    const tiff = await GeoTIFF.fromArrayBuffer(await res.arrayBuffer());
    const [v] = await readToGrid(tiff, a, { method: "bilinear", fill: -32767 });
    let bad = 0; for (let k = 0; k < NN; k++) if (!(v[k] > -100 && v[k] < 3000)) { v[k] = -32767; bad++; }
    if (bad > NN * 0.05) throw new Error("nmt coverage");
    return v;
  };
  const demP = lidar().catch(() => { demSource = "Copernicus DEM GLO-30"; return mosaic(demUrls, { method: "bilinear", fill: -32767 }); });
  const wcP = mosaic(wcUrls, { method: "nearest", fill: 0 }), gswP = mosaic(gswUrls, { method: "nearest", fill: 255 });

  // 1. katalog scen
  say("list", 0.02);
  let cat = await stacSearch(a, api);
  if (!cat || !cat.length) cat = await s3Catalog(a);
  if (!cat.length) throw new EngineError("too_few_scenes");
  // jedna scena na dzień; preferujemy kafel, który obejmuje całe 4×4 km (tileCovers; kafel ze środkiem obszaru
  // nie zawsze: zakładki są tylko od wschodu i południa), potem kafel ze środkiem, potem mniej braków danych w kaflu,
  // potem nowsze przetworzenie (_1_ przed _0_)
  const homeTile = mgrs.forward([a.lon, a.lat], 0), covers = new Map();
  const cov = t => { if (!covers.has(t)) covers.set(t, tileCovers(t, a)); return covers.get(t); };
  const rank = c => { const [, tile, , ver] = c.id.split("_"); return [cov(tile) ? 0 : 1, tile === homeTile ? 0 : 1, c.nodata, -Number(ver || 0)]; };
  const better = (x, y) => { const p = rank(x), q = rank(y); for (let k = 0; k < p.length; k++) if (p[k] !== q[k]) return p[k] < q[k]; return false; };
  const byDate = new Map();
  for (const c of cat) { const d = c.id.split("_")[2]; const prev = byDate.get(d); if (!prev || better(c, prev)) byDate.set(d, c); }
  const scenes = [...byDate.values()].filter(c => c.nodata < 85).map(c => ({ ...c, date: c.id.split("_")[2], prefix: prefixOf(c.id) }));
  say("list", 0.08);

  // 2. maska chmur: dla każdego lata do PER_SUMMER czystych scen
  const sclCheck = async s => {
    try { const [scl] = await readToGrid(band(s.prefix, "SCL"), a, { method: "nearest" });
      let v = 0, c = 0, sn = 0; for (let k = 0; k < NN; k++) { const x = scl[k]; if (x > 0) { v++; if (CLEAR.has(x)) c++; if (x === SNOW) sn++; } }
      return { valid: v / NN, clear: c / Math.max(v, 1), snow: sn / NN, scl };
    } catch (e) { sclErr++; return { valid: 0, clear: 0, snow: 0 }; }
  };
  let checked = 0, sclErr = 0;
  const totalChecks = YEARS.length * 3;
  const chosen = await pool(YEARS, YEARS.length, async y => {
    const cands = scenes.filter(s => s.date.startsWith(String(y)) && ["06", "07", "08"].includes(s.date.slice(4, 6))).sort((p, q) => p.cloud - q.cloud).slice(0, MAX_CHECKS_PER_YEAR);
    const ok = [];
    for (const s of cands) {
      if (ok.length >= perSummer(y)) break;
      const st = await sclCheck(s); checked++; say("clouds", 0.08 + 0.22 * Math.min(1, checked / totalChecks));
      if (st.valid > 0.99 && st.clear > 0.97 && st.snow < 0.01) ok.push({ ...s, clear: st.clear });
    }
    return ok;
  });
  let clear = chosen.flat().sort((p, q) => p.date.localeCompare(q.date));
  let yearsOk = [...new Set(clear.map(s => s.date.slice(0, 4)))];
  // nieudane odczyty to błąd sieci (z przyciskiem „Spróbuj ponownie”), a nie „za mało bezchmurnych zdjęć”
  if (yearsOk.length < 3) throw sclErr > checked / 2 ? new Error("Failed to fetch: SCL " + sclErr + "/" + checked) : new EngineError("too_few_scenes");

  // 3. NDVI (przegląd 20 m) dla wybranych scen
  let done = 0;
  // scena, której nie da się pobrać (po ponowieniach), wypada zamiast przerywać cały raport
  const nd0 = await pool(clear, 6, async s => {
    try {
      const [[red], [nir]] = await Promise.all([readToGrid(band(s.prefix, "B04"), a, { level: 1 }), readToGrid(band(s.prefix, "B08"), a, { level: 1 })]);
      const v = new Float32Array(NN); for (let k = 0; k < NN; k++) v[k] = Math.max(-1, Math.min(1, (nir[k] - red[k]) / Math.max(nir[k] + red[k], 1)));
      done++; say("ndvi", 0.3 + 0.4 * done / clear.length); return v;
    } catch (e) { if (e && e.name === "AbortError") throw e; console.warn("ndvi", s.id, e); return null; }
  });
  const keep = nd0.map((v, i) => (v ? i : -1)).filter(i => i >= 0);
  if (keep.length < clear.length) {
    clear = keep.map(i => clear[i]);
    yearsOk = [...new Set(clear.map(s => s.date.slice(0, 4)))];
    if (yearsOk.length < 3) throw new Error("Failed to fetch: Sentinel-2 bands");
  }
  const ndvis = keep.map(i => nd0[i]);
  const series = clear.map((s, i) => ({ d: `${s.date.slice(0, 4)}-${s.date.slice(4, 6)}-${s.date.slice(6)}`, aoi: +meanIn(ndvis[i], new Uint8Array(NN).fill(1)).toFixed(3), near: +meanIn(ndvis[i], b500).toFixed(3), scene: s.id }));

  // 4. kompozycje letnie i zdjęcia
  const layers = {}, yearly = {}, rgbYears = [];
  for (const y of yearsOk) {
    const idx = clear.map((s, i) => s.date.startsWith(y) ? i : -1).filter(i => i >= 0);
    const m = new Float32Array(NN); for (let k = 0; k < NN; k++) { let s = 0; for (const i of idx) s += ndvis[i][k]; m[k] = s / idx.length; }   // średnia z ≤2 scen = mediana
    yearly[y] = m;
  }
  const ys = Object.keys(yearly).sort(), y0 = ys[0], y1 = ys[ys.length - 1];
  done = 0;
  await pool(ys, 3, async y => {
    const ss = clear.filter(s => s.date.startsWith(y));
    const cands = ss.slice().sort((p, q) => Math.abs(+p.date.slice(4, 8) - 715) - Math.abs(+q.date.slice(4, 8) - 715));
    let best, r, g, b, err;
    for (const c of cands) {   // zdjęcie z innej sceny tego lata, gdy najlepszej nie da się pobrać
      try { [r, g, b] = await readToGrid(band(c.prefix, "TCI"), a, { level: y === y1 ? 0 : 1, samples: [0, 1, 2] }); best = c; break; }
      catch (e) { if (e && e.name === "AbortError") throw e; err = e; }
    }
    if (!best) throw err;
    layers[`rgb_${y}.jpg`] = await jpgRgb(r, g, b);
    layers[`ndvi_${y}.png`] = await pngGray(k => (yearly[y][k] + 1) * 127.5);
    rgbYears.push({ year: +y, scene: best.id, date: `${best.date.slice(0, 4)}-${best.date.slice(4, 6)}-${best.date.slice(6)}`, n: ss.length });
    done++; say("layers", 0.7 + 0.12 * done / ys.length);
  });
  rgbYears.sort((p, q) => p.year - q.year);

  const [wc, demRaw, gswRaw] = await Promise.all([wcP, demP, gswP]);
  say("layers", 0.88);
  const okDem = []; for (let k = 0; k < NN; k++) if (demRaw[k] > -1000) okDem.push(demRaw[k]);
  okDem.sort((p, q) => p - q); const demMed = okDem.length ? okDem[okDem.length >> 1] : 0;
  const dem = new Float32Array(NN); for (let k = 0; k < NN; k++) dem[k] = demRaw[k] > -1000 ? demRaw[k] : demMed;
  const gsw = new Float32Array(NN); for (let k = 0; k < NN; k++) gsw[k] = gswRaw[k] > 100 ? 0 : gswRaw[k];
  let dmin = Infinity, dmax = -Infinity; for (let k = 0; k < NN; k++) { if (dem[k] < dmin) dmin = dem[k]; if (dem[k] > dmax) dmax = dem[k]; }
  layers["landcover.png"] = await pngGray(k => wc[k]);
  layers["water.png"] = await pngGray(k => gsw[k]);
  layers["dem.png"] = await pngGray(k => (dem[k] - dmin) / Math.max(dmax - dmin, 1) * 255);

  // 6. teren, woda, HAND, zmiany, upał
  const ds = gauss(dem, 1.5), slope = new Float32Array(NN);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const k = y * N + x, gx = (ds[y * N + Math.min(N - 1, x + 1)] - ds[y * N + Math.max(0, x - 1)]) / ((Math.min(N - 1, x + 1) - Math.max(0, x - 1)) * RES);
    const gy = (ds[Math.min(N - 1, y + 1) * N + x] - ds[Math.max(0, y - 1) * N + x]) / ((Math.min(N - 1, y + 1) - Math.max(0, y - 1)) * RES);
    slope[k] = Math.atan(Math.hypot(gx, gy)) * 180 / Math.PI;
  }
  let water = new Uint8Array(NN); for (let k = 0; k < NN; k++) water[k] = gsw[k] > 40 || wc[k] === 80 ? 1 : 0;
  water = opening(water); for (let k = 0; k < NN; k++) if (gsw[k] > 75) water[k] = 1;
  let hand, dist; let anyWater = false; for (let k = 0; k < NN; k++) if (water[k]) { anyWater = true; break; }
  if (anyWater) {
    const wl = new Float32Array(NN).fill(1e4);                // poziom wody: minimum DEM w oknie 5×5 wśród pikseli wodnych
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = y * N + x; if (!water[k]) continue; let m = dem[k];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < N && ny < N && water[ny * N + nx]) m = Math.min(m, dem[ny * N + nx]); }
      wl[k] = m; }
    const ns = nearestSource(water); hand = new Float32Array(NN); dist = new Float32Array(NN);
    for (let k = 0; k < NN; k++) { hand[k] = Math.max(0, dem[k] - wl[ns.near[k]]); dist[k] = ns.dist[k] * RES; }
  } else { hand = new Float32Array(NN).fill(50); dist = new Float32Array(NN).fill(5000); }
  let fi = new Float32Array(NN); for (let k = 0; k < NN; k++) fi[k] = Math.max(0, Math.min(1, 1 - hand[k] / 7)) * Math.exp(-dist[k] / 700);
  fi = gauss(fi, 1); for (let k = 0; k < NN; k++) if (water[k]) fi[k] = 0;
  layers["flood.png"] = await pngGray(k => fi[k] * 255);

  const Y0 = yearly[y0], Y1 = yearly[y1];
  let loss = new Uint8Array(NN), gain = new Uint8Array(NN);
  for (let k = 0; k < NN; k++) { const d = Y1[k] - Y0[k]; loss[k] = d < -0.22 && Y0[k] > 0.45 ? 1 : 0; gain[k] = d > 0.22 && Y1[k] > 0.45 ? 1 : 0; }
  loss = opening(loss); gain = opening(gain);
  layers["change.png"] = await pngGray(k => 128 + (Y1[k] - Y0[k]) * 160);
  const patches = components(loss).filter(c => c.n * RES * RES >= 4000).sort((p, q) => q.n - p.n).slice(0, 8)
    .map(c => ({ x: +(c.cx / N).toFixed(4), y: +(c.cy / N).toFixed(4), ha: +(c.n * RES * RES / 1e4).toFixed(1) }));
  const sealed = [];
  for (const y of ys) { let l = new Uint8Array(NN); for (let k = 0; k < NN; k++) l[k] = Y0[k] - yearly[y][k] > 0.22 && Y0[k] > 0.45 ? 1 : 0; l = opening(l);
    let n = 0; for (let k = 0; k < NN; k++) n += l[k];
    sealed.push({ year: +y, lost: +(n * RES * RES / 1e4).toFixed(1), green: +(fracIn(k => yearly[y][k] > 0.5, b1k) * 100).toFixed(1) }); }
  const imp = new Float32Array(NN), bf = new Float32Array(NN); for (let k = 0; k < NN; k++) { imp[k] = Math.max(0, Math.min(1, (0.6 - Y1[k]) / 0.5)); bf[k] = wc[k] === 50 ? 1 : 0; }
  const impS = boxBlur(imp, 7), bfS = boxBlur(bf, 12), heat = new Float32Array(NN);
  for (let k = 0; k < NN; k++) { const h = Math.max(0, Math.min(1, 0.55 * impS[k] + 0.45 * bfS[k])); heat[k] = water[k] ? h * 0.3 : h; }
  layers["heat.png"] = await pngGray(k => heat[k] * 255);
  say("layers", 0.92);

  // 7. powódź 2024
  let event = null;
  for (const ev of EVENTS) {
    if (!(lat >= ev.bbox[0] && lat <= ev.bbox[2] && lon >= ev.bbox[1] && lon <= ev.bbox[3])) continue;
    event = await detectFlood(ev, a, scenes, clear, water, b500, b250, layers);
    if (event) break;
  }

  // 8. wskaźniki i oceny
  say("scores", 0.97);
  const comp = {};
  for (const [code, name] of Object.entries(WC_CLASSES)) {
    const pn = fracIn(k => wc[k] === +code, b500) * 100, pa = fracIn(k => wc[k] === +code, new Uint8Array(NN).fill(1)) * 100;
    if (pa > 0.3 || pn > 0.3) comp[name] = { code: +code, near: +pn.toFixed(1), aoi: +pa.toFixed(1) };
  }
  const green500 = fracIn(k => Y1[k] > 0.5, b500) * 100, greenFirst = fracIn(k => Y0[k] > 0.5, b500) * 100;
  const land250 = new Uint8Array(NN); for (let k = 0; k < NN; k++) land250[k] = b250[k] && !water[k] ? 1 : 0;
  const handPt = percentile(hand, land250, 10), slopePt = percentile(slope, b250, 75), heatPt = meanIn(heat, b500);
  let chg = 0, n1k = 0; for (let k = 0; k < NN; k++) if (b1k[k]) { n1k++; if (loss[k] || gain[k]) chg++; }
  const chg1k = chg / n1k * 100;
  let floodRisk = Math.min(1, percentile(fi, b250, 75) * 1.4);
  if (event && event.near_pct > 2) floodRisk = Math.max(floodRisk, 0.85);
  const clamp = v => Math.max(0, Math.min(1, v));
  const sc = { flood: Math.round(100 * (1 - floodRisk)), heat: Math.round(100 * (1 - clamp(heatPt * 1.15))), green: Math.round(clamp(green500 / 55) * 100),
    terrain: Math.round(100 * clamp(1 - Math.max(slopePt - 8, 0) / 22)), stability: Math.round(100 * clamp(1 - chg1k / 18)) };
  let total = Math.round(sc.flood * 0.32 + sc.heat * 0.2 + sc.green * 0.2 + sc.terrain * 0.16 + sc.stability * 0.12);
  if (sc.flood < 40) total = Math.min(total, 55);
  sc.total = total;
  let lossN = 0, gainN = 0, heatSum = 0, gswNear = 0; for (let k = 0; k < NN; k++) { lossN += loss[k]; gainN += gain[k]; heatSum += heat[k]; }
  gswNear = fracIn(k => gsw[k] > 20, b500) * 100;
  const tile = mgrs.forward([lon, lat], 0);
  const report = {
    id: `r-${Math.round(lat * 1e4)}-${Math.round(lon * 1e4)}`, name: label || `${lat.toFixed(4)}, ${lon.toFixed(4)}`, addr: label || "", kind: "",
    lat: +lat.toFixed(5), lon: +lon.toFixed(5), pin: [+(pxF / N).toFixed(4), +(pyF / N).toFixed(4)],
    tile, epsg: a.epsg, bounds: [a.x0, a.y0, a.x1, a.y1], size_m: 2 * HALF, px: N,
    years: rgbYears, first: +y0, last: +y1,
    dem: { min: +dmin.toFixed(1), max: +dmax.toFixed(1), at: +dem[py * N + px].toFixed(1) },
    series, sealed, landcover: comp, patches, event,
    metrics: { green500: +green500.toFixed(1), green_first: +greenFirst.toFixed(1), hand: +handPt.toFixed(1), water_dist: Math.round(dist[py * N + px]),
      gsw_near: +gswNear.toFixed(1), slope: +slopePt.toFixed(1), heat: +heatPt.toFixed(3), heat_aoi: +(heatSum / NN).toFixed(3),
      change_1k: +chg1k.toFixed(1), loss_ha: +(lossN * RES * RES / 1e4).toFixed(1), gain_ha: +(gainN * RES * RES / 1e4).toFixed(1), n_scenes: clear.length },
    scores: sc, generated: new Date().toISOString().slice(0, 10), engine: ENGINE_VERSION,
    dem_source: demSource, compute_s: Math.round((Date.now() - t0) / 100) / 10, download_mb: Math.round(BYTES / 1e5) / 10, dynamic: true,
  };
  say("scores", 1);
  return { report, layers };
}

async function detectFlood(ev, a, scenes, clear, water, b500, b250, layers) {
  const pre = clear.filter(s => s.date >= ev.pre[0] && s.date < ev.pre[1]).pop()
    || scenes.filter(s => s.date >= ev.pre[0] && s.date < ev.pre[1] && s.cloud < 20).sort((p, q) => p.cloud - q.cloud)[0];
  if (!pre) return null;
  const posts = scenes.filter(s => s.date >= ev.post[0] && s.date <= ev.post[1]).sort((p, q) => p.date.localeCompare(q.date));
  const usable = [];
  for (const s of posts) {
    try { const [scl] = await readToGrid(band(s.prefix, "SCL"), a, { method: "nearest" });
      const ok = new Uint8Array(NN); let n = 0; for (let k = 0; k < NN; k++) if (CLEAR.has(scl[k])) { ok[k] = 1; n++; }
      if (n / NN > 0.5) usable.push({ s, ok });
    } catch (e) { /* pomiń */ }
  }
  if (!usable.length) return null;
  const mndwi = async s => { const [[g], [sw]] = await Promise.all([readToGrid(band(s.prefix, "B03"), a, { level: 1 }), readToGrid(band(s.prefix, "B11"), a, { level: 1 })]);
    const o = new Float32Array(NN); for (let k = 0; k < NN; k++) o[k] = (g[k] - sw[k]) / Math.max(g[k] + sw[k], 1); return o; };
  const wPre = await mndwi(pre);
  const fl = new Uint8Array(NN), per = [];
  for (const u of usable) {
    const w = await mndwi(u.s); let m = new Uint8Array(NN);
    for (let k = 0; k < NN; k++) m[k] = w[k] > 0.05 && wPre[k] < 0 && !water[k] && u.ok[k] ? 1 : 0;
    m = opening(m); let n = 0; for (let k = 0; k < NN; k++) if (m[k]) { n++; fl[k] = 1; }
    per.push({ n, s: u.s });
  }
  let n = 0; for (let k = 0; k < NN; k++) n += fl[k];
  const ha = n * RES * RES / 1e4; if (ha < 1) return null;
  const best = per.slice().sort((p, q) => q.n - p.n)[0].s;
  layers["event.png"] = await pngGray(k => fl[k] * 255);
  const [r, g, b] = await readToGrid(band(best.prefix, "TCI"), a, { level: 1, samples: [0, 1, 2] });
  layers["rgb_event.jpg"] = await jpgRgb(r, g, b);
  const iso = d => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
  return { id: ev.id, name: ev.name, date: iso(best.date), scene: best.id, scenes: per.map(p => p.s.id), pre: pre.id, pre_date: iso(pre.date),
    ha: +ha.toFixed(1), near_pct: +(fracIn(k => fl[k] === 1, b500) * 100).toFixed(1), at_point: fracIn(k => fl[k] === 1, b250) > 0.05 };
}

self.onmessage = async e => {
  try {
    const { report, layers } = await compute(e.data);
    postMessage({ type: "done", bundle: { report, layers } });
  } catch (err) {
    console.error(err);
    const msg = String(err && err.message || err), nm = String(err && err.name || "");
    const mem = nm === "RangeError" && /alloc|memory|buffer/i.test(msg) || /out of memory/i.test(msg);
    const net = !mem && (nm === "AggregateError" || /fetch|network|Failed|load/i.test(msg));
    postMessage({ type: "error", code: err && err.code ? err.code : mem ? "memory" : net ? "network" : "generic",
      detail: `${nm ? nm + ": " : ""}${msg}`.slice(0, 200), stage: STAGE, pct: lastPct, mb: Math.round(BYTES / 1e5) / 10, via: VIA, fails: FAILS });
  }
};
