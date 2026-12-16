/* Landsight: logika aplikacji (routing, język, mapa warstw, raport, lista kontrolna, wykresy, PDF). */
(() => {
"use strict";
const LOCS = ["wilanow", "nysa", "krakow", "szczyrk"];
const VIEWS = ["start", "demo", "porownaj"];
const CONTENT_VIEWS = ["start"];
const R = {}, IMG = {}, IMGS = {}, ARR = {}, ARRV = {};
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };

// ---------- język ----------
const DICT = window.LS_I18N;
function pickLang() {
  try { const q = new URLSearchParams(location.search).get("lang"); if (q && DICT[q]) return q; } catch (e) {}
  const s = ls.get("landsight.lang"); if (s && DICT[s]) return s;
  return (navigator.language || "pl").toLowerCase().startsWith("pl") ? "pl" : "en";
}
let LANG = pickLang();
function t(key, vars) {
  let v = DICT[LANG][key]; if (v === undefined) v = DICT.pl[key]; if (v === undefined) return key;
  if (vars) v = v.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ""));
  return v;
}
const loc = () => t("meta.locale");
const fmt = (v, d = 1) => Number(v).toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d });
const fmt0 = v => Math.round(v).toLocaleString(loc());
const isDyn = id => !LOCS.includes(id);
// Nominatim podaje "16, Działkowicza, Zabobrze, …, Polska": numer domu przenosimy za ulicę, kraj pomijamy
const HOUSE_NR = /^\d+[a-zA-Z]?(\s*[/-]\s*\d+[a-zA-Z]?)?$/;
const addrParts = s => { const p = String(s || "").split(",").map(x => x.trim()).filter(Boolean);
  if (p.length > 1 && /^(Polska|Poland)$/i.test(p[p.length - 1])) p.pop();
  if (p.length > 1 && HOUSE_NR.test(p[0]) && !/^\d/.test(p[1])) return { p: [`${p[1]} ${p[0]}`, ...p.slice(2)], house: true };
  return { p, house: false }; };
const fmtAddr = s => addrParts(s).p.join(", ");
const shortLabel = s => { const { p, house } = addrParts(s); return p.slice(0, house ? 1 : 2).join(", "); };
const locName = id => isDyn(id) ? (shortLabel(R[id] && R[id].name) || id) : t(`loc.${id}.name`);
const locKind = id => isDyn(id) ? t("dyn.kind") : t(`loc.${id}.kind`);
// warstwy: demo z plików data/<id>/, raporty na żądanie z data URI w pakiecie
const asset = (r, name) => r.layers ? r.layers[name] : `data/${r.id}/${name}`;
const AK = (r, name) => `${r.id}/${name}`;
const wcName = code => t("wc." + code);
const dateFmt = d => d.split("-").reverse().join(".");
const evPre = r => r.event && r.event.pre_date && r.layers ? dateFmt(r.event.pre_date) : (r.years.find(y => y.year === 2024) ? dateFmt(r.years.find(y => y.year === 2024).date) : "");

function applyStatic() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-attr]").forEach(el => el.dataset.i18nAttr.split(";").forEach(p => { const [a, k] = p.split(":"); el.setAttribute(a, t(k)); }));
  document.querySelectorAll(".lang button").forEach(b => b.setAttribute("aria-pressed", b.dataset.lang === LANG));
}
const contentCache = {};
async function loadContent() {
  await Promise.all(CONTENT_VIEWS.map(async v => {
    const key = LANG + "/" + v;
    if (!contentCache[key]) contentCache[key] = fetch(`content/${key}.html`).then(r => { if (!r.ok) throw new Error(key); return r.text(); });
    $("v-" + v).innerHTML = await contentCache[key];
  }));
  if (reportsLoaded) renderLocCards();
  const hc = $("hero-compare"); if (hc) bindCompare(hc);
  homeTopo(); reveal(document.querySelectorAll(".home-section h2, .home-topics li, .faq details"));
  bindSearch($("hq"), $("hsugg")); bindIntent($("v-start"));
  apiReady.then(() => document.querySelectorAll("[data-api-only]").forEach(el => { el.hidden = !API; }));
}
async function setLang(l) {
  if (!DICT[l] || l === LANG) return; LANG = l; ls.set("landsight.lang", l);
  applyStatic(); await loadContent();
  if (mapReady) { renderChips(); renderReport(R[state.loc]); renderLayers(R[state.loc]); updateReadout(hover); if (state.t3) set3d(true); }
  if ($("v-porownaj").classList.contains("on")) renderCmp();
}
document.addEventListener("click", e => {
  const b = e.target.closest(".lang button"); if (b) setLang(b.dataset.lang);
  const searchLink = e.target.closest('a[href="#szukaj"]');
  if (searchLink && location.hash === "#szukaj" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    route();
  }
  const a = e.target.closest("[data-scroll]");
  if (a) { e.preventDefault(); goSec(a.getAttribute("href").slice(1)); }
});

// ---------- routing ----------
let state = { loc: "wilanow", layer: "aerial", yi: -1, cmp: false, split: 0.5, zoom: 1, cx: 200, cy: 200 };
const RMOT = matchMedia("(prefers-reduced-motion: reduce)");   // ograniczenie ruchu w systemie: bez przejść, przelotu i odsłaniania
function route() {
  if (!reportsLoaded) return;                      // pierwsze wywołanie następuje po wczytaniu raportów demo
  const h = (location.hash || "#start").slice(1);
  let view = "start";
  if (VIEWS.includes(h)) view = h;
  else if (LOCS.includes(h)) { view = "demo"; if (GEN.on) cancelDyn(); if (state.loc !== h) selectLoc(h); }
  else if (/^r-\d{5,6}-\d{5,6}$/.test(h)) { view = "demo"; if (mapReady) openDynamic(h); }
  else if (SHARE_RE.test(h)) { view = "demo"; if (mapReady) openShared(h); }
  const show = () => {
    document.querySelectorAll(".view").forEach(v => v.classList.toggle("on", v.id === "v-" + view));
    document.querySelectorAll(".nav-links a").forEach(a => { if (a.dataset.route === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    const anchor = document.getElementById(h);
    if (h === "szukaj") { window.scrollTo({ top: 0, behavior: "instant" }); setTimeout(() => { const q = $("hq"); if (q) q.focus(); }, 30); }
    else if (anchor && !anchor.classList.contains("view")) setTimeout(() => anchor.scrollIntoView({ block: "start" }), 30); else window.scrollTo({ top: 0, behavior: "instant" });
    if (view === "demo") { if (!mapReady) initDemo(); else resizeMap(); } else setExplore(false);
    if (view === "porownaj") { renderCmp.t0 = 0; renderCmp(); }
  };
  // zmiana widoku (strona główna, raport, porównanie) z płynnym przejściem View Transitions; bez wsparcia albo przy ograniczeniu ruchu od razu
  const cur = document.querySelector(".view.on");
  if (cur && cur.id !== "v-" + view && document.startViewTransition && !RMOT.matches) document.startViewTransition(show); else show();
}
window.addEventListener("hashchange", route);

// ---------- ładowanie ----------
function loadImg(key, src) {
  if (!IMG[key]) IMG[key] = new Promise((res, rej) => { const i = new Image(); i.onload = () => { IMGS[key] = i; res(i); }; i.onerror = () => rej(new Error(key)); i.src = src; });
  return IMG[key];
}
function loadGray(key, src) {
  if (!ARR[key]) ARR[key] = (async () => {
    const im = await loadImg(key, src); const c = document.createElement("canvas"); c.width = im.width; c.height = im.height;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; const a = new Uint8Array(c.width * c.height);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4];
    ARRV[key] = a; return a;
  })();
  return ARR[key];
}
let reportsLoaded = false;
const loadReports = () => Promise.all(LOCS.map(async id => { R[id] = applyGov(await (await fetch(`data/${id}/report.json`)).json()); })).then(() => { reportsLoaded = true; });

// ---------- oceny i teksty raportu ----------
const lvl = s => s >= 75 ? ["good", t("lvl.low")] : s >= 45 ? ["warn", t("lvl.mid")] : ["bad", t("lvl.high")];
const gradeColor = v => v >= 70 ? "var(--good)" : v >= 55 ? "var(--warn)" : "var(--bad)";
function catsFor(r) {
  const m = r.metrics, s = r.scores, noWater = m.water_dist >= 4000;
  return [
    { k: "flood", s: s.flood, layer: r.isok ? "isok" : r.event ? "event" : "flood",
      why: (r.isok ? isokWhy(r) + " " : "") + (r.event ? (r.event.near_pct > 0 ? t("why.floodEvent", { d: dateFmt(r.event.date), p: fmt(r.event.near_pct), h: fmt(m.hand) }) : t("why.floodEventFar", { d: dateFmt(r.event.date), ha: fmt(r.event.ha), h: fmt(m.hand) })) : noWater ? t("why.floodNone") : m.water_dist > 1000 ? t("why.floodFar", { d: fmt0(m.water_dist) }) : t("why.flood", { h: fmt(m.hand), d: fmt0(m.water_dist) })) },
    { k: "heat", s: s.heat, layer: "heat", why: t(m.heat > m.heat_aoi + 0.05 ? (s.heat >= 75 ? "why.heatMoreLow" : "why.heatMore") : m.heat < m.heat_aoi - 0.05 ? "why.heatLess" : "why.heatSame") },
    { k: "green", s: s.green, layer: "ndvi", inv: true, why: t("why.green", { g: fmt(m.green500), y: r.first, g0: fmt(m.green_first) }) },
    { k: "terrain", s: s.terrain, layer: "relief", why: t("why.terrain", { s: fmt(m.slope), e: fmt0(r.dem.at) }) + (m.slope > 12 ? t("why.terrainSteep") : "") },
    { k: "stability", s: s.stability, layer: "change", why: t("why.change", { c: fmt(m.change_1k), y: r.first, l: fmt(m.loss_ha) }) },
  ];
}
// powódź 2024 przy samym miejscu niewielka: dane urzędowe potwierdzają, że punkt leży poza obszarami zagrożenia i bez zalań w pobliżu,
// a woda z satelity zajęła < 2% koła 500 m. Wtedy informacja spokojna (bez czerwonego alarmu i bez „najważniejszej informacji”).
const evMinor = r => !!(r.event && r.isok && !r.isok.hist_pt && !r.isok.haz_pt && !(r.isok.hist_near > 5) && (r.event.near_pct || 0) < 2);
// płaty zmian w promieniu 1 km (dalsze rzadko dotyczą tej działki); i = numer na mapie warstwy „Zmiany”
const nearPatches = r => r.patches.map((p, i) => ({ p, i, d: Math.hypot(p.x - r.pin[0], p.y - r.pin[1]) * 4000 })).filter(e => e.d <= 1000).slice(0, 6);
const greenUp = m => m.gain_ha > m.loss_ha * 1.5;   // zieleni przybyło wyraźnie więcej, niż ubyło
function summaryFor(r) {
  const m = r.metrics, s = r.scores, P = [], g = fmt(m.green500, 0);
  const i = r.isok;
  if (i && (i.hist_pt || i.haz_pt || i.hist_near > 5)) P.push(i.hist_pt ? t("sum.isokHistPt", { d: histDate(i) || "—" }) : i.haz_pt ? t("sum.isokHazPt") : t("sum.isokHistNear", { p: fmt(i.hist_near, 0), d: histDate(i) || "—" }));
  const govFlood = i && (i.hist_pt || i.haz_pt || i.hist_near > 5);
  if (r.event && govFlood) P.push(t("sum.eventShort", { d: dateFmt(r.event.date), ha: fmt(r.event.ha) }));
  else if (evMinor(r)) { /* opisane w spokojnej ramce nad podsumowaniem (alert.calm) */ }
  else if (r.event) P.push(t("sum.event", { d: dateFmt(r.event.date), ha: fmt(r.event.ha), near: r.event.near_pct > 0 ? t("sum.eventNear") : "" }));
  else if (i && (i.hist_pt || i.haz_pt || i.hist_near > 5)) { /* ocena powodzi już opisana danymi urzędowymi */ }
  else if (s.flood >= 80) P.push(m.water_dist >= 4000 ? t("sum.floodNone") : m.water_dist > 1000 ? t("sum.floodFar", { d: fmt0(m.water_dist) }) : t("sum.floodLow", { h: fmt(m.hand) }));
  else P.push(t("sum.floodMid", { h: fmt(m.hand) }));
  P.push(t(s.heat < 40 ? "sum.heatHigh" : s.heat >= 70 ? "sum.heatLow" : "sum.heatMid", { g }));
  if (m.loss_ha > 12 && greenUp(m)) P.push(t("sum.chgNet", { y: r.first, l: fmt(m.loss_ha, 0), g: fmt(m.gain_ha, 0) }));
  else P.push(m.loss_ha > 40 ? t("sum.chgHigh", { y: r.first, l: fmt(m.loss_ha, 0) }) : m.loss_ha > 12 ? t("sum.chgMid", { y: r.first, l: fmt(m.loss_ha, 0) }) : t("sum.chgLow"));
  if (m.slope > 12) P.push(t("sum.slope", { s: fmt(m.slope, 0) }));
  return P;
}


// ---------- dane urzędowe: ISOK/WORP (Wody Polskie) i działka (ULDK GUGiK) ----------
// Ta sama logika co scripts/gov_data.py (raporty demo mają te pola policzone z góry).
function applyGov(r) {
  if (!r.scores_raw) r.scores_raw = { ...r.scores };
  const s = { ...r.scores_raw }, i = r.isok;
  if (i) {
    const cap = i.hist_pt ? 20 : i.haz_pt ? 50 : i.hist_near > 5 ? 55 : i.haz_near > 20 ? 70 : 100;
    s.flood = Math.min(s.flood, cap);
  }
  let total = Math.round(s.flood * 0.32 + s.heat * 0.2 + s.green * 0.2 + s.terrain * 0.16 + s.stability * 0.12);
  if (s.flood < 40) total = Math.min(total, 55);
  s.total = total; r.scores = s; return r;
}
const histDate = i => i && i.hist_dates && i.hist_dates.length ? i.hist_dates.map(d => monthYear(d)).join(", ") : "";
const monthYear = ym => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, 15).toLocaleDateString(loc(), { month: "long", year: "numeric" }); };
function isokWhy(r) {
  const i = r.isok; if (!i) return "";
  if (i.hist_pt) return t("why.isokHistPt", { d: histDate(i) || "—" });
  if (i.haz_pt) return t("why.isokHazPt") + (i.hist_near > 0 ? " " + t("why.isokHistNear", { p: fmt(i.hist_near, 0), d: histDate(i) || "—" }) : "");
  if (i.hist_near > 0) return t("why.isokHistNear", { p: fmt(i.hist_near, 0), d: histDate(i) || "—" });
  if (i.haz_near > 0) return t("why.isokHazNear", { p: fmt(i.haz_near, 0) });
  return t("why.isokNone");
}
const WORP = "https://wody.isok.gov.pl/wss/INSPIRE/INSPIRE_NZ_HY_WORP_WMS?SERVICE=WMS&VERSION=1.3.0&";
async function ensureGov(r) {
  if (r.isok && r.parcel !== undefined) return false;
  try {
    if (!r.isok) await fetchIsok(r);
    if (r.parcel === undefined) r.parcel = await fetchParcel(r);
  } catch (e) { console.warn("dane urzędowe niedostępne", e); return false; }
  applyGov(r);
  const { layers, ...report } = r; await idb.put(r.id, { report, layers }); recent.add(r);
  return true;
}
// mapy ISOK/WORP w siatce raportu: maski zagrożenia i zalań, udział w 250 m i daty zdarzeń najbliżej pinezki (r.isok + warstwy isok_*.png)
async function fetchIsok(r) {
  const n = r.px, epsg = 25800 + r.epsg % 100, b = r.bounds.join(","), px = Math.min(n - 1, Math.floor(r.pin[0] * n)), py = Math.min(n - 1, Math.floor(r.pin[1] * n));
  const c = document.createElement("canvas"); c.width = c.height = n; const x = c.getContext("2d", { willReadFrequently: true });
  const mask = async layer => {
    const blob = await (await fetch(`${WORP}REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:${epsg}&BBOX=${b}&WIDTH=${n}&HEIGHT=${n}&FORMAT=image/png&TRANSPARENT=TRUE`)).blob();
    const bmp = await createImageBitmap(blob); x.clearRect(0, 0, n, n); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, n, n).data, m = new Uint8Array(n * n);
    for (let k = 0; k < m.length; k++) m[k] = d[k * 4 + 3] > 0 ? 1 : 0;
    const out = x.createImageData(n, n); for (let k = 0; k < m.length; k++) { const v = m[k] * 255; out.data[k * 4] = out.data[k * 4 + 1] = out.data[k * 4 + 2] = v; out.data[k * 4 + 3] = 255; }
    x.putImageData(out, 0, 0); return { m, uri: c.toDataURL("image/png") };
  };
  const [haz, hist] = await Promise.all([mask("NZ.HazardArea"), mask("NZ.ObservedEvent")]);
  let nd = 0, hz = 0, hs = 0, best = -1, bd = 1e9;
  for (let yy = 0; yy < n; yy++) for (let xx = 0; xx < n; xx++) { const d2 = (yy - py) ** 2 + (xx - px) ** 2; if (d2 * 100 > 250 * 250) continue;
    const k = yy * n + xx; nd++; hz += haz.m[k]; hs += hist.m[k]; if (hist.m[k] && d2 < bd) { bd = d2; best = k; } }
  let dates = [];
  if (best >= 0) { try { const tx = await (await fetch(`${WORP}REQUEST=GetFeatureInfo&LAYERS=NZ.ObservedEvent&QUERY_LAYERS=NZ.ObservedEvent&STYLES=&CRS=EPSG:${epsg}&BBOX=${b}&WIDTH=${n}&HEIGHT=${n}&I=${best % n}&J=${Math.floor(best / n)}&INFO_FORMAT=text/plain&FEATURE_COUNT=5`)).text();
    dates = [...new Set([...tx.matchAll(/validfrom = (\d{4}-\d{2})/g)].map(m => m[1]))].sort(); } catch (e) {} }
  r.isok = { haz_pt: !!haz.m[py * n + px], hist_pt: !!hist.m[py * n + px], haz_near: +(hz / nd * 100).toFixed(1), hist_near: +(hs / nd * 100).toFixed(1), hist_dates: dates, source: "WORP 2025, Wody Polskie (INSPIRE)" };
  r.layers["isok_haz.png"] = haz.uri; r.layers["isok_hist.png"] = hist.uri;
  return r.isok;
}
async function fetchParcel(r) {
  try {
    const crs0 = "EPSG:" + r.epsg; if (!proj4.defs(crs0)) proj4.defs(crs0, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
    const [b0, , b2, b3] = r.bounds, [plon, plat] = proj4(crs0, "EPSG:4326", [b0 + r.pin[0] * (b2 - b0), b3 - r.pin[1] * (b3 - r.bounds[1])]);   // działka pod pinezką
    const tx = await (await fetch(`https://uldk.gugik.gov.pl/?request=GetParcelByXY&xy=${plon},${plat},4326&result=geom_wkt,id,voivodeship,county,commune,region,parcel&srid=4326`)).text();
    const lines = tx.trim().split("\n"); if (lines[0].trim() !== "0" || lines.length < 2) return null;
    const parts = lines[1].split("|"), crs = "EPSG:" + r.epsg;
    if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
    const tr = proj4("EPSG:4326", crs), [bx0, , , by1] = r.bounds;
    const utm = [...parts[0].matchAll(/(-?\d+\.\d+) (-?\d+\.\d+)/g)].map(m => tr.forward([+m[1], +m[2]]));
    let a = 0; for (let k = 0; k < utm.length; k++) { const [x0, y0] = utm[k], [x1, y1] = utm[(k + 1) % utm.length]; a += x0 * y1 - x1 * y0; }
    return { id: parts[1] || "", commune: parts[4] || "", region: parts[5] || "", number: parts[6] || "", area_m2: Math.round(Math.abs(a) / 2),
      ring: utm.map(([X, Y]) => [+((X - bx0) / 10).toFixed(2), +((by1 - Y) / 10).toFixed(2)]), source: "ULDK GUGiK" };
  } catch (e) { return null; }
}
function drawParcel(r, ox, oy, s, g = ctx) {
  const ring = r.parcel && r.parcel.ring; if (!ring || ring.length < 3) return;
  g.beginPath(); ring.forEach(([x, y], k) => (k ? g.lineTo : g.moveTo).call(g, ox + x * s, oy + y * s)); g.closePath();
  g.lineJoin = "round"; g.lineWidth = Math.min(6, Math.max(3, s * 0.5)); g.strokeStyle = "rgba(0,0,0,.55)"; g.stroke();
  g.lineWidth = Math.min(3, Math.max(1.6, s * 0.25)); g.strokeStyle = "#FFD60A"; g.stroke();
  g.fillStyle = "rgba(255,214,10,.12)"; g.fill();
}
const parcelLine = p => p ? t("parcel.line", { id: p.id, a: p.area_m2 >= 10000 ? fmt(p.area_m2 / 10000, 2) + " ha" : fmt0(p.area_m2) + " m²", r: [p.region, p.commune].filter(Boolean).join(", ") }) : "";

// ---------- znak działki: warstwice terenu wokół adresu (etap 4 stylu „Warstwice”) ----------
// Liczone w przeglądarce z dem.png raportu (256 poziomów między dem.min i dem.max, 10 m/px): okno 1,28 km wokół pinezki (na płaskim terenie szersze),
// wygładzenie, warstwice co „ładny” krok (~13 poziomów w oknie, co piąta gruba), marching squares z łączeniem po krawędziach komórek,
// przycięcie do koła. Ten sam wynik rysuje SVG w nagłówku raportu i jsPDF na okładce, więc każdy adres ma własny, powtarzalny znak.
const MARK = {};
function plotMark(r) {
  if (MARK[r.id] !== undefined) return MARK[r.id];
  const g = ARRV[AK(r, "dem.png")]; if (!g || !r.dem || !(r.dem.max > r.dem.min)) return null;
  let best = null;
  for (const W of [128, 256, 384]) {   // na płaskim terenie w 1,28 km wychodzi kilka linii: wtedy szersze okno (2,56 / 3,84 km)
    if (W > r.px) break; const m = markAt(r, g, W); if (m && (!best || m.lines.length > best.lines.length)) best = m; if (best && best.lines.length >= 14) break;
  }
  return MARK[r.id] = best;
}
function markAt(r, g, W) {
  const n = r.px, x0 = Math.round(n / 2 - W / 2), y0 = x0, k = (r.dem.max - r.dem.min) / 255;
  let z = new Float32Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) z[y * W + x] = r.dem.min + g[(y0 + y) * n + x0 + x] * k;
  const blur = (a, rad) => {   // rozmycie pudełkowe w obu kierunkach (3 przejścia ≈ gauss): usuwa schodki 256 poziomów
    const b = new Float32Array(a.length);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { let s = 0, c = 0; for (let d = -rad; d <= rad; d++) { const xx = x + d; if (xx >= 0 && xx < W) { s += a[y * W + xx]; c++; } } b[y * W + x] = s / c; }
    for (let x = 0; x < W; x++) for (let y = 0; y < W; y++) { let s = 0, c = 0; for (let d = -rad; d <= rad; d++) { const yy = y + d; if (yy >= 0 && yy < W) { s += b[yy * W + x]; c++; } } a[y * W + x] = s / c; }
    return a; };
  for (let i = 0; i < 3; i++) z = blur(z, Math.round(2 * W / 128));
  let lo = Infinity, hi = -Infinity; for (const v of z) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const raw = Math.max((hi - lo) / 13, 0.25), e = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * e).find(m => m >= raw);
  const S = 100 / (W - 1), lines = [];
  for (let L = Math.ceil(lo / step) * step; L < hi; L += step) {
    const pt = {}, adj = {};
    const edge = (id, xa, ya, va, xb, yb, vb) => { if (!pt[id]) { const f = (L - va) / (vb - va); pt[id] = [(xa + (xb - xa) * f) * S, (ya + (yb - ya) * f) * S]; } return id; };
    const link = (a, b) => { (adj[a] = adj[a] || []).push(b); (adj[b] = adj[b] || []).push(a); };
    for (let y = 0; y < W - 1; y++) for (let x = 0; x < W - 1; x++) {
      const tl = z[y * W + x], tr = z[y * W + x + 1], br = z[(y + 1) * W + x + 1], bl = z[(y + 1) * W + x];
      const c = (tl > L) << 3 | (tr > L) << 2 | (br > L) << 1 | (bl > L); if (!c || c === 15) continue;
      const T = () => edge(`h${x},${y}`, x, y, tl, x + 1, y, tr), R = () => edge(`v${x + 1},${y}`, x + 1, y, tr, x + 1, y + 1, br),
        B = () => edge(`h${x},${y + 1}`, x, y + 1, bl, x + 1, y + 1, br), Lf = () => edge(`v${x},${y}`, x, y, tl, x, y + 1, bl);
      ({ 1: () => link(Lf(), B()), 2: () => link(B(), R()), 3: () => link(Lf(), R()), 4: () => link(T(), R()), 5: () => { link(T(), Lf()); link(B(), R()); },
        6: () => link(T(), B()), 7: () => link(T(), Lf()), 8: () => link(T(), Lf()), 9: () => link(T(), B()), 10: () => { link(T(), R()); link(Lf(), B()); },
        11: () => link(T(), R()), 12: () => link(Lf(), R()), 13: () => link(B(), R()), 14: () => link(Lf(), B()) })[c]();
    }
    const used = new Set(), ix = Math.round(L / step) % 5 === 0;
    const walk = s => { const out = [s]; used.add(s); let cur = s; for (;;) { const nx = (adj[cur] || []).find(q => !used.has(q)); if (!nx) break; used.add(nx); out.push(nx); cur = nx; } return out; };
    const ids = Object.keys(adj).sort((a, b) => adj[a].length - adj[b].length);   // najpierw końce linii, potem pętle
    for (const id of ids) if (!used.has(id)) {
      const seq = walk(id); if (adj[id].length === 2 && seq.length > 2) seq.push(id);   // końce linii zużyte wcześniej, więc węzeł stopnia 2 to pętla: domknij ją
      let cur = [];   // przycięcie do koła (środek 50,50, promień 47)
      for (const q of seq) { const [px, py] = pt[q]; if (Math.hypot(px - 50, py - 50) <= 47) cur.push([px, py]); else { if (cur.length > 3) lines.push({ p: cur, ix }); cur = []; } }
      if (cur.length > 3) lines.push({ p: cur, ix });
    }
  }
  return lines.length ? { lines, step, r: W * 5 } : null;
}
function markSvg(m, cls) {
  const d = l => "M" + l.p.map(([x, y]) => x.toFixed(1) + " " + y.toFixed(1)).join("L");
  return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><circle class="mk-ring" cx="50" cy="50" r="48.5"/>` +
    m.lines.map((l, i) => `<path${l.ix ? ' class="ix"' : ""} pathLength="1" style="--i:${(i * 7) % 40}" d="${d(l)}"/>`).join("") + `<circle class="mk-pin" cx="50" cy="50" r="3.2"/></svg>`;
}
// w panelu generowania: warstwice z hero rysowane w pętli w małym kole (właściwy znak adresu powstaje z NMT silnika, czyli na końcu)
function genSeal() {
  const el = $("gen-seal"); if (!el || el.childElementCount) return;
  if (!topoSvg) topoSvg = fetch("assets/img/topo.svg").then(r => r.ok ? r.text() : "").catch(() => "");
  topoSvg.then(svg => { if (!svg.startsWith("<svg") || el.childElementCount) return;
    el.innerHTML = svg.replace('viewBox="0 0 400 400"', 'viewBox="120 120 160 160"');
    el.querySelectorAll("path").forEach((p, i) => p.style.setProperty("--i", (i * 5) % 40)); });
}
function renderMark(r) {
const el = $("d-mark"); if (!el || !r || state.loc !== r.id) return;
  const m = plotMark(r); el.hidden = !m; if (!m) { el.innerHTML = ""; return; }
  el.innerHTML = markSvg(m, "mk") + `<span>${esc(t("mark.cap", { s: fmt(m.step, m.step < 1 ? 2 : m.step < 10 ? 1 : 0) }))}</span>`;
  el.title = t("mark.title", { r: fmt0(m.r) });
}
// cel wizyty: "plot" (działka pod budowę: plan, dojazd, media, teren najpierw) albo "home" (dom lub mieszkanie: ryzyka i życie w okolicy najpierw);
// zmienia kolejność grup raportu, paska sekcji i listy kontrolnej oraz nagłówek karty „W skrócie”; powódź i osuwiska zawsze na początku
const INT = {
  plot: { g: ["g-plot", "g-law", "g-env", "g-sun", "g-green"], k: ["flood", "slide", "mpzp", "pog", "land", "access", "media", "terrain", "power", "permits", "nature", "noise", "privacy", "sun", "air", "amen", "view", "heat", "green", "change"] },
  home: { g: ["g-env", "g-sun", "g-law", "g-plot", "g-green"], k: ["flood", "slide", "noise", "privacy", "air", "power", "amen", "sun", "permits", "mpzp", "pog", "land", "nature", "access", "view", "green", "change", "heat", "terrain", "media"] } };
const intent = () => ls.get("landsight.intent") === "home" ? "home" : "plot";
// objaśnienia metody i „jak czytać” zwinięte pod jednym przyciskiem: wynik zostaje na wierzchu, panel jest krótszy (zwłaszcza na telefonie)
const why = (txt, k = "why.read") => `<details class="why"><summary>${esc(t(k))}</summary><p>${esc(txt)}</p></details>`;
const byStage = I => byIntent(I).map((x, n) => [x, n]).sort((a, b) => stageOf(a[0].k) - stageOf(b[0].k) || a[1] - b[1]).map(a => a[0]);
function byIntent(I) { const o = INT[intent()].k, ix = k => { const i = o.indexOf(k); return i < 0 ? o.length : i; };
  return I.map((x, n) => [x, n]).sort((a, b) => ix(a[0].k) - ix(b[0].k) || a[1] - b[1]).map(a => a[0]); }
function applyIntent() {
  const v = intent(), gs = INT[v].g.map(id => $(id)).filter(Boolean);
  if (gs.length) { const par = gs[0].parentNode, all = [...par.children], last = Math.max(...gs.map(g => all.indexOf(g))), after = all[last + 1] || null;
    gs.forEach(g => par.insertBefore(g, after)); }
  const nav = $("rnav"); if (nav) { const end = nav.querySelector('a[href="#prov-d"]'); INT[v].g.forEach(id => { const a = nav.querySelector(`a[href="#${id}"]`); if (a) nav.insertBefore(a, end); }); }
  document.querySelectorAll("[data-int]").forEach(b => { const on = b.dataset.int === v; b.setAttribute("aria-checked", on); b.tabIndex = on ? 0 : -1; });
}
function setIntent(v) {
  if (v === intent()) return; ls.set("landsight.intent", v); applyIntent();
  const r = R[state.loc]; if (r && $("v-demo").classList.contains("on") && !GEN.on) renderVerdict(r);
}
// przełącznik celu (radiogroup): na stronie głównej z treści HTML, w karcie „W skrócie” tworzony przez renderBrief
function bindIntent(root) {
  root.querySelectorAll("[data-intent]").forEach(g => { if (g.dataset.bound) return; g.dataset.bound = 1;
    const pick = v => { setIntent(v); const b = root.querySelector(`[data-int="${v}"]`); if (b) b.focus(); };   // karta „W skrócie” rysuje się od nowa: fokus wraca na wybrany przycisk
    g.addEventListener("click", e => { const b = e.target.closest("[data-int]"); if (b) pick(b.dataset.int); });
    g.addEventListener("keydown", e => { if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return; e.preventDefault();
      const bs = [...g.querySelectorAll("[data-int]")], i = bs.findIndex(b => b.dataset.int === intent()), n = bs[(i + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? bs.length - 1 : 1)) % bs.length];
      pick(n.dataset.int); }); });
  applyIntent();
}
// tryb „Eksploruj”: mapa (albo widok 3D) na cały ekran, obok szuflada z listą kontrolną i legendą warstwy (na telefonie pod mapą)
const XPL = { on: false }, XPL_IC = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function setExplore(on) {
  const map = document.querySelector("#v-demo .map"); if (!map || on === XPL.on) return; XPL.on = on;
  map.classList.toggle("explore", on); document.documentElement.classList.toggle("xpl-on", on);
  let d = $("xpl-d");
  if (on) {
    if (!d) { d = document.createElement("aside"); d.id = "xpl-d"; d.className = "xpl-d"; map.appendChild(d); }
    XPL.back = document.activeElement; d.hidden = false;
    d.innerHTML = `<div class="xpl-h"><b>${esc(t("xpl.title"))}</b><button type="button" class="xpl-x" id="xpl-x">${esc(t("xpl.close"))} <kbd>Esc</kbd></button></div><p class="xpl-head" id="xpl-head"></p><ul class="xpl-list" id="xpl-list"></ul><div class="xpl-lg" id="xpl-lg"></div>`;
    $("xpl-lg").append($("legend"), $("layer-note"));   // legenda warstwy przechodzi do szuflady (te same węzły, więc rysowanie warstw dalej je aktualizuje)
    $("xpl-x").onclick = () => setExplore(false);
    $("xpl-list").addEventListener("click", e => { const b = e.target.closest("[data-xgo]"); if (!b) return; stopPlay(); if (state.t3) set3d(false); setLayer(b.dataset.xgo); renderXpl(R[state.loc]); });
    if (!XPL.key) { XPL.key = true; addEventListener("keydown", e => { if (e.key === "Escape" && XPL.on && !PICK.on && !e.defaultPrevented && !document.querySelector("#layers .lyr-pop:not([hidden])")) setExplore(false); }); }
    renderXpl(R[state.loc]); $("xpl-x").focus({ preventScroll: true });
  } else {
    const at = map.querySelector(".map-readout"); map.insertBefore($("legend"), at); map.insertBefore($("layer-note"), at);
    if (d) { d.hidden = true; d.innerHTML = ""; }
    if (XPL.back && XPL.back.isConnected) XPL.back.focus({ preventScroll: true });
    requestAnimationFrame(() => map.scrollIntoView({ block: "nearest" }));
  }
  document.querySelectorAll("[data-xpl]").forEach(b => b.setAttribute("aria-pressed", on));
  resizeMap();
}
function renderXpl(r, I, head) {
  if (!XPL.on || !r || state.loc !== r.id || !$("xpl-list")) return;
  I = I || byStage(verdictItems(r)); const ic = { good: "✓", warn: "!", bad: "✕", wait: "…", na: "–" }, has = id => !!document.querySelector(`#layers [data-layer="${id}"]`);
  if (head) { $("xpl-head").className = "xpl-head " + head[0]; $("xpl-head").textContent = head[1]; }
  $("xpl-list").innerHTML = I.map(i => { const go = i.go && has(i.go) ? i.go : "";
    return `<li class="${i.st}"><span class="vd-ic" aria-hidden="true">${ic[i.st]}</span><div><b>${esc(t("vd.k." + i.k))}</b> <span class="vd-st">${esc(t("vd.s." + i.st))}</span><small>${esc(i.txt)}</small></div>` +
      (go ? `<button type="button" class="xpl-go" data-xgo="${go}" aria-pressed="${state.layer === go && !state.t3}" aria-label="${esc(t("vd.onMap") + ": " + t("vd.k." + i.k))}">${esc(t("xpl.show"))}</button>` : "") + `</li>`; }).join("");
}
// wskazanie miejsca na mapie raportu (P1): tryb celownika, kliknięcie → okienko z działką z ULDK i przyciskiem nowego raportu (#r-…); tylko z API, bo raport na żądanie go wymaga
const PICK = { on: false, n: 0 };
function setPick(on) {
  if (on === PICK.on) return; PICK.on = on; const b = $("z-pick"), st = $("stage"); if (!b || !st) return;
  b.setAttribute("aria-pressed", on); st.classList.toggle("picking", on); if (!on) { $("pick").hidden = true; PICK.n++; }
  if (on && !PICK.key) { PICK.key = true; addEventListener("keydown", e => { if (e.key === "Escape" && PICK.on) { e.preventDefault(); setPick(false); } }); }   // Esc najpierw kończy wskazywanie (tryb „Eksploruj” zostaje)
  if (on) { const p = $("pick"); p.hidden = false; p.className = "pick pick-hint"; p.style.left = p.style.top = ""; p.innerHTML = `<span>${esc(t("pk.hint"))}</span>`; }
}
async function pickAt(lat, lon, sx, sy) {
  const p = $("pick"), n = ++PICK.n, ll = `${lat.toFixed(5)}, ${lon.toFixed(5)}`, W = $("stage").clientWidth, H = $("stage").clientHeight;
  p.hidden = false; p.className = "pick" + (sx > W - 150 ? " pk-l" : "") + (sy < 170 ? " pk-b" : ""); p.style.left = sx + "px"; p.style.top = sy + "px";
  const box = (parcel, busy) => `<b>${esc(parcel ? t("pk.parcel", { n: parcel.number || parcel.id }) : t("pk.point"))}</b><small>${esc(parcel ? [parcel.region, parcel.commune].filter(Boolean).join(", ") : busy ? t("pk.busy") : t("pk.noParcel"))}</small><small class="pk-ll">${esc(ll)}</small>` +
    `<div class="pk-a"><button type="button" class="btn btn-primary" data-pk="go">${esc(t("pk.go"))}</button><button type="button" class="btn" data-pk="x">${esc(t("pk.cancel"))}</button></div>`;
  p.innerHTML = box(null, true); bindPick(lat, lon, null);
  let parcel = null;
  try { const tx = await (await fetch(`https://uldk.gugik.gov.pl/?request=GetParcelByXY&xy=${lon},${lat},4326&result=id,region,commune,parcel`)).text(), L = tx.trim().split("\n");
    if (L[0].trim() === "0" && L[1]) { const q = L[1].split("|"); parcel = { id: q[0] || "", region: q[1] || "", commune: q[2] || "", number: q[3] || "" }; } } catch (e) {}
  if (n !== PICK.n || !PICK.on) return;
  p.innerHTML = box(parcel, false); bindPick(lat, lon, parcel);
}
function bindPick(lat, lon, parcel) {
  const p = $("pick");
  p.querySelector('[data-pk="x"]').onclick = () => setPick(false);
  p.querySelector('[data-pk="go"]').onclick = () => { const id = keyOf(lat, lon), label = parcel ? [t("pk.parcel", { n: parcel.number || parcel.id }), parcel.region, parcel.commune].filter(Boolean).join(", ") : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    pendingLabel.set(id, label); setPick(false); setExplore(false); location.hash = id; };
  p.querySelector('[data-pk="go"]').focus({ preventScroll: true });
}
// ---------- start ----------
// ruch na stronie głównej: warstwice terenu w hero (assets/img/topo.svg, scripts/hero_contours.py) i odsłanianie przy przewijaniu
let topoSvg = null, rvObs = null;
function homeTopo() {
  const host = document.querySelector(".home-topo"); if (!host) return;
  if (!topoSvg) topoSvg = fetch("assets/img/topo.svg").then(r => r.ok ? r.text() : "").catch(() => "");
  topoSvg.then(svg => {
    if (!svg.startsWith("<svg") || !host.isConnected) return;
    host.innerHTML = svg;   // własny plik statyczny, nie treść od użytkownika
    host.querySelectorAll("path").forEach((p, i) => p.style.setProperty("--i", (i * 7) % 80));
  });
}
function reveal(els) {
  if (RMOT.matches || !("IntersectionObserver" in window)) return;
  if (!rvObs) rvObs = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); rvObs.unobserve(e.target); } }), { rootMargin: "0px 0px -6% 0px" });
  els.forEach(el => {
    if (el.classList.contains("rv")) return;
    el.classList.add("rv"); el.style.setProperty("--d", [...el.parentNode.children].indexOf(el) % 6); rvObs.observe(el);
  });
}
const HOME_KEYS = ["flood", "slide", "terrain", "heat", "green", "change"];   // pozycje liczone z samego report.json (bez zapytań na stronie głównej)
function renderLocCards() {
  const el = $("loc-cards"); if (!el) return;
  el.innerHTML = LOCS.map(id => {
    const r = R[id];
    // podgląd: zdjęcie lotnicze działki z obrysem (plot.jpg, kadr karty „W skrócie”) i trzy ustalenia z danych raportu (najpierw ryzyka)
    let F = [];
    try { const rk = { bad: 0, warn: 1, good: 2 };
      F = verdictItems(r).filter(i => HOME_KEYS.includes(i.k) && i.st in rk).sort((a, b) => rk[a.st] - rk[b.st] || HOME_KEYS.indexOf(a.k) - HOME_KEYS.indexOf(b.k)).slice(0, 3); } catch (e) { F = []; }
    const n = STAGES.reduce((a, s) => a + s[1].length, 0);
    return `<a class="loc-card" href="#${id}"><img src="${asset(r, "plot.jpg")}" alt="${esc(t("home.exAlt", { n: locName(id) }))}" width="480" height="480" loading="lazy" onerror="this.onerror=null;this.src='${asset(r, `rgb_${r.last}.jpg`)}'"><div class="b"><span class="t">${esc(locName(id))}</span><span class="k">${esc(locKind(id))}</span><span class="loc-arrow" aria-hidden="true">↗</span></div>` +
      (F.length ? `<ul class="loc-f">${F.map(i => `<li class="${i.st}"><span class="dot" aria-hidden="true"></span><span class="nm">${esc(t("vd.k." + i.k))}</span><span class="st">${esc(t("vd.s." + i.st))}</span></li>`).join("")}</ul><span class="loc-more">${esc(t("home.exMore", { n }))}</span>` : "") + `</a>`;
  }).join("");
  reveal(el.querySelectorAll(".loc-card"));
}
function bindCompare(el) {
  const set = p => { p = Math.max(0, Math.min(100, p)); el.style.setProperty("--split", p + "%"); el.setAttribute("aria-valuenow", Math.round(p)); };
  let drag = false;
  const at = e => { const b = el.getBoundingClientRect(); set((e.clientX - b.left) / b.width * 100); };
  el.addEventListener("pointerdown", e => { drag = true; el.setPointerCapture(e.pointerId); at(e); });
  el.addEventListener("pointermove", e => { if (drag) at(e); });
  el.addEventListener("lostpointercapture", () => drag = false);
  el.addEventListener("pointercancel", () => drag = false);
  el.addEventListener("keydown", e => { const v = +el.getAttribute("aria-valuenow"); if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) { e.preventDefault(); set(e.key === "Home" ? 0 : e.key === "End" ? 100 : v + (e.key === "ArrowLeft" ? -5 : 5)); } });
}

// ---------- palety ----------
// klasy ESA WorldCover w stonowanej palecie (kolejność i znaczenie jak w oryginale, bez czystej czerwieni i żółci)
const WCC = { 10: "#2E7D4F", 20: "#8FA845", 30: "#D4C65E", 40: "#CF97CC", 50: "#CC4E3C", 60: "#B3A999", 70: "#E9EEF2", 80: "#2F6FDB", 90: "#3AA39D", 95: "#1F9E74", 100: "#E2D4A2" };
const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
function ramp(stops) {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) { const x = i / 255; let k = 0; while (k < stops.length - 2 && x > stops[k + 1][0]) k++;
    const [t0, c0, a0] = stops[k], [t1, c1, a1] = stops[k + 1]; const u = Math.max(0, Math.min(1, (x - t0) / ((t1 - t0) || 1)));
    const A = hex(c0), B = hex(c1); for (let j = 0; j < 3; j++) lut[i * 4 + j] = A[j] + (B[j] - A[j]) * u; lut[i * 4 + 3] = 255 * (a0 + (a1 - a0) * u); }
  return lut;
}
const LUT = {
  ndvi: ramp([[0, "#2A3140", 1], [0.45, "#6B6A72", 1], [0.5, "#A88B66", 1], [0.6, "#D9C77F", 1], [0.68, "#A9C46A", 1], [0.78, "#4E9A48", 1], [0.9, "#1A5C2C", 1], [1, "#0B3A1A", 1]]),
  heat: ramp([[0, "#FFE08A", 0], [0.25, "#FFE08A", 0], [0.4, "#FFC94D", 0.55], [0.6, "#F77F00", 0.78], [0.8, "#D62828", 0.88], [1, "#6A040F", 0.95]]),
  flood: ramp([[0, "#7CC6FF", 0], [0.06, "#7CC6FF", 0], [0.2, "#7CC6FF", 0.55], [0.55, "#2F6BFF", 0.8], [1, "#3A1FB8", 0.92]]),
  water: ramp([[0, "#BFE6FF", 0], [0.004, "#BFE6FF", 0.5], [0.3, "#5AA9F0", 0.8], [1, "#0A3FC4", 0.95]]),
  lst: ramp([[0, "#2C4BA0", 1], [0.2, "#4A8BC4", 1], [0.4, "#A6D6E0", 1], [0.52, "#FFF3B0", 1], [0.68, "#FDB863", 1], [0.84, "#EE6A3C", 1], [1, "#A3122A", 1]]),
  relief: ramp([[0, "#2F5D3A", 1], [0.25, "#6E9A55", 1], [0.5, "#C8B77A", 1], [0.75, "#B08A62", 1], [1, "#F2EEE6", 1]]),
};
const LAYERS = [
  { id: "aerial", sw: "linear-gradient(135deg,#8a8f7a,#d8d2bd)" },
  { id: "rgb", sw: "linear-gradient(135deg,#5b7a4a,#b9a27f)", time: true },
  { id: "ndvi", sw: "linear-gradient(90deg,#A88B66,#D9C77F,#4E9A48,#1A5C2C)", time: true, more: true },
  { id: "change", sw: "linear-gradient(90deg,#FF4D3D,#3FD6C2)" },
  { id: "landcover", sw: "linear-gradient(90deg,#006400,#FFFF4C,#FA0000,#0064C8)", more: true },
  { id: "flood", sw: "linear-gradient(90deg,#7CC6FF,#3A1FB8)", more: true },
  { id: "water", sw: "linear-gradient(90deg,#BFE6FF,#0A3FC4)", more: true },
  { id: "heat", sw: "linear-gradient(90deg,#FFC94D,#D62828)" },
  { id: "relief", sw: "linear-gradient(90deg,#2F5D3A,#C8B77A,#F2EEE6)" },
  { id: "mpzp", sw: "linear-gradient(135deg,#F4D35E,#E76F51 55%,#7FB069)" },
  { id: "slide", sw: "linear-gradient(135deg,#E63946 0 45%,#FFB703 45%)", more: true },
  { id: "media", sw: "linear-gradient(90deg,#2F6BFF 0 33%,#E63946 33% 66%,#F2B705 66%)" },
  { id: "osm", sw: "linear-gradient(135deg,#FF4D3D 0 30%,#3B4252 30% 45%,#FFA62B 45% 60%,#3B4252 60%)", more: true },
  { id: "view", sw: "conic-gradient(from 150deg at 50% 100%,#58A6FF 0 60deg,#3B4252 60deg)" },
  { id: "sun", sw: "linear-gradient(135deg,#FFC94D 0 50%,#1F2A48 50%)" },
  { id: "noise", sw: "linear-gradient(90deg,#E63946 0 30%,#FFA62B 30% 65%,#3B4252 65%)" },
  { id: "permits", sw: "radial-gradient(circle at 35% 40%,#2F9E6E 0 22%,transparent 24%),radial-gradient(circle at 70% 65%,#E8590C 0 22%,transparent 24%),#3B4252" },
];
const EVENT_LAYER = { id: "event", event: true };
const ISOK_LAYER = { id: "isok", sw: "linear-gradient(90deg,#9ED8F5,#1F4FD1)" };
const layerDef = id => id === "isok" ? ISOK_LAYER : id === "event" ? EVENT_LAYER : LAYERS.find(l => l.id === id);

// ---------- demo ----------
let mapReady = false, cv, ctx, dpr = 1, size = 600, sizeH = 600, comp = {}, playing = null, hover = null;
function renderChips() {
  if (!$("loc-chips")) return;
  $("loc-chips").innerHTML = LOCS.map(id => `<button class="chip" data-loc="${id}" aria-pressed="${state.loc === id}"><span class="dot" style="background:${gradeColor(R[id].scores.total)}"></span>${esc(locName(id))}</button>`).join("");
}
function initDemo() {
  mapReady = true; cv = $("cv"); ctx = cv.getContext("2d");
  renderChips();
  $("loc-chips")?.addEventListener("click", e => { const b = e.target.closest("[data-loc]"); if (b) location.hash = b.dataset.loc; });
  bindSearch($("q"), $("sugg")); applyIntent(); bindMap(); bindDynamic(); initGL();
  new ResizeObserver(resizeMap).observe($("stage"));
  const h = location.hash.slice(1);
  const saved = ls.get("landsight.loc");
  if (/^r-\d{5,6}-\d{5,6}$/.test(h)) { selectLoc(state.loc, true); openDynamic(h); }
  else if (SHARE_RE.test(h)) { selectLoc(state.loc, true); openShared(h); }
  else selectLoc(LOCS.includes(h) ? h : (LOCS.includes(saved) ? saved : state.loc), true);
}
function resizeMap() {
  if (!cv) return; const st = $("stage"), b = { width: st.clientWidth, height: st.clientHeight }; if (!b.width) return;   // bez transform animacji wejścia (getBoundingClientRect je wlicza)
  dpr = Math.min(window.devicePixelRatio || 1, 2); size = b.width; sizeH = b.height || b.width; cv.width = Math.round(size * dpr); cv.height = Math.round(sizeH * dpr); glResize(); draw();   // w trybie „Eksploruj” kadr nie jest kwadratem
}
async function selectLoc(id, force) {
  if (!R[id]) return; if (!force && state.loc === id && mapReady && comp.id === id) return;
  if (state.loc !== id) { state.layer = "aerial"; if (state.t3) set3d(false); setExplore(false); setPick(false); }   // nowe miejsce zawsze zaczyna od zdjęcia lotniczego (i mapy 2D)
  state.loc = id; if (!isDyn(id)) ls.set("landsight.loc", id); const r = R[id];
  if (!mapReady) return;
  state.yi = r.years.length - 1; { const pc = plotCam(r); state.zoom = Math.min(6, pc.f); state.cx = pc.gx; state.cy = pc.gy; } stopPlay(); if (GL && GL.ready) { glSetLoc(r); glFlyIn(); }
  if (state.layer === "event" && !r.event) state.layer = "rgb";
  document.querySelectorAll("#loc-chips .chip").forEach(c => c.setAttribute("aria-pressed", c.dataset.loc === id));
  assemble(); renderReport(r); renderLayers(r); if (!GL) loadAerial(r, 1024); loadMpzp(r); loadPog(r); loadEgib(r); loadRoad(r); loadSlope(r); loadPermits(r); lazyLst(r); loadClimate(r); loadAir(r); loadView(r); loadSlide(r); loadOsm(r); loadSun(r); loadPriv(r); if (window.proj4) loadAerTime(r); renderMedia(r); if (!/^#r-/.test(location.hash) || location.hash === "#" + id) loadMedia(r);
  if (API) setTimeout(() => { if (state.loc === id) (T3MOD = T3MOD || import("./terrain3d.js")).then(m => m.warmTerrain(r), () => { T3MOD = null; }); }, 4000);   // LiDAR do widoku 3D z wyprzedzeniem, gdy reszta raportu już się wczytuje   // przy linku do raportu demo w tle nie odpytuje powiatów; zdjęcie lotnicze zamawiamy od razu, równolegle z warstwami
  $("loading").hidden = false; mapPoster(r); comp = { id };
  const grays = ["landcover", "water", "dem", "flood", "heat", "change"].concat(r.event ? ["event"] : [], r.isok ? ["isok_haz", "isok_hist"] : []);
  const gl = n => loadGray(AK(r, n), asset(r, n)), il = n => loadImg(AK(r, n), asset(r, n));
  renderMark(r); gl("dem.png").then(() => renderMark(r), () => {});   // znak działki: stary znika od razu, nowy, gdy dojdzie sam model terenu
  // najpierw pierwszy i ostatni rok (mapa, porównanie, PDF), pozostałe lata dla suwaka czasu w tle
  const yrs = y => Promise.all(y.flatMap(o => [gl(`ndvi_${o.year}.png`), il(`rgb_${o.year}.jpg`)]));
  const [g] = await Promise.all([
    Promise.all(grays.map(n => gl(n + ".png"))),
    yrs([r.years[0], r.years[r.years.length - 1]]),
    r.event ? il("rgb_event.jpg") : null,
    r.event && r.layers && r.layers["rgb_event_pre.jpg"] ? il("rgb_event_pre.jpg") : null,
  ]);
  if (state.loc !== id) return;
  grays.forEach((n, i) => comp[n] = g[i]);
  // pozostałe lata (~1 MB) dopiero, gdy są potrzebne: warstwa Satelita/NDVI albo suwak lat (domyślna warstwa to zdjęcie lotnicze)
  YRS[id] = () => { YRS[id] = null; yrs(r.years.slice(1, -1)).then(() => { if (state.loc === id) { draw(); updateReadout(hover); } }, () => {}); };
  comp.hill = hillshade(comp.dem, r);
  if (isDyn(id) && !(r.isok && r.parcel !== undefined)) ensureGov(r).then(async ok => {
    if (!ok || state.loc !== id) return;
    await Promise.all(["isok_haz", "isok_hist"].map(async nm => { comp[nm] = await loadGray(AK(r, nm + ".png"), asset(r, nm + ".png")); }));
    renderReport(r); renderLayers(r); draw();
  });
  loadLabels(r);
  $("loading").hidden = true; resizeMap(); updateReadout(null);
}
// widok terenu 3D (terrain3d.js z three.js, wczytywane dopiero przy pierwszym włączeniu) zamiast mapy 2D w tej samej sekcji;
// wybór warstwy 2D albo innego adresu go zamyka; przy zmianie języka budowany od nowa
let T3 = null, T3MOD = null;
async function set3d(on) {
  state.t3 = on; const r = R[state.loc];
  $("layers").closest(".map").classList.toggle("is3d", on);
  document.querySelectorAll("#layers [data-t3d]").forEach(b => b.setAttribute("aria-pressed", on));
  if (T3 && (!on || T3.id !== state.loc || T3.lang !== LANG)) { T3.ctl.destroy(); T3 = null; }
  if (!on) { resizeMap(); return; }
  if (T3 || !r) return;
  let mod;
  try { T3MOD = T3MOD || import("./terrain3d.js"); mod = await T3MOD; }
  catch (e) { console.error(e); T3MOD = null; set3d(false); return; }
  if (!state.t3 || state.loc !== r.id || T3) return;
  T3 = { id: r.id, lang: LANG, ctl: mod.mount($("t3d"), r, t3Opts()) };
}
const t3Opts = () => ({ t, fmt: (v, d = 0) => fmt(v, d), asset, api: API, embed: true });
// obraz 3D do PDF: z otwartego widoku (tak, jak go ustawiono), a bez niego z niewidocznego widoku w kadrze domyślnym;
// czeka do ~12 s na zdjęcie lotnicze i LiDAR, bez WebGL2 albo po błędzie PDF powstaje bez tej sekcji
async function t3Snapshot(r) {
  if (!document.createElement("canvas").getContext("webgl2")) return null;
  if (T3 && T3.id === r.id) return T3.ctl.snapshot(1600, 1000, { wait: 12000 });
  T3MOD = T3MOD || import("./terrain3d.js");
  const mod = await T3MOD;
  if (T3) return null;                     // w międzyczasie otwarto widok innego adresu: jeden widok 3D naraz
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-12000px;top:0;width:900px;pointer-events:none"; host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const ctl = mod.mount(host, r, { ...t3Opts(), scope: "plot" });   // w PDF zbliżenie działki (LiDAR 1 m); bez API mount zostaje przy całym obszarze
  try { return await ctl.snapshot(1600, 1000, { wait: 12000, reset: true }); }
  finally { ctl.destroy(); host.remove(); }
}
// warstwy: kilka głównych jako zakładki, reszta w menu „Więcej warstw” pogrupowana tematycznie
const LY_MAIN = ["aerial", "rgb", "event", "isok", "mpzp"];
const LY_GROUPS = [["risk", ["flood", "water", "slide", "noise", "heat"]], ["near", ["permits", "media", "osm", "view", "sun", "change"]], ["land", ["relief", "landcover", "ndvi"]]];
const EVENT_SW = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 8c1.5-1.4 3-1.4 4.5 0S8.5 9.4 11 8M1 5c1.5-1.4 3-1.4 4.5 0S8.5 6.4 11 5" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>';
const lySw = l => l.event ? EVENT_SW : `<span class="sw" style="background:${l.sw}"></span>`;
function renderLayers(r) {
  const L = LAYERS.filter(l => API || (l.id !== "media" && l.id !== "osm" && l.id !== "sun" && l.id !== "noise")); if (r.event) L.splice(1, 0, EVENT_LAYER);
  if (r.isok) L.splice(r.event ? 2 : 1, 0, ISOK_LAYER);
  const has = id => L.some(l => l.id === id), main = LY_MAIN.filter(has).map(layerDef);
  const groups = LY_GROUPS.map(([g, ids]) => [g, ids.filter(has).map(layerDef)]).filter(([, a]) => a.length);
  $("layers").innerHTML = `<div class="lyr-seg">` + main.map(l => `<button class="lyr${l.event ? " event" : ""}" data-layer="${l.id}" aria-pressed="${state.layer === l.id}">${lySw(l)}${esc(t("ly." + l.id))}</button>`).join("") + `</div>` +
    `<div class="lyr-dd"><button class="lyr lyr-menu" data-more="1" aria-haspopup="true" aria-expanded="${!!state.moreLayers}"></button>` +
    `<div class="lyr-pop" role="menu"${state.moreLayers ? "" : " hidden"}>` + groups.map(([g, a]) => `<div class="lyr-g"><p>${esc(t("lyg." + g))}</p>` +
      a.map(l => `<button class="lyr-i" role="menuitemradio" data-layer="${l.id}" aria-pressed="${state.layer === l.id}" aria-checked="${state.layer === l.id}">${lySw(l)}<span>${esc(t("ly." + l.id))}</span></button>`).join("") + `</div>`).join("") + `</div></div>` +
    `<button class="lyr lyr-3d" data-t3d="1" aria-pressed="${!!state.t3}" title="${esc(t("ly.3dLabel"))}" aria-label="${esc(t("ly.3dLabel"))}">${esc(t("ly.3d"))}</button>` +
    `<button class="lyr lyr-xpl" data-xpl="1" aria-pressed="${XPL.on}" title="${esc(t("xpl.btn"))}" aria-label="${esc(t("xpl.btn"))}">${XPL_IC}</button>`;
  setLayer(state.layer);
}
// przycisk menu pokazuje nazwę wybranej warstwy z menu (albo „Więcej warstw”)
function syncLayerMenu() {
  const mb = document.querySelector("#layers .lyr-menu"); if (!mb) return;
  const inMenu = !LY_MAIN.includes(state.layer) && document.querySelector(`#layers .lyr-pop [data-layer="${state.layer}"]`), l = inMenu && layerDef(state.layer);
  mb.innerHTML = (l ? `${lySw(l)}${esc(t("ly." + l.id))}` : esc(t("ly.menu"))) + '<svg class="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>';
  mb.setAttribute("aria-pressed", !!l); mb.setAttribute("aria-expanded", !!state.moreLayers);
  const pop = document.querySelector("#layers .lyr-pop"); if (pop) { pop.hidden = !state.moreLayers; if (!pop.hidden) placeLayerMenu(pop); }
}
function placeLayerMenu(pop) {                   // menu od lewej krawędzi przycisku, dosunięte tak, by całe mieściło się w oknie (16 px marginesu)
  pop.style.left = "0px"; const d = pop.parentElement.getBoundingClientRect(), w = pop.offsetWidth, vw = document.documentElement.clientWidth;
  const x = Math.max(16, Math.min(d.left, vw - 16 - w)); pop.style.left = Math.round(x - d.left) + "px";
}
addEventListener("resize", () => { const pop = document.querySelector("#layers .lyr-pop"); if (pop && !pop.hidden) placeLayerMenu(pop); });
function setLayer(id) {
  if (id === "media" && state.layer !== "media" && R[state.loc] && state.zoom < 8) { const r0 = R[state.loc]; zoomTo(r0.pin[0] * r0.px, r0.pin[1] * r0.px, 10, true); }   // okno sieci ma tylko 200 m
  if (id === "sun" && state.layer !== "sun" && R[state.loc] && state.zoom < 4) { const r0 = R[state.loc]; zoomTo(r0.pin[0] * r0.px, r0.pin[1] * r0.px, 6, true); }   // cienie liczymy w oknie 400 × 400 m
  if (!GLON() && id !== "media" && state.zoom > 6) state.zoom = 6;   // większe przybliżenie tylko dla okna sieci
  state.layer = id;
  document.querySelectorAll("#layers [data-layer]").forEach(b => { b.setAttribute("aria-pressed", b.dataset.layer === id); if (b.classList.contains("lyr-i")) b.setAttribute("aria-checked", b.dataset.layer === id); });
  syncLayerMenu();
  const r0 = R[state.loc];
  if (id !== "aerial" && r0 && AERT[r0.id] && AERT[r0.id].i !== AERT[r0.id].list.length - 1) { AERT[r0.id].i = AERT[r0.id].list.length - 1; glAerYear(r0); }   // inne warstwy leżą na bieżącym zdjęciu
  if (id === "sun" && r0) loadSun(r0);
  $("sun-dw").hidden = id !== "sun";
  const timed = !!layerDef(id).time || !!aerT(r0) || !!shT(r0), cmpOK = !!layerDef(id).time || id === "event" || !!aerT(r0);
  syncSlider();
  $("play").disabled = !timed; $("year").disabled = !timed; $("play").style.opacity = timed ? 1 : .35; $("year").parentElement.style.opacity = timed ? 1 : .35;
  $("cmp").disabled = !cmpOK; $("cmp").parentElement.style.opacity = cmpOK ? 1 : .35;
  if (!cmpOK) { $("cmp").checked = false; state.cmp = false; }
  const r = R[state.loc];
  $("layer-note").textContent = id === "event" && r.event ? t("ln.event", { d: dateFmt(r.event.date), p: evPre(r) }) : t("ln." + id); renderLegend(id); draw();
  if (XPL.on) document.querySelectorAll("#xpl-list [data-xgo]").forEach(b => b.setAttribute("aria-pressed", b.dataset.xgo === id && !state.t3));
}
function renderLegend(id) {
  const g = (lut, a = 0, b = 255) => { const s = []; for (let i = a; i <= b; i += (b - a) / 8) { const k = Math.round(i) * 4; s.push(`rgb(${LUT[lut][k]},${LUT[lut][k + 1]},${LUT[lut][k + 2]})`); } return `linear-gradient(90deg,${s.join(",")})`; };
  const r = R[state.loc]; let h = "";
  const cls = (c, txt) => `<span class="cls"><i style="background:${c}"></i>${esc(txt)}</span>`;
  if (id === "isok") h = `<span class="cls"><i style="background:#9ED8F5"></i>${esc(t("lg.isokHaz"))}</span><span class="cls"><i style="background:#1F4FD1"></i>${esc(t("lg.isokHist"))}${r.isok && histDate(r.isok) ? " (" + esc(histDate(r.isok)) + ")" : ""}</span><span class="cls"><i style="background:#FFD60A"></i>${esc(t("lg.parcel"))}</span>`;
  else if (id === "rgb") h = `<span class="mono">${esc(t("lg.scene", { s: r.years[state.yi].scene }))}</span>`;
  else if (id === "aerial") h = `<span>${esc(t("lg.aerial"))}</span>`;
  else if (id === "noise" && OSM[r.id] && OSM[r.id].off && OSM[r.id].off.polys.length) h = [55, 60, 65, 70, 75].map(l => cls(NZ_COL[l], nzRange(l) + " dB")).join("") + `<span>${esc(t("lg.nzMap"))}</span>`;
  else if (id === "noise") h = cls("#E63946", t("lg.nz65")) + cls("#FFA62B", t("lg.nz55")) + cls("#C77DFF", t("nz.k.runway")) + `<span>${esc(t("lg.nzNote"))}</span>`;
  else if (id === "sun") { const st = SUNS[r.id], S = shT(r), e = S && S.list[S.i];
    h = cls("rgba(12,18,44,.75)", t("lg.shade")) + cls("#FFC94D", t("lg.sunDir")) + (e ? `<span>${esc(t(e.alt <= 0.5 ? "lg.pinNight" : shLit(st, e) ? "lg.pinSun" : "lg.pinShade"))}</span>` : ""); }
  else if (id === "ndvi") h = `<span>${fmt(0)}</span><span class="ramp" style="background:${g("ndvi", 128, 255)}"></span><span>${fmt(0.9)} NDVI</span>`;
  else if (id === "change") h = cls("#FF4D3D", t("lg.loss")) + cls("#3FD6C2", t("lg.gain")) + `<span class="mono">${r.first} → ${r.last}</span>`;
  else if (id === "landcover") h = Object.values(r.landcover).sort((a, b) => b.aoi - a.aoi).map(v => cls(WCC[v.code], wcName(v.code))).join("");
  else if (id === "flood") h = `<span>${t("lg.low")}</span><span class="ramp" style="background:${g("flood", 40, 255)}"></span><span>${t("lg.highExp")}</span>` + cls("#0B2A6B", t("lg.perm"));
  else if (id === "water") h = `<span>${t("lg.rare")}</span><span class="ramp" style="background:${g("water", 2, 255)}"></span><span>${t("lg.always")}</span>`;
  else if (id === "heat") { const L = LST[r.id]; h = L && L.ok ? `<span class="mono">${esc(degC(L.lo, 0))}</span><span class="ramp" style="background:${g("lst")}"></span><span class="mono">${esc(degC(L.hi, 0))}</span><span>${esc(t("lg.lst", { n: L.scenes.length }))}</span>`
    : `<span>${t("lg.cool")}</span><span class="ramp" style="background:${g("heat", 90, 255)}"></span><span>${t("lg.hot")}</span>`; }
  else if (id === "relief") h = `<span class="mono">${fmt0(r.dem.min)} m</span><span class="ramp" style="background:${g("relief")}"></span><span class="mono">${fmt0(r.dem.max)} ${t("ro.asl")}</span>`;
  else if (id === "permits") { const P = PERMITS[r.id]; h = PM_GROUPS.map(g => cls(g[1], t("pm.g." + g[0]))).join("") + (P && P.items ? `<span class="mono">${esc(t("pm.legendSrc", { d: P.d ? dateFmt(P.d) : "—" }))}</span>` : ""); }
  else if (id === "slide") { const st = SLIDE[r.id]; h = cls("#E63946", t("lg.slideEv")) + cls("#FFB703", t("lg.slideHz")) + (st && st.ok ? `<span class="mono">${esc(t("lg.slideN", { a: st.nEv, b: st.nHz }))}</span>` : st && st.failed ? `<span>${esc(t("vd.slideNa"))}</span>` : ""); }
  else if (id === "view") { const st = VIEW[r.id]; h = st && st.ok && st.main ? cls("#58A6FF", t("lg.vwSector")) + cls("#D6336C", t("lg.vwFull")) + cls("#E8590C", t("lg.vwPart")) + `<span>${esc(t("lg.vwEye", { e: fmt(st.eye, 1) }))}</span>` : `<span>${esc(t(st && st.busy ? "vw.wait" : st && st.ok ? "vw.noneVisible" : st && st.none ? "vw.noneRange" : "vw.wait"))}</span>`; }
  else if (id === "osm") { const st = OSM[r.id]; h = ["hv", "mv", "lv"].map(k => cls(OSM_COL[k], t("osm.v." + k))).join("") + cls("#58A6FF", t("lg.osmStop")) + cls("#F2F4F8", t("lg.osmPoi")) + (st && st.busy ? `<span>${esc(t("osm.wait"))}</span>` : st && !st.ok ? `<span>${esc(t("osm.error"))}</span>` : ""); }
  else if (id === "media") { const st = MEDIA[r.id]; h = MD_KEYS.map(k => cls(MD_COL[k], t("md.n." + k))).join("") + `<span class="mono">${esc(st && st.busy ? t("md.wait") : st && !st.ok ? t("vd.mdNa") : st && st.empty ? t("lg.mdEmpty") : t("lg.md"))}</span>`; }
  else if (id === "mpzp") { const st = MPT[r.id]; h = `<span>${esc(t(st && st.empty ? "lg.mpzpEmpty" : "lg.mpzp"))}</span>`; }
  else if (id === "event") h = cls("#5BC8F5", t("lg.eventHa", { ha: fmt(r.event.ha) })) + `<span class="mono">${esc(r.event.scene)}</span>`;
  $("legend").innerHTML = h;
}

// kompozycje warstw (N × N) z pamięcią podręczną
const cache = new Map();
function hillshade(dem, r) {
  const n = r.px, out = new Float32Array(n * n), k = (r.dem.max - r.dem.min) / 255, az = 315 * Math.PI / 180, alt = 45 * Math.PI / 180;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const xl = Math.max(0, x - 1), xr = Math.min(n - 1, x + 1), yu = Math.max(0, y - 1), yd = Math.min(n - 1, y + 1);
    const dzdx = (dem[y * n + xr] - dem[y * n + xl]) * k / ((xr - xl) * 10) * 3, dzdy = (dem[yd * n + x] - dem[yu * n + x]) * k / ((yd - yu) * 10) * 3;
    const slope = Math.atan(Math.hypot(dzdx, dzdy)), aspect = Math.atan2(dzdy, -dzdx);
    out[y * n + x] = Math.max(0, Math.cos(alt) * Math.cos(slope) + Math.sin(alt) * Math.sin(slope) * Math.cos(az - aspect));
  }
  return out;
}
function sharpen(img, n, amount = 0.55) {     // delikatna maska wyostrzająca dla 10-metrowych zdjęć Sentinel-2
  const c = canvasN(n), x = c.getContext("2d"); x.drawImage(img, 0, 0, n, n);
  const d = x.getImageData(0, 0, n, n), p = d.data, src = new Uint8ClampedArray(p);
  for (let yy = 1; yy < n - 1; yy++) for (let xx = 1; xx < n - 1; xx++) for (let ch = 0; ch < 3; ch++) {
    const k = (yy * n + xx) * 4 + ch;
    const blur = (src[k - 4] + src[k + 4] + src[k - n * 4] + src[k + n * 4] + 4 * src[k]) / 8;
    p[k] = src[k] + amount * (src[k] - blur);
  }
  x.putImageData(d, 0, 0); return c;
}
const canvasN = n => { const c = document.createElement("canvas"); c.width = n; c.height = n; return c; };
function tinted(img, n, sat, bri) {
  const c = canvasN(n), x = c.getContext("2d"); x.drawImage(img, 0, 0, n, n);
  const d = x.getImageData(0, 0, n, n), p = d.data;
  for (let i = 0; i < p.length; i += 4) { const l = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2]; for (let j = 0; j < 3; j++) p[i + j] = (l + (p[i + j] - l) * sat) * bri; }
  x.putImageData(d, 0, 0); return c;
}
// ---------- ostre warstwy ----------
// dane 10 m rysujemy na siatce 2,5 m (gładkie krawędzie zamiast kwadratów i rozmycia) i kładziemy na zdjęciu lotniczym 25 cm;
// mapy ISOK pobieramy jako 2048 px z WMS Wód Polskich, a rzeźbę terenu jako LiDAR ~3 m; bez nich zostaje wersja 10 m
const UP = 4, UPS = new WeakMap();
const vote = (c, a, b, d, e, wa, wb, wd, we) => (a === c ? wa : 0) + (b === c ? wb : 0) + (d === c ? wd : 0) + (e === c ? we : 0);
function upsample(a, n, cls = false) {           // dwuliniowo (wartości) albo większością wag (klasy pokrycia terenu)
  const hit = UPS.get(a); if (hit) return hit;
  const N = n * UP, out = new a.constructor(N * N), round = !(a instanceof Float32Array);
  const i0 = new Int32Array(N), i1 = new Int32Array(N), w = new Float32Array(N);
  for (let X = 0; X < N; X++) { const f = Math.min(n - 1, Math.max(0, (X + 0.5) / UP - 0.5)); i0[X] = Math.floor(f); i1[X] = Math.min(n - 1, i0[X] + 1); w[X] = f - i0[X]; }
  for (let Y = 0; Y < N; Y++) {
    const r0 = i0[Y] * n, r1 = i1[Y] * n, wy = w[Y], o = Y * N;
    for (let X = 0; X < N; X++) {
      const wx = w[X], a00 = a[r0 + i0[X]], a01 = a[r0 + i1[X]], a10 = a[r1 + i0[X]], a11 = a[r1 + i1[X]];
      if (cls) {
        if (a00 === a01 && a00 === a10 && a00 === a11) { out[o + X] = a00; continue; }
        const w00 = (1 - wx) * (1 - wy), w01 = wx * (1 - wy), w10 = (1 - wx) * wy, w11 = wx * wy;
        let best = a00, bw = vote(a00, a00, a01, a10, a11, w00, w01, w10, w11);
        for (const c of [a01, a10, a11]) { const v = vote(c, a00, a01, a10, a11, w00, w01, w10, w11); if (v > bw) { bw = v; best = c; } }
        out[o + X] = best;
      } else { const v = (a00 * (1 - wx) + a01 * wx) * (1 - wy) + (a10 * (1 - wx) + a11 * wx) * wy; out[o + X] = round ? Math.round(v) : v; }
    }
  }
  UPS.set(a, out); return out;
}
function upscaleRGB(src, n, k = 3) {             // dwusześcienne powiększenie (Catmull-Rom) zdjęć Sentinel-2: ostrzej niż skalowanie przeglądarki
  // wagi i indeksy w tablicach typowanych (dawniej tablica par na każdy piksel: na tanim telefonie ~2 s dla 1200 × 1200 px)
  const x0 = src.getContext("2d").getImageData(0, 0, n, n).data, N = n * k, tmp = new Float32Array(N * n * 3), out = new ImageData(N, N), p = out.data;
  const cr = t => { const a = Math.abs(t); return a <= 1 ? 1.5 * a ** 3 - 2.5 * a ** 2 + 1 : a < 2 ? -0.5 * a ** 3 + 2.5 * a ** 2 - 4 * a + 2 : 0; };
  const ti = new Int32Array(N * 4), tw = new Float64Array(N * 4);
  for (let X = 0; X < N; X++) { const f = (X + 0.5) / k - 0.5, b = Math.floor(f); for (let j = 0; j < 4; j++) { ti[X * 4 + j] = Math.min(n - 1, Math.max(0, b + j - 1)); tw[X * 4 + j] = cr(f - (b + j - 1)); } }
  for (let y = 0; y < n; y++) { const row = y * n;
    for (let X = 0; X < N; X++) { const a = X * 4, i0 = (row + ti[a]) * 4, i1 = (row + ti[a + 1]) * 4, i2 = (row + ti[a + 2]) * 4, i3 = (row + ti[a + 3]) * 4, w0 = tw[a], w1 = tw[a + 1], w2 = tw[a + 2], w3 = tw[a + 3], o = (y * N + X) * 3;
      for (let ch = 0; ch < 3; ch++) tmp[o + ch] = x0[i0 + ch] * w0 + x0[i1 + ch] * w1 + x0[i2 + ch] * w2 + x0[i3 + ch] * w3; } }
  for (let Y = 0; Y < N; Y++) { const a = Y * 4, r0 = ti[a] * N, r1 = ti[a + 1] * N, r2 = ti[a + 2] * N, r3 = ti[a + 3] * N, w0 = tw[a], w1 = tw[a + 1], w2 = tw[a + 2], w3 = tw[a + 3];
    for (let X = 0; X < N; X++) { const o = (Y * N + X) * 4, q0 = (r0 + X) * 3, q1 = (r1 + X) * 3, q2 = (r2 + X) * 3, q3 = (r3 + X) * 3;
      for (let ch = 0; ch < 3; ch++) { const v = tmp[q0 + ch] * w0 + tmp[q1 + ch] * w1 + tmp[q2 + ch] * w2 + tmp[q3 + ch] * w3; p[o + ch] = v < 0 ? 0 : v > 255 ? 255 : v; }
      p[o + 3] = 255; } }
  const c = canvasN(N); c.getContext("2d").putImageData(out, 0, 0); return c;
}
const cput = (key, c) => { cache.set(key, c); if (cache.size > 32) cache.delete(cache.keys().next().value); return c; };
const SOFT = new WeakMap();
function soft(a, n) {                            // dwa rozmycia 3×3: dane wody mają 30 m, bez tego po powiększeniu widać schodki
  if (SOFT.has(a)) return SOFT.get(a);
  let src = Float32Array.from(a), dst = new Float32Array(n * n);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let t = 0, c = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(n - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(n - 1, x + 1); i++) { t += src[j * n + i]; c++; }
      dst[y * n + x] = t / c; }
    [src, dst] = [dst, src];
  }
  const out = Uint8Array.from(src, v => Math.round(v)); SOFT.set(a, out); return out;
}
const edge = v => Math.max(0, Math.min(1, (v - 100) / 55));        // miękka krawędź maski 0/255 po powiększeniu
const OVL = { ndvi: [0, 0.7], change: [0.15, 0.62], landcover: [0.3, 0.7], flood: [0.2, 0.6], water: [0.2, 0.55], heat: [0.1, 0.55], isok: [0.25, 0.62] };   // przygaszony podkład: [nasycenie, jasność]
function overlay(layer, yi) {                    // sama warstwa danych (przezroczysta tam, gdzie nic nie ma), 4× gęściej niż dane
  const r = R[state.loc], id = r.id, n = r.px, N = n * UP, hi = layer === "isok" && ISOKHI[id] && ISOKHI[id].ok, lt = layer === "heat" && LST[id] && LST[id].ok;
  const key = `ov|${id}|${layer}|${yi}|${hi ? 1 : 0}|${lt ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);
  const c = canvasN(N), x = c.getContext("2d");
  if (hi) {
    const st = ISOKHI[id], tint = (img, col) => { const tc = canvasN(N), g = tc.getContext("2d"); g.drawImage(img, 0, 0, N, N); g.globalCompositeOperation = "source-in"; g.fillStyle = col; g.fillRect(0, 0, N, N); return tc; };
    x.drawImage(tint(st.haz, "rgba(158,216,245,.5)"), 0, 0); x.drawImage(tint(st.hist, "rgba(31,79,209,.8)"), 0, 0);
    return cput(key, c);
  }
  const img = x.createImageData(N, N), p = img.data, U = a => upsample(a, n);
  const run = (arr, f, cls) => { const u = upsample(arr, n, cls); for (let i = 0; i < u.length; i++) f(u[i], p, i * 4, i); };
  const lut = L => (v, p, k) => { p[k] = L[v * 4]; p[k + 1] = L[v * 4 + 1]; p[k + 2] = L[v * 4 + 2]; p[k + 3] = L[v * 4 + 3]; };
  const mix = (p, k, rgb, a) => { const As = a / 255, Ab = p[k + 3] / 255, Ao = As + Ab * (1 - As); if (!Ao) return;   // kolor nałożony na piksel ("source-over")
    for (let j = 0; j < 3; j++) p[k + j] = (rgb[j] * As + p[k + j] * Ab * (1 - As)) / Ao; p[k + 3] = Ao * 255; };
  switch (layer) {
    case "ndvi": { const L = LUT.ndvi; run(ARRV[`${id}/ndvi_${r.years[yi].year}.png`], (v, p, k) => { p[k] = L[v * 4]; p[k + 1] = L[v * 4 + 1]; p[k + 2] = L[v * 4 + 2]; p[k + 3] = 155; }); break; }
    case "change": run(comp.change, (v, p, k) => {
      const d = (v - 128) / 160; if (d < -0.15) { p[k] = 255; p[k + 1] = 77; p[k + 2] = 61; p[k + 3] = Math.min(255, (-d - 0.1) * 700); }
      else if (d > 0.15) { p[k] = 63; p[k + 1] = 214; p[k + 2] = 194; p[k + 3] = Math.min(230, (d - 0.1) * 600); } }); break;
    case "landcover": run(comp.landcover, (v, p, k) => { const w = WCC[v]; if (!w) return; const h = hex(w); p[k] = h[0]; p[k + 1] = h[1]; p[k + 2] = h[2]; p[k + 3] = 125; }, true); break;
    case "flood": { const w = U(soft(comp.water, n)), lf = lut(LUT.flood); run(comp.flood, (v, p, k, i) => { lf(v, p, k); const e = Math.max(0, Math.min(1, (w[i] - 30) / 20)); if (e > 0) mix(p, k, [11, 42, 107], 235 * e); }); break; }
    case "water": { const lw = lut(LUT.water); run(soft(comp.water, n), (v, p, k) => lw(Math.min(255, Math.round(v * 2.55)), p, k)); break; }
    case "heat": if (lt) { const L = LUT.lst; run(LST[id].u8, (v, p, k) => { p[k] = L[v * 4]; p[k + 1] = L[v * 4 + 1]; p[k + 2] = L[v * 4 + 2]; p[k + 3] = 165; }); break; } else { const lh = lut(LUT.heat); run(comp.heat, (v, p, k) => { lh(v, p, k); p[k + 3] *= 0.78; }); break; }
    case "isok": { const h = U(comp.isok_hist); run(comp.isok_haz, (v, p, k, i) => { const ez = edge(v), eh = edge(h[i]);
      if (ez > 0) { p[k] = 158; p[k + 1] = 216; p[k + 2] = 245; p[k + 3] = 120 * ez; } if (eh > 0) mix(p, k, [31, 79, 209], 200 * eh); }); break; }
    case "event": run(comp.event, (v, p, k) => { const e = edge(v); if (e > 0) { p[k] = 91; p[k + 1] = 200; p[k + 2] = 245; p[k + 3] = 200 * e; } }); break;
  }
  x.putImageData(img, 0, 0); return cput(key, c);
}
function reliefCanvas(r) {                       // rzeźba terenu: LiDAR ~3 m, gdy już przyszedł, inaczej model 10 m wygładzony
  const hi = RELHI[r.id] && RELHI[r.id].c; if (hi) return hi;
  const n = r.px, N = n * UP, c = canvasN(N), x = c.getContext("2d"), img = x.createImageData(N, N), p = img.data, d = upsample(comp.dem, n), h = upsample(comp.hill, n);
  for (let i = 0; i < d.length; i++) { const s = 0.35 + 0.75 * h[i], k = i * 4; for (let j = 0; j < 3; j++) p[k + j] = Math.min(255, LUT.relief[d[i] * 4 + j] * s); p[k + 3] = 255; }
  x.putImageData(img, 0, 0); return c;
}
function composite(layer, yi) {                  // pełny obraz warstwy na podkładzie Sentinel-2 (gdy nie ma zdjęcia lotniczego) i do PDF
  const r = R[state.loc], id = r.id, n = r.px, N = n * UP, hiR = layer === "relief" && RELHI[id] && RELHI[id].c ? 1 : 0, hiI = layer === "isok" && ISOKHI[id] && ISOKHI[id].ok ? 1 : 0;
  const key = `${id}|${layer}|${yi}|${hiR}${hiI}${layer === "heat" && LST[id] && LST[id].ok ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);
  const yr = r.years[yi].year, get = y => IMGS[`${id}/rgb_${y}.jpg`];
  const base = (im, sat, bri) => { const o = canvasN(N), x = o.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(sat == null ? im : tinted(im, n, sat, bri), 0, 0, N, N); return o; };
  let c;
  if (OVL[layer]) { c = base(get(layer === "ndvi" ? yr : r.last), ...OVL[layer]); c.getContext("2d").drawImage(overlay(layer, yi), 0, 0); }
  else switch (layer) {
    case "rgb": case "aerial": {   // od razu skalowanie przeglądarki, ostre powiększenie (upscaleRGB) w wolnej chwili i podmiana w cache
      const sh = sharpen(get(layer === "rgb" ? yr : r.years[r.years.length - 1].year), n), x = (c = canvasN(n * 3)).getContext("2d");
      x.imageSmoothingQuality = "high"; x.drawImage(sh, 0, 0, n * 3, n * 3);
      const lo = c; (window.requestIdleCallback || (f => setTimeout(f, 200)))(() => { if (cache.get(key) !== lo) return; cput(key, upscaleRGB(sh, n)); if (state.loc === id) draw(); }, { timeout: 2000 });
      break; }
    case "relief": c = reliefCanvas(r); break;
    case "event": c = base(get("event")); c.getContext("2d").drawImage(overlay("event", yi), 0, 0); break;
    case "event-pre": c = canvasN(n); c.getContext("2d").drawImage(IMGS[`${id}/rgb_event_pre.jpg`] || get(2024), 0, 0, n, n); break;
  }
  return cput(key, c);
}
// warstwa na mapie: dane na przygaszonym zdjęciu lotniczym (pełna ostrość przy każdym przybliżeniu) albo obraz z composite()
function dim(g, d, ox, oy, W) {
  if (glPaint(g) && !glBad(R[state.loc])) { GL.dim = d; return; }
  g.save(); g.globalCompositeOperation = "saturation"; g.globalAlpha = 1 - d[0]; g.fillStyle = "#808080"; g.fillRect(ox, oy, W, W);
  g.globalCompositeOperation = "multiply"; g.globalAlpha = 1; const b = Math.round(d[1] * 255); g.fillStyle = `rgb(${b},${b},${b})`; g.fillRect(ox, oy, W, W); g.restore();
}
function aerBase(g, k, r, ox, oy, s, W) {          // podkład: zdjęcie lotnicze (w MapLibre: nic do rysowania), a bez niego Sentinel-2
  if (glPaint(g) ? !glBad(r) : (aerBest(r) && drawAerial(r, ox, oy, s, g, k))) return;
  if (glPaint(g)) GL.opaque = true;
  g.drawImage(composite("rgb", r.years.length - 1), ox, oy, W, W);
}
function paintLayer(g, k, r, layer, yi, ox, oy, s) {
  const n = r.px, d = OVL[layer], W = n * s;
  if (layer === "permits") {                       // budowy z rejestru GUNB jako ponumerowane punkty na zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W);
    dim(g, [0.2, 0.62], ox, oy, W); drawPermits(g, r, ox, oy, s); return;
  }
  if (layer === "slide") {                         // osuwiska i tereny zagrożone (SOPO) na przygaszonym zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W);
    dim(g, [0.3, 0.7], ox, oy, W); drawSlide(g, r, ox, oy, s); return;
  }
  if (layer === "view") {                          // widok na góry: klin kierunku i wysokości zasłaniające na zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W);
    dim(g, [0.25, 0.6], ox, oy, W); drawView(g, r, ox, oy, s); return;
  }
  if (layer === "sun") {                           // cienie budynków i drzew w wybranej chwili (NMPT) na przygaszonym zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W); dim(g, [0.6, 0.85], ox, oy, W); drawShade(g, k, r, ox, oy, s); return;
  }
  if (layer === "noise") {                         // szacunkowe izolinie hałasu wokół dróg, kolei i lotnisk na przygaszonym zdjęciu
    aerBase(g, k, r, ox, oy, s, W); dim(g, [0.3, 0.7], ox, oy, W); drawNoise(g, r, ox, oy, s); return;
  }
  if (layer === "osm") {                           // linie energetyczne i usługi z OpenStreetMap na przygaszonym zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W); dim(g, [0.3, 0.7], ox, oy, W); drawOsm(g, r, ox, oy, s); return;
  }
  if (layer === "media") {                         // sieci uzbrojenia w oknie 200 × 200 m na przygaszonym zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W);
    dim(g, [0.3, 0.75], ox, oy, W); drawParcel(r, ox, oy, s, g); drawMedia(g, r, ox, oy, s, k); return;
  }
  if (layer === "mpzp") {                          // rysunek planu gminy na przygaszonym zdjęciu lotniczym
    aerBase(g, k, r, ox, oy, s, W);
    dim(g, [0.35, 0.8], ox, oy, W);
    const st = MPT[r.id]; if (st) { g.save(); g.globalAlpha = 0.82; st.tiles.forEach(tl => drawAffine(g, k, tl.im, tl.c, ox, oy, s)); g.restore(); }
    return;
  }
  if (d && (glPaint(g) ? !glBad(r) : aerBest(r))) {
    aerBase(g, k, r, ox, oy, s, W); dim(g, d, ox, oy, W);
    g.drawImage(overlay(layer, yi), ox, oy, W, W);
  } else if (layer === "aerial" && glPaint(g) && !glBad(r)) {
    // zdjęcie lotnicze pokazuje sam MapLibre
  } else {
    if (glPaint(g)) GL.opaque = true;
    g.drawImage(composite(layer, yi), ox, oy, W, W);
    if (layer === "aerial") drawAerial(r, ox, oy, s, g, k);
  }
}
// mapy zagrożenia powodziowego w 2048 px prosto z WMS Wód Polskich (CORS, ta sama siatka ETRS89/UTM co raport)
const ISOKHI = {};
function loadIsokHi(r) {
  if (!r.isok || ISOKHI[r.id]) return; const st = ISOKHI[r.id] = { busy: true };
  const u = L => `https://wody.isok.gov.pl/wss/INSPIRE/INSPIRE_NZ_HY_WORP_WMS?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${L}&STYLES=&CRS=EPSG:${25800 + r.epsg % 100}&BBOX=${r.bounds.join(",")}&WIDTH=2048&HEIGHT=2048&FORMAT=image/png&TRANSPARENT=TRUE`;
  const ld = src => new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
  Promise.all([ld(u("NZ.HazardArea")), ld(u("NZ.ObservedEvent"))]).then(([h, o]) => { st.haz = h; st.hist = o; st.ok = true; })
    .catch(() => { st.failed = true; }).finally(() => { st.busy = false; if (state.loc === r.id) draw(); });
}
// ---------- plan miejscowy (MPZP): zbiorcza usługa GUGiK (KIMPZP) z WMS-ów gmin ----------
const KIMPZP = "https://mapy.geoportal.gov.pl/wss/ext/KrajowaIntegracjaMiejscowychPlanowZagospodarowaniaPrzestrzennego";
const MPT = {}, MPZP = {};
function loadMpzpMap(r) {                         // rysunek planu: 4 kafle 2048 px (~1:5500; gminy pokazują plany dopiero od ~1:10 000)
  if (MPT[r.id] || !window.proj4) return; const st = MPT[r.id] = { busy: true, tiles: [] };
  const [x0, y0, x1, y1] = aerialGeom(r).bbox, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const quads = [[x0, my, mx, y1], [mx, my, x1, y1], [x0, y0, mx, my], [mx, y0, x1, my]];
  Promise.all(quads.map(bb => new Promise(res => {
    const im = new Image(); im.crossOrigin = "anonymous"; im.onload = () => res({ im, c: mercPx(r, bb) }); im.onerror = () => res(null);
    im.src = `${KIMPZP}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=raster,wektor-str&STYLES=&CRS=EPSG:3857&BBOX=${bb.map(v => v.toFixed(1)).join(",")}&WIDTH=2048&HEIGHT=2048&FORMAT=image/png&TRANSPARENT=TRUE`;
  }))).then(ts => {
    st.tiles = ts.filter(Boolean); st.busy = false;
    const c = canvasN(64), x = c.getContext("2d", { willReadFrequently: true }); st.empty = true;
    for (const tl of st.tiles) { x.clearRect(0, 0, 64, 64); x.drawImage(tl.im, 0, 0, 64, 64); try { const d = x.getImageData(0, 0, 64, 64).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) { st.empty = false; break; } } catch (e) { st.empty = false; } }
    if (state.loc === r.id) { if (state.layer === "mpzp") renderLegend("mpzp"); draw(); }
  });
}
function pinLonLat(r) {
  const crs = "EPSG:" + r.epsg; if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
  const [b0, b1, b2, b3] = r.bounds; return proj4(crs, "EPSG:4326", [b0 + r.pin[0] * (b2 - b0), b3 - r.pin[1] * (b3 - b1)]);
}
async function loadMpzp(r) {                      // przeznaczenie terenu pod pinezką (przez Workera: formaty gmin ujednolicone w /api/mpzp)
  if (!API || !window.proj4 || MPZP[r.id] !== undefined) return renderMpzp(r);
  MPZP[r.id] = null; renderMpzp(r);
  const [lon, lat] = pinLonLat(r);
  try { const res = await fetch(`api/mpzp?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`); MPZP[r.id] = res.ok ? await res.json() : { status: "unavailable" }; }
  catch (e) { MPZP[r.id] = { status: "unavailable" }; }
  if (MPZP[r.id].status === "unavailable") setTimeout(() => { if (MPZP[r.id] && MPZP[r.id].status === "unavailable") delete MPZP[r.id]; }, 60000);
  if (state.loc === r.id) renderMpzp(r);
}
// symbole przeznaczenia wg rozporządzenia w sprawie planów miejscowych (najdłuższe dopasowanie od lewej)
const MP_CODES = [["MW", "house"], ["MN", "house"], ["MU", "house"], ["ML", "build"], ["RM", "house"], ["M", "house", "MU"], ["US", "build"], ["UT", "build", "US"], ["U", "build"],
  ["PU", "build", "P"], ["P", "build"], ["RU", "build", "P"], ["R", "nobuild"], ["ZL", "nobuild"], ["L", "nobuild", "ZL"], ["ZP", "nobuild"], ["ZN", "nobuild"], ["ZD", "nobuild"], ["ZC", "nobuild"],
  ["Z", "nobuild", "ZN"], ["WS", "nobuild"], ["KD", "road"], ["KS", "road", "KD"], ["KK", "road", "KD"], ["KP", "road", "KD"], ["K", "road", "IT"], ["E", "road", "IT"], ["G", "road", "IT"],
  ["IT", "road"], ["W", "road", "IT"], ["C", "road", "IT"], ["T", "road", "IT"], ["O", "road", "IT"]];
function mpClass(sym) {
  const s = String(sym || "").toUpperCase().replace(/^[\d\s.]+/, "").replace(/[\s.]*\d.*$/, "").split(/[\/,\s-]/)[0];
  if (!s) return null; const m = MP_CODES.find(c => s.startsWith(c[0])); return m ? { code: m[2] || m[0], kind: m[1] } : null;
}
// „Spróbuj ponownie” po błędzie źródła: usuwa zapamiętany stan i woła loader jeszcze raz
// wczytywanie panelu: tekst + migające paski zamiast pustej ramki
const skel = txt => `<div class="skel" role="status"><p class="muted">${esc(txt)}</p><i></i><i></i><i></i></div>`;
const retryBtn = k => ` <button type="button" class="retry" data-retry="${k}">${esc(t("retry"))}</button>`;
document.addEventListener("click", e => {
  const b = e.target.closest("[data-retry]"); if (!b) return; e.preventDefault();
  const r = R[state.loc], d = { mpzp: [MPZP, loadMpzp], permits: [PERMITS, loadPermits], lst: [LST, loadLst], clim: [CLIM, loadClimate], view: [VIEW, loadView], slide: [SLIDE, loadSlide], media: [MEDIA, loadMedia], osm: [OSM, loadOsm], sun: [SUNS, loadSun], priv: [PRIV, privRetry], air: [AIR, loadAir], pog: [POG, loadPog], egib: [EGIB, loadEgib], road: [ROAD, loadRoad], slope: [SLOPE, loadSlope] }[b.dataset.retry];
  if (!r || !d) return; b.disabled = true; delete d[0][r.id]; d[1](r); renderVerdict(r);
});
function renderMpzp(r) {
  const el = $("mpzp"); if (!el || state.loc !== r.id) return;
  if (!API) { el.hidden = true; return; }
  el.hidden = false; const d = MPZP[r.id], b = $("mpzp-b");
  if (!d) { b.innerHTML = skel(t("mp.loading")); return; }
  let h = ""; const z = d.zones && d.zones[0], c = z && mpClass(z.symbol);
  if (z) {
    h += `<div class="mp-zone"><span class="mp-sym ${c ? c.kind : ""}">${esc(z.symbol || "—")}</span><div><b>${esc(z.desc || (c ? t("mp.c." + c.code) : ""))}</b>` +
      (c ? `<span class="mp-v ${c.kind}">${esc(t("mp.v." + c.kind))}</span>` : "") + `</div></div>`;
    if (d.zones.length > 1) h += `<p class="mp-more">${esc(t("mp.alsoNear"))} ${d.zones.slice(1).map(q => `<span class="mono">${esc(q.symbol)}</span> ${esc(q.desc)}`).join(" · ")}</p>`;
  }
  if (d.plan) {
    const p = d.plan, meta = [p.resolution && t("mp.res", { n: p.resolution }), p.date, p.from && p.from !== p.date && t("mp.from", { d: p.from })].filter(Boolean).join(", ");
    h += `<div class="mp-plan"><span class="k">${esc(t("mp.plan"))}</span><span>${esc(p.name)}${meta ? ` <span class="muted">(${esc(meta)})</span>` : ""}</span></div>`;
    const lk = (u, k) => u && /^https?:\/\//.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t(k))} ↗</a>` : "";
    const links = [lk(p.text, "mp.text"), lk(p.drawing, "mp.drawing"), lk(p.legend, "mp.legend"), lk(p.bip, "mp.bip")].filter(Boolean);
    if (links.length) h += `<div class="mp-links">${links.join("")}</div>`;
    if (!z) h += `<p class="mp-info">${esc(t("mp.noZone"))}</p>`;
    if (p.source === "ru") h += `<p class="mp-more">${esc(t("mp.srcRu"))}</p>`;
  }
  if (d.others && d.others.length) h += `<p class="mp-more">${esc(t("mp.others"))} ${d.others.map(q => esc(q.name) + (q.resolution || q.date ? ` <span class="muted">(${esc([q.resolution, q.date].filter(Boolean).join(", "))})</span>` : "")).join(" · ")}</p>`;
  if (d.drafts && d.drafts.length) h += `<p class="mp-more">${esc(t("mp.drafts"))} ${d.drafts.map(q => esc(q.name)).join(" · ")}</p>`;
  if (!z && !d.plan) h += `<p class="mp-info">${esc(t({ none: "mp.none", no_service: "mp.noService", drawn: "mp.drawn" }[d.status] || "mp.unavailable"))}${["none", "no_service", "drawn"].includes(d.status) ? "" : retryBtn("mpzp")}</p>`;
  h += `<div class="mp-foot"><a href="#" id="mp-map">${esc(t("mp.showMap"))}</a><span>${esc(t("mp.disclaimer"))}</span></div>`;
  b.innerHTML = h; renderVerdict(r);
  $("mp-map").onclick = e => { e.preventDefault(); setLayer("mpzp"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
}
// ---------- plan ogólny gminy (POG) i kontekst decyzji o warunkach zabudowy ----------
// usługi GUGiK z danymi z Rejestru Urbanistycznego: uchwalone i projektowane plany ogólne (WMS, GetFeatureInfo w GML, CORS)
const POG_URL = { on: "https://mapy.geoportal.gov.pl/wss/ext/PlanyOgolneGmin", draft: "https://mapy.geoportal.gov.pl/wss/ext/ProjektowanePlanyOgolneGmin" };
const POG_LAYERS = "aktPlanowaniaprzestrzennego,strefaPlanistyczna,obszarUzupelnieniaZabudowy,obszarZabSrodmiejskiej";
const POG_ZONES = ["SW", "SJ", "SZ", "SU", "SH", "SP", "SE", "SR", "SI", "SN", "SC", "SG", "SO", "SK"], POG_NOBUILD = ["SN", "SC", "SG", "SO", "SK"];
const POG = {};
// środek działki (albo pinezka) w EPSG:2180
function plotPt2180(r) {
  const crs = utmCrs(r), P = def2180(), [b0, b1, b2, b3] = r.bounds, n = r.px, g = (x, y) => [b0 + x * (b2 - b0) / n, b3 - y * (b3 - b1) / n];
  return proj4(crs, P, g(r.pin[0] * n, r.pin[1] * n));
}
async function pogQuery(url, x, y) {
  // WMS 1.3.0 w EPSG:2180: kolejność osi w BBOX to północ, wschód
  const q = `${url}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=${POG_LAYERS}&QUERY_LAYERS=${POG_LAYERS}&STYLES=&CRS=EPSG:2180&BBOX=${(y - 10).toFixed(1)},${(x - 10).toFixed(1)},${(y + 10).toFixed(1)},${(x + 10).toFixed(1)}&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=application/vnd.ogc.gml&FEATURE_COUNT=5`;
  const res = await fetch(q, { signal: AbortSignal.timeout(25000) }); if (!res.ok) throw new Error("pog " + res.status);
  const doc = new DOMParser().parseFromString(await res.text(), "text/xml"); if (doc.querySelector("ServiceException,parsererror")) throw new Error("pog");
  const f = tag => doc.getElementsByTagName(tag + "_feature")[0], v = (el, k) => { const e = el && el.getElementsByTagName(k)[0]; return e && e.textContent.trim() || ""; };
  const a = f("aktPlanowaniaprzestrzennego"), z = f("strefaPlanistyczna");
  if (!a && !z) return null;
  const num = (el, k) => { const w = v(el, k).replace(",", "."); return w && isFinite(+w) ? +w : null; };
  return { title: v(a, "tytul"), from: v(a, "obowiazujeOd").replace(/\//g, "-"), link: /^https?:\/\//.test(v(a, "lacze")) ? v(a, "lacze") : "", status: v(a, "status") || v(z, "status"),
    zone: z ? { sym: v(z, "symbol").toUpperCase(), code: v(z, "oznaczenie"), name: v(z, "nazwa") || v(z, "nazwaAlternatywna"), height: num(z, "maksWysokoscZabudowy"), hUnit: v(z, "maksWysokoscZabudowy_uom"),
      cover: num(z, "maksUdzialPowierzchniZabudowy"), bio: num(z, "minUdzialPowierzchniBiologicznieCzynnej"), intens: num(z, "maksNadziemnaIntensywnoscZabudowy") } : null,
    ouz: !!f("obszarUzupelnieniaZabudowy"), downtown: !!f("obszarZabSrodmiejskiej") };
}
async function loadPog(r) {
  if (!window.proj4 || POG[r.id]) return renderPog(r);
  const st = POG[r.id] = { busy: true }; renderPog(r);
  const [x, y] = plotPt2180(r);
  const [on, dr] = await Promise.allSettled([pogQuery(POG_URL.on, x, y), pogQuery(POG_URL.draft, x, y)]);
  st.busy = false;
  if (on.status === "rejected") { st.error = true; setTimeout(() => { if (POG[r.id] === st) delete POG[r.id]; }, 60000); }
  else { st.ok = true; st.on = on.value; st.draft = dr.status === "fulfilled" ? dr.value : undefined; }
  if (state.loc === r.id) { renderPog(r); renderVerdict(r); }
}
const pogZone = z => z && z.sym ? (POG_ZONES.includes(z.sym) ? t("pog.z." + z.sym) : z.name || z.sym) : "";
function pogVerdict(r) {
  // plan miejscowy: true = jest (strefa albo sam plan), false = usługa odpowiedziała, że go nie ma, null = nie wiemy (bez API, błąd gminy)
  const st = POG[r.id], mp = MPZP[r.id], hasMp = mp && (mp.plan || (mp.zones && mp.zones.length)) ? true : mp && mp.status === "none" ? false : null;
  if (!st || st.busy) return { k: "pog", st: "wait", txt: t("pog.wait") };
  if (!st.ok) return { k: "pog", st: "na", txt: t("pog.err"), retry: "pog" };
  if (API && mp === null) return { k: "pog", st: "wait", txt: t("mp.loading") };
  const P = st.on, z = P && P.zone, zn = z ? `${z.sym}: ${pogZone(z).toLowerCase()}` : "";
  if (P && P.ouz) return { k: "pog", st: "good", txt: t("vd.pogOuz", { z: zn }) };
  if (P) return hasMp ? { k: "pog", st: "good", txt: t("vd.pogMp", { z: zn }) }
    : { k: "pog", st: hasMp === false && z && POG_NOBUILD.includes(z.sym) ? "bad" : "warn", txt: t(hasMp === false ? "vd.pogOut" : "vd.pogOutU", { z: zn }) };
  if (hasMp) return { k: "pog", st: "good", txt: t("vd.pogNoneMp") };
  const d = st.draft && st.draft.zone;
  return { k: "pog", st: "warn", txt: t(hasMp === false ? "vd.pogNone" : "vd.pogNoneU") + (d ? " " + t("vd.pogDraft", { z: `${d.sym}: ${pogZone(d).toLowerCase()}` }) : "") };
}
function renderPog(r) {
  const el = $("pog"); if (!el || state.loc !== r.id) return;
  el.hidden = false; const st = POG[r.id], b = $("pog-b");
  if (!st || st.busy) { b.innerHTML = skel(t("pog.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("pog.err"))}${retryBtn("pog")}</p>`; return; }
  const zoneHtml = (z, draft) => {
    if (!z) return "";
    const lim = [z.height != null && t("pog.lim.h", { v: fmt(z.height, z.height % 1 ? 1 : 0) + " " + (z.hUnit || "m") }), z.cover != null && t("pog.lim.cover", { v: fmt0(z.cover) }), z.bio != null && t("pog.lim.bio", { v: fmt0(z.bio) }), z.intens != null && t("pog.lim.int", { v: fmt(z.intens, 1) })].filter(Boolean);
    const kind = POG_NOBUILD.includes(z.sym) ? "nobuild" : ["SW", "SJ", "SZ"].includes(z.sym) ? "house" : "build";
    return `<div class="mp-zone"><span class="mp-sym ${kind}">${esc(z.code || z.sym)}</span><div><b>${esc(pogZone(z))}</b>${draft ? `<span class="mp-v road">${esc(t("pog.draftTag"))}</span>` : ""}` +
      (lim.length ? `<p class="mp-more">${esc(lim.join(" · "))}</p>` : "") + `</div></div>`;
  };
  const P = st.on, D = st.draft; let h = "";
  if (P) {
    h += zoneHtml(P.zone, false);
    h += `<ul class="pog-flags"><li class="${P.ouz ? "good" : "warn"}">${esc(t(P.ouz ? "pog.ouzIn" : "pog.ouzOut"))}</li>${P.downtown ? `<li class="good">${esc(t("pog.downtown"))}</li>` : ""}</ul>`;
    h += `<div class="mp-plan"><span class="k">${esc(t("pog.plan"))}</span><span>${esc(P.title || t("pog.planNoName"))}${P.from ? ` <span class="muted">(${esc(t("pog.since", { d: P.from }))})</span>` : ""}</span></div>`;
    if (P.link) h += `<div class="mp-links"><a href="${esc(P.link)}" target="_blank" rel="noopener">${esc(t("pog.act"))} ↗</a></div>`;
  } else {
    h += `<p class="mp-info"><b>${esc(t("pog.none"))}</b></p>`;
    if (D) h += zoneHtml(D.zone, true) + (D.title ? `<p class="mp-more">${esc(t("pog.draftOf", { n: D.title }))}${D.ouz ? " " + esc(t("pog.draftOuz")) : ""}</p>` : "");
    else if (D === null) h += `<p class="mp-more">${esc(t("pog.noDraft"))}</p>`;
  }
  h += `<p class="pog-law">${esc(t(P ? "pog.lawOn" : "pog.lawOff"))}</p>`;
  h += `<div class="mp-foot"><span>${esc(t("pog.src"))}</span><span>${esc(t("mp.disclaimer"))}</span></div>`;
  b.innerHTML = h;
}
// ---------- dojazd: drogi z OpenStreetMap przy granicy działki (fizycznie; status prawny do sprawdzenia w KW i EGiB) ----------
// to samo zapytanie zapasowo wysyła Worker (worker/src/index.js, roadQuery): zmieniając je, zmień w obu miejscach
const RD_TYPES = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|road|pedestrian|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link";
const roadQuery = (lat, lon, rad) => `[out:json][timeout:20];way(around:${rad},${(+lat).toFixed(5)},${(+lon).toFixed(5)})["highway"~"^(${RD_TYPES})$"]["service"!~"^(parking_aisle|drive-through)$"];out tags geom;`;
const ROAD = {}, RD_ADJ = 12, RD_NEAR = 60;   // oś drogi do 12 m od granicy = droga przy działce (pół jezdni i pobocze)
const rdKind = h => /^(motorway|motorway_link)$/.test(h) ? "motorway" : h === "service" ? "service" : h === "track" ? "track" : h === "pedestrian" ? "pedestrian" : "street";
const RD_PAVED = /^(asphalt|paved|concrete|concrete:plates|concrete:lanes|paving_stones|sett|cobblestone|chipseal|metal|wood)$/, RD_UNPAVED = /^(unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|grass|sand|mud|pebblestone|grass_paver)$/;
const rdSurf = tg => RD_PAVED.test(tg.surface || "") || tg.tracktype === "grade1" ? "paved" : RD_UNPAVED.test(tg.surface || "") || (tg.highway === "track" && !tg.surface) ? "unpaved" : "";
function plotRingM(r) {   // granica działki w metrach UTM siatki raportu (albo sama pinezka)
  const [b0, b1, b2, b3] = r.bounds, n = r.px, g = (x, y) => [b0 + x * (b2 - b0) / n, b3 - y * (b3 - b1) / n], ring = r.parcel && r.parcel.ring;
  return { pin: g(r.pin[0] * n, r.pin[1] * n), ring: ring && ring.length > 2 ? ring.map(([x, y]) => g(x, y)) : null };
}
const segPt = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, u = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy); };
const segX = (a, b, c, d) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
const inPoly = (p, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
function lineToPlot(line, G) {   // odległość linii od granicy działki (0 = przecina albo leży w środku)
  if (!G.ring) return Math.min(...line.slice(1).map((b, i) => segPt(G.pin, line[i], b)));
  if (line.some(p => inPoly(p, G.ring))) return 0;
  let d = Infinity; const R = G.ring;
  for (let i = 1; i < line.length; i++) for (let j = 0; j < R.length; j++) { const a = line[i - 1], b = line[i], c = R[j], e = R[(j + 1) % R.length];
    if (segX(a, b, c, e)) return 0; d = Math.min(d, segPt(c, a, b), segPt(e, a, b), segPt(a, c, e), segPt(b, c, e)); }
  return d;
}
async function loadRoad(r) {
  if (!window.proj4 || ROAD[r.id]) return renderRoad(r);
  const st = ROAD[r.id] = { busy: true }; renderRoad(r);
  const G = plotRingM(r), crs = utmCrs(r), [lon, lat] = proj4(crs, "EPSG:4326", G.pin);
  const far = G.ring ? Math.max(...G.ring.map(p => Math.hypot(p[0] - G.pin[0], p[1] - G.pin[1]))) : 0, rad = Math.min(600, Math.ceil((far + 150) / 50) * 50);
  let j = null;
  if (API) try { j = await osmRoads(lat, lon); } catch (e) {}   // indeks z wyciągu Geofabrik (co tydzień); Overpass tylko zapasowo
  if (!j) try { const res = await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: roadQuery(lat, lon, rad) }), signal: AbortSignal.timeout(15000) });
    if (res.ok) { const x = await res.json(); if (x && Array.isArray(x.elements) && !(x.remark && /runtime error|timed out/i.test(x.remark))) j = { t: x.osm3s && x.osm3s.timestamp_osm_base, elements: x.elements }; } } catch (e) {}
  if (!j && API) try { const res = await fetch(`api/osm?kind=road&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&r=${rad}`); if (res.ok) j = await res.json(); } catch (e) {}
  st.busy = false;
  if (!j) { st.error = true; setTimeout(() => { if (ROAD[r.id] === st) delete ROAD[r.id]; }, 60000); }
  else {
    const toM = proj4("EPSG:4326", crs);
    st.ok = true; st.t = j.t; st.rad = rad; st.plot = !!G.ring;
    // kafel indeksu ma tysiące dróg: najpierw tani test prostokąta otaczającego (drogi, których obwiednia nie sięga koła rad + działka, odpadają)
    const far2 = far + rad + 30, dLa = far2 / 111320, dLo = dLa / Math.cos(lat * D2R);
    const near = g => { let a = 90, b = -90, c = 180, d = -180; for (const q of g) { if (q.lat < a) a = q.lat; if (q.lat > b) b = q.lat; if (q.lon < c) c = q.lon; if (q.lon > d) d = q.lon; } return b > lat - dLa && a < lat + dLa && d > lon - dLo && c < lon + dLo; };
    st.roads = j.elements.filter(e => e.type === "way" && e.tags && e.tags.highway && e.geometry && e.geometry.length > 1 && near(e.geometry)).map(e => { const tg = e.tags;
      return { id: e.id, kind: rdKind(tg.highway), hw: tg.highway, name: tg.name || tg.ref || "", surf: rdSurf(tg), priv: /^(private|no)$/.test(tg.access || "") || /^(private|no)$/.test(tg["motor_vehicle"] || ""),
        d: lineToPlot(e.geometry.map(q => toM.forward([q.lon, q.lat])), G) }; }).filter(q => q.kind !== "motorway" && q.d <= rad).sort((a, b) => a.d - b.d);
  }
  if (state.loc === r.id) { renderRoad(r); renderVerdict(r); }
}
const rdLabel = q => `${q.name ? q.name + " · " : ""}${t("rd.k." + q.kind)}${q.surf ? ", " + t("rd.s." + q.surf) : ""}${q.priv ? ", " + t("rd.priv") : ""}`;
function roadVerdict(r) {
  const st = ROAD[r.id];
  if (!st || st.busy) return { k: "access", st: "wait", txt: t("rd.wait") };
  if (!st.ok) return { k: "access", st: "na", txt: t("rd.err"), retry: "road" };
  const adj = st.plot ? RD_ADJ : 30, R = st.roads, pub = R.find(q => q.kind === "street" && !q.priv && q.d <= adj), any = R.find(q => q.d <= adj), near = R[0];
  const m = q => fmt0(Math.max(0, q.d));
  if (pub) return { k: "access", st: "good", txt: t(st.plot ? "vd.rdAdj" : "vd.rdAdjPt", { r: rdLabel(pub), d: m(pub) }) };
  if (any) return { k: "access", st: "warn", txt: t("vd.rdOther", { r: rdLabel(any) }) };
  if (near && near.d <= RD_NEAR) return { k: "access", st: "warn", txt: t("vd.rdNear", { r: rdLabel(near), d: m(near) }) };
  return near ? { k: "access", st: "bad", txt: t("vd.rdFar", { r: rdLabel(near), d: m(near) }) } : { k: "access", st: "bad", txt: t("vd.rdNone", { d: st.rad }) };
}
function renderRoad(r) {
  const el = $("road"); if (!el || state.loc !== r.id) return;
  el.hidden = false; const st = ROAD[r.id], b = $("road-b");
  if (!st || st.busy) { b.innerHTML = skel(t("rd.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("rd.err"))}${retryBtn("road")}</p>`; return; }
  const v = roadVerdict(r), seen = new Set(), list = st.roads.filter(q => { const k = q.name + "|" + q.kind; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5);
  let h = `<p class="vw-head"><b>${esc(v.txt)}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p>`;
  if (list.length) h += `<table class="rd-tab"><tbody>${list.map(q => `<tr><td>${esc(q.name || t("rd.noName"))}</td><td>${esc([t("rd.k." + q.kind), q.surf && t("rd.s." + q.surf), q.priv && t("rd.priv")].filter(Boolean).join(", "))}</td><td class="r">${q.d < 0.5 ? esc(t("rd.cross")) : fmt0(q.d) + " m"}</td></tr>`).join("")}</tbody></table>`;
  h += `${why(t("rd.law"), "why.check")}<div class="mp-foot"><span>${esc(t(st.plot ? "rd.srcPlot" : "rd.srcPt", { d: st.t ? dateFmt(st.t.slice(0, 10)) : "—" }))}</span></div>`;
  b.innerHTML = h;
}
// ---------- ewidencja gruntów (EGiB): użytek i klasa gleby z KIEG GUGiK (CORS, dane starostw, więc działa też bez API) ----------
// GetFeatureInfo warstwy `uzytki` zwraca działkę w punkcie: pole ewidencyjne, grupę rejestrową i listę klasoużytków („RVI,RIVa”,
// „SRV” = sad na gruncie ornym kl. V, „Bi”). Część powiatów (np. Warszawa) nie udostępnia użytków: pola są puste.
const KIEG = "https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaEwidencjiGruntow", EGIB = {};
const EG_U = ["Wsr", "Br", "Ba", "Bi", "Bp", "Bz", "Ls", "Lz", "Ps", "dr", "Tk", "Ti", "Tp", "Tr", "Wm", "Wp", "Ws", "R", "Ł", "S", "W", "N", "B", "K"];
const EG_AG = ["R", "Ł", "Ps", "S", "Br", "Wsr", "W", "Lz"], EG_BUILT = ["B", "Ba", "Bi", "Bp", "Bz"], EG_BEST = ["I", "II", "IIIa", "IIIb", "III"];
const EG_CLS = /^(.*?)(VIz|VI|V|IV[ab]?|III[ab]?|II|I)?$/;
const egKey = u => "eg.u." + (u === "Ł" ? "Lq" : u);
function egParse(code) {
  const m = code.match(EG_CLS), head = m[1].replace(/[-\s]/g, ""), u = EG_U.find(k => head.startsWith(k)) || head;
  return { code, u, base: head.slice(u.length), cls: m[2] || "" };
}
function egName(p) {
  const nm = u => t(egKey(u)) !== egKey(u) ? t(egKey(u)) : u;
  const on = p.base && "eg.b." + (p.base === "Ł" ? "Lq" : p.base);   // podłoże sadu, gruntu zabudowanego itd.: grunt orny, łąka, pastwisko
  return nm(p.u) + (p.base ? " " + (t(on) !== on ? t(on) : t("eg.on", { b: nm(p.base).toLowerCase() })) : "") + (p.cls ? ", " + t("eg.cls", { c: p.cls }) : "");
}
async function loadEgib(r) {
  if (!window.proj4 || EGIB[r.id]) return renderEgib(r);
  const st = EGIB[r.id] = { busy: true }; renderEgib(r);
  try {
    const [x, y] = plotPt2180(r), d = 1;   // okno 2 × 2 m, piksel w środku: działka pod pinezką
    const q = `${KIEG}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=uzytki&QUERY_LAYERS=uzytki&STYLES=&CRS=EPSG:2180&BBOX=${(y - d).toFixed(2)},${(x - d).toFixed(2)},${(y + d).toFixed(2)},${(x + d).toFixed(2)}&WIDTH=5&HEIGHT=5&I=2&J=2&INFO_FORMAT=text/html&FEATURE_COUNT=1&FORMAT=image/png`;
    const res = await fetch(q, { signal: AbortSignal.timeout(25000) }); if (!res.ok) throw new Error("kieg " + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html"), o = {};
    const tb = doc.querySelector("table"); if (tb) for (const tr of tb.querySelectorAll("tr")) { const c = tr.querySelectorAll("td,th"); if (c.length === 2) o[c[0].textContent.trim()] = c[1].textContent.trim(); }
    const g = re => { const k = Object.keys(o).find(k => re.test(k)); return k ? o[k] : ""; };
    const split = v => v.split(/[,;]\s*/).map(s => s.trim()).filter(Boolean);
    const U = split(g(/oznaczenie użytku/i)), K = split(g(/oznaczenie konturu/i));
    const codes = K.length && U.length && K.every(k => /^(VIz|VI|V|IV[ab]?|III[ab]?|II|I)$/.test(k)) ? K.map((k, i) => (U[i] || U[0]) + k) : K.length ? K : U;
    Object.assign(st, { ok: true, id: g(/identyfikator działki/i), area: parseFloat(g(/^pole/i).replace(",", ".")), group: g(/grupa rejestrowa/i),
      powiat: g(/^powiat/i), date: g(/data publikacji/i), parts: [...new Set(codes)].map(egParse) });
  } catch (e) { st.error = true; setTimeout(() => { if (EGIB[r.id] === st) delete EGIB[r.id]; }, 60000); }
  st.busy = false;
  if (state.loc === r.id) { renderEgib(r); renderVerdict(r); }
}
// grunty rolne w granicach miast: ustawy o ochronie gruntów rolnych i leśnych co do zasady się nie stosuje (art. 5b);
// miasto poznajemy po rodzaju jednostki w identyfikatorze TERYT działki (_1 gmina miejska, _4 miasto w gminie miejsko-wiejskiej, _8/_9 dzielnice)
const egCity = st => /^\d{6}_[1489]\./.test(st.id || "");
function egibVerdict(r) {
  const st = EGIB[r.id];
  if (!st || st.busy) return { k: "land", st: "wait", txt: t("eg.wait") };
  if (!st.ok) return { k: "land", st: "na", txt: t("eg.err"), retry: "egib" };
  const P = st.parts, c = P.map(p => p.code).join(", "), any = f => P.some(f);
  if (!P.length) return { k: "land", st: "na", txt: t("eg.noData") };
  if (any(p => p.u === "Ls")) return { k: "land", st: "bad", txt: t("vd.egForest", { c }) };
  if (any(p => EG_AG.includes(p.u))) return egCity(st) ? { k: "land", st: "good", txt: t("vd.egAgCity", { c }) }
    : { k: "land", st: "warn", txt: t(any(p => EG_AG.includes(p.u) && EG_BEST.includes(p.cls)) ? "vd.egAgBest" : "vd.egAg", { c }) };
  if (any(p => ["dr", "Tk", "Ti", "Tp"].includes(p.u))) return { k: "land", st: "warn", txt: t("vd.egRoad", { c }) };
  if (any(p => ["Wp", "Ws", "Wm"].includes(p.u))) return { k: "land", st: "warn", txt: t("vd.egWater", { c }) };
  if (any(p => ["K", "Tr"].includes(p.u))) return { k: "land", st: "warn", txt: t("vd.egOther", { c }) };
  return { k: "land", st: "good", txt: t(any(p => EG_BUILT.includes(p.u)) ? "vd.egBuilt" : "vd.egFree", { c }) };
}
function renderEgib(r) {
  const el = $("egib"); if (!el || state.loc !== r.id) return;
  el.hidden = false; const st = EGIB[r.id], b = $("egib-b");
  if (!st || st.busy) { b.innerHTML = skel(t("eg.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("eg.err"))}${retryBtn("egib")}</p>`; return; }
  const v = egibVerdict(r), grp = +st.group, gk = [1, 2].includes(grp) ? "sp" : [4, 5].includes(grp) ? "gm" : grp === 7 ? "os" : grp === 8 ? "sd" : grp === 9 ? "ko" : grp === 10 ? "wg" : [11, 12].includes(grp) ? "pw" : [13, 14].includes(grp) ? "wj" : "";
  let h = `<p class="vw-head"><b>${esc(v.txt)}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p>`;
  if (st.parts.length) h += `<table class="rd-tab"><tbody>${st.parts.map(p => `<tr><td class="mono">${esc(p.code)}</td><td>${esc(egName(p))}</td></tr>`).join("")}</tbody></table>`;
  const rows = [st.id && [t("eg.parcel"), st.id], st.area > 0 && [t("eg.area"), `${fmt(st.area, st.area < 1 ? 4 : 2)} ha (${fmt0(st.area * 1e4)} m²)`],
    st.group && [t("eg.group"), gk ? `${st.group}: ${t("eg.g." + gk)}${[2, 5, 12, 14].includes(grp) ? ", " + t("eg.uw") : ""}` : st.group]].filter(Boolean);
  if (rows.length) h += `<table class="rd-tab eg-meta"><tbody>${rows.map(([k, w]) => `<tr><td>${esc(k)}</td><td>${esc(w)}</td></tr>`).join("")}</tbody></table>`;
  h += `${why(t("eg.law"), "why.check")}<div class="mp-foot"><span>${esc(t("eg.src", { p: st.powiat || "—", d: st.date ? dateFmt(st.date.slice(0, 10)) : "—" }))}</span></div>`;
  b.innerHTML = h;
}
// ---------- ukształtowanie działki: spadki z LiDAR NMT 1 m (to samo okno co zbliżenie 3D, więc wspólny cache) ----------
const SLOPE = {}, SL_PT = 20, SL_COL = ["#2E9E6B", "#C9B23A", "#E07A2E", "#C0342B"], SL_CUT = [5, 10, 20];   // klasy spadku w %
const slCls = v => v < SL_CUT[0] ? 0 : v < SL_CUT[1] ? 1 : v < SL_CUT[2] ? 2 : 3;
async function loadSlope(r) {
  if (!API || !window.proj4 || SLOPE[r.id]) return renderSlope(r);
  const st = SLOPE[r.id] = { busy: true }; renderSlope(r);
  try { let m; try { m = await (T3MOD = T3MOD || import("./terrain3d.js")); } catch (e) { T3MOD = null; throw e; }
    const D = await m.plotDem(r); Object.assign(st, slopeStats(r, D)); st.D = D; st.ok = st.n >= 4; if (!st.ok) st.error = true; }
  catch (e) { st.error = true; }
  st.busy = false;
  if (st.error) setTimeout(() => { if (SLOPE[r.id] === st) delete SLOPE[r.id]; }, 60000);
  if (state.loc === r.id) { renderSlope(r); renderVerdict(r); }
  loadPriv(r);
}
function slopeStats(r, D) {
  const tr = proj4(utmCrs(r), def2180()), G = plotRingM(r), pin = tr.forward(G.pin);
  const ring = G.ring ? G.ring.map(p => tr.forward(p)) : Array.from({ length: 32 }, (_, k) => [pin[0] + SL_PT * Math.cos(k * Math.PI / 16), pin[1] + SL_PT * Math.sin(k * Math.PI / 16)]);
  const [x0, y0, x1, y1] = D.bb, w = D.w, h = D.h, cw = (x1 - x0) / w, ch = (y1 - y0) / h, Z = (i, j) => D.z[j * w + i];
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]), rx0 = Math.min(...xs), rx1 = Math.max(...xs), ry0 = Math.min(...ys), ry1 = Math.max(...ys);
  const partial = rx0 < x0 + cw || rx1 > x1 - cw || ry0 < y0 + ch || ry1 > y1 - ch;
  // okno obrazka: działka z zapasem 15 m (żeby było widać sąsiedztwo)
  const m = 15, i0 = Math.max(1, Math.floor((rx0 - m - x0) / cw)), i1 = Math.min(w - 2, Math.ceil((rx1 + m - x0) / cw)), j0 = Math.max(1, Math.floor((y1 - ry1 - m) / ch)), j1 = Math.min(h - 2, Math.ceil((y1 - ry0 + m) / ch));
  const W = Math.max(0, i1 - i0 + 1), H = Math.max(0, j1 - j0 + 1), slope = new Float32Array(W * H).fill(NaN), mask = new Uint8Array(W * H), zs = [], ss = [];
  // spadek na odcinku ~5 m z terenu wygładzonego oknem ~5 × 5 m: przy siatce 1 m krawężniki, rowy i szum skanowania (±0,1 m) dawałyby fałszywe „strome” komórki
  const R = Math.max(1, Math.round(2 / Math.max(cw, ch))), K = Math.max(1, Math.round(2.5 / Math.max(cw, ch))), bi0 = Math.max(0, i0 - K - R), bi1 = Math.min(w - 1, i1 + K + R), bj0 = Math.max(0, j0 - K - R), bj1 = Math.min(h - 1, j1 + K + R);
  const BW = bi1 - bi0 + 1, BH = bj1 - bj0 + 1, tmpS = new Float32Array(BW * BH), tmpN = new Uint16Array(BW * BH), sm = new Float32Array(BW * BH).fill(NaN);
  for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) { let a = 0, c = 0; for (let d = -R; d <= R; d++) { const x = i + d; if (x < 0 || x >= BW) continue; const v = Z(bi0 + x, bj0 + j); if (Number.isFinite(v)) { a += v; c++; } } tmpS[j * BW + i] = a; tmpN[j * BW + i] = c; }
  for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) { let a = 0, c = 0; for (let d = -R; d <= R; d++) { const y = j + d; if (y < 0 || y >= BH) continue; a += tmpS[y * BW + i]; c += tmpN[y * BW + i]; } if (c >= (2 * R + 1) ** 2 / 2 && Number.isFinite(Z(bi0 + i, bj0 + j))) sm[j * BW + i] = a / c; }
  const ZS = (i, j) => i < bi0 || i > bi1 || j < bj0 || j > bj1 ? NaN : sm[(j - bj0) * BW + (i - bi0)];
  let n = 0, miss = 0, S = [0, 0, 0, 0, 0, 0, 0, 0, 0];   // sumy do płaszczyzny z = a·x + b·y + c (x, y względem pinezki)
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * W + (i - i0), cx = x0 + (i + 0.5) * cw, cy = y1 - (j + 0.5) * ch, inside = inPoly([cx, cy], ring);
    const wv = ZS(i - K, j), ev = ZS(i + K, j), nv = ZS(i, j - K), sv = ZS(i, j + K), e = Z(i, j);
    if (![wv, ev, nv, sv, e].every(Number.isFinite)) { if (inside) miss++; continue; }
    const gx = (ev - wv) / (2 * K * cw), gy = (nv - sv) / (2 * K * ch);   // gy na północ
    slope[k] = Math.hypot(gx, gy) * 100;
    if (!inside) continue;
    mask[k] = 1; n++; zs.push(e); ss.push(slope[k]);
    const X = cx - pin[0], Y = cy - pin[1]; S[0] += X * X; S[1] += X * Y; S[2] += X; S[3] += Y * Y; S[4] += Y; S[5] += 1; S[6] += X * e; S[7] += Y * e; S[8] += e;
  }
  if (n < 4) return { n };
  zs.sort((p, q) => p - q); ss.sort((p, q) => p - q);
  const pc = (A, f) => A[Math.min(A.length - 1, Math.max(0, Math.round(f * (A.length - 1))))];
  // płaszczyzna najlepiej dopasowana: ogólne nachylenie i kierunek spadku
  const M = [[S[0], S[1], S[2]], [S[1], S[3], S[4]], [S[2], S[4], S[5]]], v = [S[6], S[7], S[8]], det3 = A => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  const dt = det3(M), col = (A, c) => A.map((row, i) => row.map((x, j) => j === c ? v[i] : x)), pa = dt ? det3(col(M, 0)) / dt : 0, pb = dt ? det3(col(M, 1)) / dt : 0;
  const tilt = Math.hypot(pa, pb) * 100, dir = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((Math.atan2(-pa, -pb) * 180 / Math.PI) + 360) % 360 / 45) % 8];
  return { n, plot: !!G.ring, partial, miss: miss / (n + miss), area: n * cw * ch, cell: (cw + ch) / 2, zmin: pc(zs, 0.01), zmax: pc(zs, 0.99), p50: pc(ss, 0.5), p90: pc(ss, 0.9), smax: pc(ss, 0.98),
    steep: ss.filter(x => x >= SL_CUT[2]).length / n, tilt, dir, img: { W, H, slope, mask, ring: ring.map(([x, y]) => [(x - x0) / cw - i0, (y1 - y) / ch - j0]) } };
}
function slopeVerdict(r) {
  const st = SLOPE[r.id]; if (!st || st.busy) return null; if (!st.ok) return null;
  // ocena: ogólne nachylenie (płaszczyzna) i udział stromych miejsc (> 20% na odcinku ~5 m), nie pojedyncze komórki
  const g = Math.round(st.tilt * 10) / 10, sp = Math.round(st.steep * 100), txt = t(st.plot ? "vd.slope" : "vd.slopePt", { dh: fmt(st.zmax - st.zmin, 1), g: fmt(g, 1), dir: t("dir." + st.dir), s: fmt0(sp), r: SL_PT });
  return { k: "terrain", st: g > 15 || sp > 30 ? "bad" : g > 5 || sp > 15 ? "warn" : "good", txt };
}
function drawSlope(cv, st) {
  const { W, H, slope, mask, ring } = st.img, k = Math.max(1, Math.floor(Math.min(560 / W, 400 / H) * (window.devicePixelRatio || 1)));
  cv.width = W * k; cv.height = H * k; const g = cv.getContext("2d"), im = g.createImageData(W, H), rgb = SL_COL.map(hex);
  for (let p = 0; p < W * H; p++) { const v = slope[p]; if (!Number.isFinite(v)) continue; const c = rgb[slCls(v)], o = p * 4;
    if (mask[p]) { im.data[o] = c[0]; im.data[o + 1] = c[1]; im.data[o + 2] = c[2]; im.data[o + 3] = 255; } else { const gr = 200 - Math.min(120, v * 3); im.data[o] = im.data[o + 1] = im.data[o + 2] = gr; im.data[o + 3] = 255; } }
  const tmp = document.createElement("canvas"); tmp.width = W; tmp.height = H; tmp.getContext("2d").putImageData(im, 0, 0); g.imageSmoothingEnabled = false; g.drawImage(tmp, 0, 0, W * k, H * k);
  g.beginPath(); ring.forEach(([x, y], i) => (i ? g.lineTo : g.moveTo).call(g, x * k, y * k)); g.closePath(); g.lineJoin = "round"; g.lineWidth = 3 * k / 2; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke(); g.lineWidth = 1.6 * k / 2 + 0.6; g.strokeStyle = "#FFD60A"; g.stroke();
}
function renderSlope(r) {
  const el = $("slope"); if (!el || state.loc !== r.id) return;
  if (!API) { el.hidden = true; return; }
  el.hidden = false; const st = SLOPE[r.id], b = $("slope-b");
  if (!st || st.busy) { b.innerHTML = skel(t("sl.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("sl.err"))}${retryBtn("slope")}</p>`; return; }
  const v = slopeVerdict(r), ha = st.area >= 10000 ? fmt(st.area / 10000, 2) + " ha" : fmt0(st.area) + " m²";
  let h = `<p class="vw-head"><b>${esc(v.txt)}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p>`;
  h += `<div class="sl-wrap"><figure class="sl-fig"><canvas id="sl-cv" role="img" aria-label="${esc(t("sl.alt"))}"></canvas><figcaption class="sl-leg">${SL_COL.map((c, i) => `<span><i style="background:${c}"></i>${esc(t("sl.c." + i))}</span>`).join("")}</figcaption></figure>`;
  h += `<dl class="tp-stats sl-stats"><div><dt>${esc(t("sl.dh"))}</dt><dd>${fmt(st.zmax - st.zmin, 1)} m</dd><span>${fmt(st.zmin, 1)}–${fmt(st.zmax, 1)} ${esc(t("ro.asl"))}</span></div>` +
    `<div><dt>${esc(t("sl.p90"))}</dt><dd>${fmt0(st.p90)}%</dd><span>${esc(t("sl.med", { v: fmt0(st.p50), m: fmt0(st.smax) }))}</span></div>` +
    `<div><dt>${esc(t("sl.tilt"))}</dt><dd>${fmt(st.tilt, 1)}%</dd><span>${esc(t("sl.dir", { d: t("dir." + st.dir) }))}</span></div>` +
    `<div><dt>${esc(t("sl.steep"))}</dt><dd>${fmt0(st.steep * 100)}%</dd><span>${esc(t(st.plot ? "sl.area" : "sl.areaPt", { a: ha, r: SL_PT }))}</span></div></dl></div>`;
  const notes = [st.partial && t("sl.partial"), st.miss > 0.1 && t("sl.miss", { p: fmt0(st.miss * 100) })].filter(Boolean);
  if (notes.length) h += `<p class="mp-more">${esc(notes.join(" "))}</p>`;
  h += `${why(t("sl.note"))}<div class="mp-foot"><span>${esc(t("sl.src", { c: fmt(st.cell, 1) }))}</span></div>`;
  b.innerHTML = h; drawSlope($("sl-cv"), st);
}
// ---------- prywatność: sąsiednie budynki i osłona zieleni (NMPT − NMT, zieleń ze zdjęcia lotniczego) ----------
// Te same dane co słońce (NMPT GUGiK 400 × 400 m co 2 m) i spadki (NMT 1 m zbliżenia działki), plus ortofotomapa w tym samym
// oknie EPSG:2180 (CORS). Obiekt = komórka > 2,5 m nad gruntem; zielona na zdjęciu albo „szorstka” (korony) = drzewo,
// zwarte gładkie skupisko ≥ 24 m² = budynek. To przybliżenie (zdjęcie z innego roku niż skaning, cienie, dachy zielone).
const PRIV = window.LS_PRIV = {}, PV_R = 100, PV_BAND = 15, PV_COL = { nb: "#2B2F2C", own: "#9A958A", tree: "#5E8A3A" };
async function privOrtho(G) {
  const W = G.w * 2, H = G.h * 2, bb = [G.x0, G.y1 - G.h * G.cs, G.x0 + G.w * G.cs, G.y1];
  const url = `https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=Raster&STYLES=&SRS=EPSG:2180&BBOX=${bb.join(",")}&WIDTH=${W}&HEIGHT=${H}&FORMAT=image/jpeg`;
  for (let k = 0; k < 2; k++) {       // GUGiK co kilka zapytań oddaje jednolity obraz: jedna ponowna próba
    const img = await new Promise((ok, no) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = no; i.src = url + (k ? "&r=" + Date.now() : ""); });
    const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, W, H);
    const d = x.getImageData(0, 0, W, H).data; let lo = 765, hi = 0; for (let q = 0; q < d.length; q += 4 * 97) { const v = d[q] + d[q + 1] + d[q + 2]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (hi - lo > 12) { const g = new Float32Array(G.w * G.h);       // indeks zieleni ExG = (2G − R − B) / (R + G + B), średnio z 2 × 2 pikseli
      for (let j = 0; j < G.h; j++) for (let i = 0; i < G.w; i++) { let a = 0; for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const q = ((2 * j + dy) * W + 2 * i + dx) * 4, R = d[q], Gr = d[q + 1], B = d[q + 2]; a += (2 * Gr - R - B) / (R + Gr + B + 1); } g[j * G.w + i] = a / 4; }
      return g; }
  }
  throw new Error("ortho blank");
}
async function loadPriv(r) {
  if (!API || !window.proj4 || PRIV[r.id]) return;
  const sun = SUNS[r.id], sl = SLOPE[r.id];
  if (!sun || sun.busy || !sl || sl.busy) return;           // wołane ponownie po zakończeniu słońca i spadków
  const st = PRIV[r.id] = { busy: true };
  if (!sun.ok || !sl.ok || !sl.D) { st.busy = false; st.failed = true; st.dep = true; if (state.loc === r.id) { renderPriv(r); renderVerdict(r); } return; }
  try {
    const G = sun.g, D = sl.D, n = G.w * G.h, [dx0, dy0, dx1, dy1] = D.bb, dcw = (dx1 - dx0) / D.w, dch = (dy1 - dy0) / D.h;
    const green = await privOrtho(G).catch(() => null);
    const hgt = new Float32Array(n).fill(NaN);
    for (let j = 0; j < G.h; j++) for (let i = 0; i < G.w; i++) {
      const x = G.x0 + (i + 0.5) * G.cs, y = G.y1 - (j + 0.5) * G.cs, di = Math.floor((x - dx0) / dcw), dj = Math.floor((dy1 - y) / dch);
      if (di < 0 || dj < 0 || di >= D.w || dj >= D.h) continue;
      const zg = D.z[dj * D.w + di], zs = G.z[j * G.w + i]; if (Number.isFinite(zg) && Number.isFinite(zs)) hgt[j * G.w + i] = zs - zg;
    }
    // szorstkość: średni kwadratowy błąd płaszczyzny dopasowanej w oknie 3 × 3 (połacie dachu są płaskie, korony drzew poszarpane)
    const rough = new Float32Array(n).fill(9);
    for (let j = 1; j < G.h - 1; j++) for (let i = 1; i < G.w - 1; i++) {
      let s0 = 0, sx = 0, sy = 0, c = 0; const Z = (u, v) => G.z[(j + v) * G.w + i + u];
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const z = Z(u, v); if (z !== z) continue; s0 += z; sx += z * u; sy += z * v; c++; }
      if (c < 9) continue;
      const a = s0 / 9, bx = sx / 6, by = sy / 6; let e = 0;       // dla siatki −1..1: Σu² = 6
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const d = Z(u, v) - (a + bx * u + by * v); e += d * d; }
      rough[j * G.w + i] = Math.sqrt(e / 9);
    }
    const cls = new Uint8Array(n);       // 0 grunt, 1 drzewo, 2 budynek (3, 4: etapy pośrednie)
    for (let q = 0; q < n; q++) if (hgt[q] > 2.5) cls[q] = green && green[q] > 0.04 ? 1 : 3;     // 3 = kandydat na budynek
    // budynek: gładkie komórki wewnętrzne kandydatów (wszyscy sąsiedzi > 2,5 m, płaszczyzna 3 × 3 pasuje do 0,5 m) i komórki
    // kandydatów przy nich (krawędzie dachu); reszta kandydatów to drzewa w cieniu. Potem skupiska (8-sąsiedztwo) ≥ 6 komórek.
    const isObj = c => hgt[c] > 2.5, nb8 = (c, f) => { const ci = c % G.w, cj = (c / G.w) | 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { if (!u && !v) continue; const i2 = ci + u, j2 = cj + v; if (i2 >= 0 && j2 >= 0 && i2 < G.w && j2 < G.h) f(j2 * G.w + i2); } };
    const seed = new Uint8Array(n);
    for (let q = 0; q < n; q++) if (cls[q] === 3 && rough[q] < 0.5) { let all = true; nb8(q, c => { if (!isObj(c)) all = false; }); if (all) seed[q] = 1; }
    for (let q = 0; q < n; q++) if (cls[q] === 3) { let near = seed[q]; if (!near) nb8(q, c => { if (seed[c]) near = 1; }); cls[q] = near ? 4 : 1; }
    const comp = new Int32Array(n).fill(-1), comps = [];
    for (let q = 0; q < n; q++) if (cls[q] === 4 && comp[q] < 0) {
      const cells = [q]; comp[q] = comps.length;
      for (let k = 0; k < cells.length; k++) nb8(cells[k], c2 => { if (cls[c2] === 4 && comp[c2] < 0) { comp[c2] = comps.length; cells.push(c2); } });
      const bld = cells.length >= 6; cells.forEach(c => { cls[c] = bld ? 2 : 1; }); comps.push({ cells, bld });
    }
    // działka i pinezka w EPSG:2180
    const tr = proj4(utmCrs(r), def2180()), PG = plotRingM(r), pin = tr.forward(PG.pin);
    const ring = PG.ring ? PG.ring.map(p => tr.forward(p)) : null;
    const cxy = c => [G.x0 + (c % G.w + 0.5) * G.cs, G.y1 - (((c / G.w) | 0) + 0.5) * G.cs];
    const dRing = p => ring ? (inPoly(p, ring) ? 0 : Math.min(...ring.map((a, k) => segPt(p, a, ring[(k + 1) % ring.length])))) : Math.hypot(p[0] - pin[0], p[1] - pin[1]);
    const pinCell = Math.floor((G.y1 - pin[1]) / G.cs) * G.w + Math.floor((pin[0] - G.x0) / G.cs);
    let dn = Infinity, n100 = 0, nOwn = 0;
    for (const C of comps) { if (!C.bld) continue;
      const P = C.cells.map(cxy), inside = ring ? P.filter(p => inPoly(p, ring)).length / P.length : 0;
      C.own = ring ? inside >= 0.5 : C.cells.includes(pinCell);
      if (C.own) { nOwn++; continue; }
      const d = Math.min(...P.map(dRing)); dn = Math.min(dn, d);
      const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length; if (Math.hypot(cx - pin[0], cy - pin[1]) <= PV_R) n100++;
    }
    // osłona: wysoka zieleń (> 3 m) w pasie 15 m wokół działki (bez działki: pierścień 15–30 m wokół pinezki)
    let band = 0, cover = 0;
    for (let q = 0; q < n; q++) { const p = cxy(q), d = ring ? dRing(p) : Math.hypot(p[0] - pin[0], p[1] - pin[1]) - 15;
      if (d > 0 && d <= PV_BAND && hgt[q] === hgt[q]) { band++; if (cls[q] === 1 && hgt[q] > 3) cover++; } }
    Object.assign(st, { ok: true, dn: Number.isFinite(dn) ? dn : null, n100, nOwn, cover: band ? cover / band : 0, green: !!green, plot: !!ring,
      G: { w: G.w, h: G.h, x0: G.x0, y1: G.y1, cs: G.cs }, cls, comp, comps: comps.map(C => ({ own: !!C.own })), pin, ring });
  } catch (e) { console.warn("priv:", e); st.failed = true; }
  st.busy = false;
  if (state.loc === r.id) { renderPriv(r); renderVerdict(r); }
}
function privRetry(r) {          // ponowienie: najpierw źródło, które zawiodło (NMPT albo NMT), potem sama analiza
  const sun = SUNS[r.id], sl = SLOPE[r.id];
  if (sun && !sun.busy && !sun.ok) { delete SUNS[r.id]; loadSun(r); }
  if (sl && !sl.busy && !sl.ok) { delete SLOPE[r.id]; loadSlope(r); }
  loadPriv(r);
}
function privVerdict(r) {
  if (!API) return null;
  const st = PRIV[r.id], sun = SUNS[r.id], sl = SLOPE[r.id];
  if (!st || st.busy) return (sun && !sun.busy && !sun.ok) || (sl && !sl.busy && !sl.ok) ? { k: "privacy", st: "na", txt: t("pv.err"), retry: "priv" } : { k: "privacy", st: "wait", txt: t("pv.wait") };
  if (!st.ok) return { k: "privacy", st: "na", txt: t("pv.err"), retry: "priv" };
  const far = st.dn === null || st.dn >= 20, few = st.n100 <= 8;
  const near = st.dn === null ? t("pv.none") : st.dn < 0.5 ? t("pv.touch") : t(st.plot ? "pv.near" : "pv.nearPt", { d: fmt0(st.dn) });
  return { k: "privacy", st: far && few ? "good" : "warn", txt: `${near} ${tn("pv.n", st.n100)} ${t("pv.cover", { p: fmt0(st.cover * 100) })}` };
}
function drawPriv(cv, st) {
  const R = 130, cs = st.G.cs, N = Math.round(2 * R / cs), px = Math.round((st.pin[0] - st.G.x0) / cs), py = Math.round((st.G.y1 - st.pin[1]) / cs);
  const k = 2, dpr = Math.min(2, devicePixelRatio || 1), S = N * k; cv.width = S * dpr; cv.height = S * dpr; cv.style.width = "100%"; cv.style.maxWidth = S + "px";
  const g = cv.getContext("2d"); g.scale(dpr, dpr); g.fillStyle = "#EDE9DF"; g.fillRect(0, 0, S, S);
  const i0 = px - N / 2, j0 = py - N / 2;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const gi = i0 + i, gj = j0 + j; if (gi < 0 || gj < 0 || gi >= st.G.w || gj >= st.G.h) continue;
    const q = gj * st.G.w + gi, c = st.cls[q]; if (!c) continue;
    g.fillStyle = c === 1 ? PV_COL.tree : st.comps[st.comp[q]] && st.comps[st.comp[q]].own ? PV_COL.own : PV_COL.nb; g.fillRect(i * k, j * k, k, k); }
  const toC = p => [((p[0] - st.G.x0) / cs - i0) * k, ((st.G.y1 - p[1]) / cs - j0) * k];
  g.setLineDash([5, 4]); g.lineWidth = 1.2; g.strokeStyle = "rgba(13,18,16,.55)"; g.beginPath(); g.arc(S / 2, S / 2, PV_R / cs * k, 0, 7); g.stroke(); g.setLineDash([]);
  if (st.ring) { g.beginPath(); st.ring.forEach((p, n) => { const [x, y] = toC(p); n ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath();
    g.lineWidth = 4; g.strokeStyle = "rgba(0,0,0,.45)"; g.stroke(); g.lineWidth = 2.2; g.strokeStyle = "#FFD60A"; g.stroke(); }
  else { g.beginPath(); g.arc(S / 2, S / 2, 4, 0, 7); g.fillStyle = "#B02E1C"; g.fill(); }
}
function renderPriv(r) {
  const el = $("priv"); if (!el || state.loc !== r.id) return;
  if (!API) { el.hidden = true; return; }
  el.hidden = false; const st = PRIV[r.id], b = $("priv-b"), v = privVerdict(r);
  if (v.st === "wait") { b.innerHTML = skel(t("pv.wait")); return; }
  if (v.st === "na") { b.innerHTML = `<p class="mp-info">${esc(t("pv.err"))}${retryBtn("priv")}</p>`; return; }
  let h = `<p class="vw-head"><b>${esc(t(v.st === "good" ? "pv.head.good" : "pv.head.warn"))}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p>`;
  h += `<div class="sl-wrap"><figure class="sl-fig"><canvas id="pv-cv" role="img" aria-label="${esc(t("pv.alt"))}"></canvas><figcaption class="sl-leg">` +
    [["nb", PV_COL.nb], ["own", PV_COL.own], ["tree", PV_COL.tree]].map(([k, c]) => `<span><i style="background:${c}"></i>${esc(t("pv.c." + k))}</span>`).join("") + `<span><i class="pv-ring"></i>${esc(t("pv.c.r", { r: PV_R }))}</span></figcaption></figure>`;
  h += `<dl class="tp-stats sl-stats"><div><dt>${esc(t("pv.dn"))}</dt><dd>${st.dn === null ? "> 130 m" : fmt0(st.dn) + " m"}</dd><span>${esc(t(st.plot ? "pv.dnSub" : "pv.dnSubPt"))}</span></div>` +
    `<div><dt>${esc(t("pv.cnt", { r: PV_R }))}</dt><dd>${fmt0(st.n100)}</dd><span>${esc(tn("pv.own", st.nOwn))}</span></div>` +
    `<div><dt>${esc(t("pv.scr"))}</dt><dd>${fmt0(st.cover * 100)}%</dd><span>${esc(t(st.plot ? "pv.scrSub" : "pv.scrSubPt", { m: PV_BAND }))}</span></div></dl></div>`;
  if (!st.green) h += `<p class="mp-more">${esc(t("pv.noPhoto"))}</p>`;
  h += `${why(t("pv.note"))}<div class="mp-foot"><span>${esc(t("pv.src"))}</span></div>`;
  b.innerHTML = h; drawPriv($("pv-cv"), st);
}
// ---------- budowy w okolicy: rejestr wniosków, decyzji i zgłoszeń GUNB ----------
// indeks /permits (scripts/permits_index.py, odświeżany codziennie przy wdrożeniu) trzyma sprawy według jednostki i obrębu;
// obręby wokół pinezki i położenie działek daje ULDK GUGiK (CORS), więc liczymy to w przeglądarce
const def2180 = () => { const P = "EPSG:2180"; if (!proj4.defs(P)) proj4.defs(P, "+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs"); return P; };
const PERMITS = {}, PM_R = 500, PM_BUDGET = 140;
const PM_GROUPS = [["house", "#2F9E6E"], ["flats", "#2563EB"], ["business", "#E8590C"], ["other", "#8B95A7"], ["demo", "#D6336C"]];
const pmGroup = it => it.kind === "D" ? "demo" : it.cat === "I" ? "house" : it.cat === "XIII" ? "flats" : ["XVI", "XVII", "XVIII", "XIV"].includes(it.cat) ? "business" : "other";
const PM_CATS = ["I", "II", "III", "V", "VIII", "XIII", "XVI", "XVII", "XVIII", "XXV"];
const pmCat = it => PM_CATS.includes(it.cat) ? t("pm.c." + it.cat) : t("pm.cat", { c: it.cat || "?" });
const uldk = async q => { const tx = await (await fetch(`https://uldk.gugik.gov.pl/?${q}`)).text(); const l = tx.trim().split("\n"); return l[0].trim() === "0" && l[1] ? l[1].trim() : null; };
async function pool(items, n, f) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { await f(items[k], k); } catch (e) {} } })); }
async function loadPermits(r) {
  if (!API || !window.proj4 || PERMITS[r.id]) return;
  const st = PERMITS[r.id] = { busy: true, items: null, scanned: 0, total: 0 }; renderPermits(r);
  try {
    const meta = await fetch("permits/meta.json"); if (!meta.ok) { st.none = true; throw 0; } st.d = (await meta.json()).d;
    const crs = "EPSG:" + r.epsg, P = def2180(), [b0, b1, b2, b3] = r.bounds, X = b0 + r.pin[0] * (b2 - b0), Y = b3 - r.pin[1] * (b3 - b1);
    const toLL = proj4(crs, "EPSG:4326"), [px, py] = proj4(crs, P, [X, Y]), back = proj4(P, crs);
    // obręby: pinezka + punkty na okręgach 250 i 480 m
    const pts = [[0, 0]]; for (let a = 0; a < 8; a++) for (const d of [250, 480]) pts.push([Math.cos(a * Math.PI / 4) * d, Math.sin(a * Math.PI / 4) * d]);
    const regions = new Set();
    await pool(pts, 6, async ([dx, dy]) => { const [lo, la] = toLL.forward([X + dx, Y + dy]); const id = await uldk(`request=GetRegionByXY&xy=${lo},${la},4326&result=id`); if (id) regions.add(id.split("|")[0]); });
    // sprawy z indeksu dla tych obrębów
    const byUnit = {}; for (const g of regions) { const [u, o] = g.split("."); if (u && o) (byUnit[u] = byUnit[u] || new Set()).add(o); }
    const recs = [];
    for (const [u, obs] of Object.entries(byUnit)) {
      const res = await fetch(`permits/${u}.json`); if (!res.ok) continue; const j = await res.json();
      const files = j.chunks ? [...new Set([...obs].map(o => j.chunks[o]).filter(v => v !== undefined))] : [null];
      for (const f of files) { const d = f === null ? j : await (await fetch(`permits/${u}/${f}.json`)).json();
        for (const o of obs) for (const x of (d.o && d.o[o]) || []) recs.push({ u, o, x }); }
    }
    const cases = new Map();
    for (const { u, o, x } of recs) { const key = x[9] || `${u}.${o}.${x[0]}.${x[3]}`;
      if (!cases.has(key)) cases.set(key, { pid: [], kind: x[1], cat: x[2], date: x[3], desc: x[4], addr: x[5], kub: x[6], inv: x[7], src: x[8] });
      cases.get(key).pid.push(`${u}.${o}.${x[0]}`); }
    const all = [...cases.values()].sort((a, b) => b.date.localeCompare(a.date)); st.total = all.length;
    // położenie działek (ULDK), od najnowszych spraw, z limitem zapytań
    const geo = new Map(), want = all.slice(0, PM_BUDGET); st.items = []; let lastPaint = 0;
    const locate = async id => {
      if (geo.has(id)) return geo.get(id);
      let e = await uldk(`request=GetParcelById&id=${encodeURIComponent(id)}&result=geom_extent&srid=2180`);
      if (!e && id.includes(".AR_")) e = await uldk(`request=GetParcelById&id=${encodeURIComponent(id.replace(/\.AR_[^.]+/, ""))}&result=geom_extent&srid=2180`);
      const v = e ? e.split("|")[0].split(",").map(Number) : null; const c = v && v.length === 4 ? [(v[0] + v[2]) / 2, (v[1] + v[3]) / 2] : null; geo.set(id, c); return c;
    };
    await pool(want, 8, async it => {
      const c = await locate(it.pid[0]); st.scanned++; if (!c) return;
      const dist = Math.hypot(c[0] - px, c[1] - py); if (dist > PM_R) return;
      const [ux, uy] = back.forward(c); it.dist = Math.round(dist); it.x = (ux - b0) / 10; it.y = (b3 - uy) / 10; st.items.push(it);
      if (Date.now() - lastPaint > 700 && state.loc === r.id) { lastPaint = Date.now(); pmSort(st); renderPermits(r); if (state.layer === "permits") draw(); }
    });
    pmSort(st);
  } catch (e) { if (!st.none) st.error = true; st.items = st.items || []; }
  st.busy = false;
  if (state.loc === r.id) { renderPermits(r); if (VIEW[r.id] && VIEW[r.id].ok) renderView(r); if (state.layer === "permits" || state.layer === "view") { renderLegend(state.layer); draw(); } }
}
const pmSort = st => { st.items.sort((a, b) => b.date.localeCompare(a.date)); st.items.forEach((it, i) => { it.n = i + 1; }); };
function drawPermits(g, r, ox, oy, s) {
  const P = PERMITS[r.id]; if (!P || !P.items) return;
  const cx = ox + r.pin[0] * r.px * s, cy = oy + r.pin[1] * r.px * s;
  g.save(); g.setLineDash([6, 5]); g.lineWidth = 1.5; g.strokeStyle = "rgba(255,255,255,.7)"; g.beginPath(); g.arc(cx, cy, PM_R / 10 * s, 0, 7); g.stroke(); g.restore();
  for (const it of [...P.items].reverse()) {
    const x = ox + it.x * s, y = oy + it.y * s, col = PM_GROUPS.find(q => q[0] === pmGroup(it))[1];
    g.beginPath(); g.arc(x, y, 10, 0, 7); g.fillStyle = col; g.fill(); g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke();
    g.fillStyle = "#fff"; g.font = "600 10px 'JetBrains Mono', monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(it.n, x, y + .5);
  }
}
function renderPermits(r) {
  const el = $("permits"); if (!el || state.loc !== r.id) return;
  if (!API) { el.hidden = true; return; }
  el.hidden = false; const P = PERMITS[r.id], b = $("permits-b"); renderVerdict(r);
  if (!P) { b.innerHTML = skel(t("pm.idle")); return; }
  if (P.none || (P.error && !P.items.length)) { b.innerHTML = `<p class="mp-info">${esc(t(P.none ? "pm.noIndex" : "pm.error"))}${retryBtn("permits")}</p>`; return; }
  const items = P.items || [];
  const cnt = {}; items.forEach(it => { const g = pmGroup(it); cnt[g] = (cnt[g] || 0) + 1; });
  let h = `<p class="pm-sum">${esc(P.busy ? t("pm.searching", { a: P.scanned, b: Math.min(P.total, PM_BUDGET) }) : t(items.length ? "pm.sum" : "pm.none", { n: items.length }))}</p>`;
  if (items.length) h += `<div class="pm-chips">${PM_GROUPS.filter(g => cnt[g[0]]).map(g => `<span class="cls"><i style="background:${g[1]}"></i>${esc(t("pm.g." + g[0]))}: ${cnt[g[0]]}</span>`).join("")}</div>`;
  const big = items.filter(it => it.kind !== "D" && (it.cat === "XIII" || ["XVI", "XVII", "XVIII"].includes(it.cat))).sort((a, b) => a.dist - b.dist)[0];
  if (big) h += `<div class="pm-alert">${esc(t("pm.nearestBig", { what: pmCat(big), d: big.dist }))}</div>`;
  h += `<ol class="pm-list">` + items.slice(0, 30).map(it => `<li><span class="pm-n" style="background:${PM_GROUPS.find(q => q[0] === pmGroup(it))[1]}">${it.n}</span><div>` +
    `<b>${esc(t("pm.k." + it.kind))} · ${esc(pmCat(it))}</b><span class="pm-meta">${it.dist} m · ${esc(dateFmt(it.date))} · ${esc(t(it.src === "z" ? "pm.srcZ" : "pm.srcP"))}${it.kub >= 20 ? ` · ${fmt0(it.kub)} m³` : ""}</span>` +
    `<span class="pm-desc">${esc(it.desc)}</span>${it.addr || it.inv ? `<span class="pm-addr">${esc([it.addr, it.inv].filter(Boolean).join(" · "))}</span>` : ""}</div></li>`).join("") + `</ol>`;
  if (items.length > 30) h += `<p class="mp-more">${esc(t("pm.more", { n: items.length - 30 }))}</p>`;
  if (!P.busy && P.total > PM_BUDGET) h += `<p class="mp-more">${esc(t("pm.budget", { n: PM_BUDGET, t: P.total }))}</p>`;
  h += `<div class="mp-foot"><a href="#" id="pm-map">${esc(t("pm.showMap"))}</a><span>${esc(t("pm.disclaimer", { d: P.d ? dateFmt(P.d) : "—" }))}</span></div>`;
  b.innerHTML = h;
  $("pm-map").onclick = e => { e.preventDefault(); zoomTo(r.pin[0] * r.px, r.pin[1] * r.px, 2.2, true); setLayer("permits"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
}
// rzeźba terenu z LiDAR GUGiK w ~3 m (przez Workera, cache 30 dni), cieniowanie liczone w przeglądarce
const RELHI = {}, RK = 3;
async function loadReliefHi(r) {
  if (!API || !window.proj4 || RELHI[r.id] || !r.dem) return; const st = RELHI[r.id] = { busy: true };
  try {
    await loadScript("assets/vendor/geotiff-2.1.3.js");
    const P = def2180(), crs = "EPSG:" + r.epsg;
    if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
    const f = proj4(crs, P), [bx0, by0, bx1, by1] = r.bounds, pts = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(q => f.forward(q));
    const e0 = Math.floor(Math.min(...pts.map(q => q[0])) - 20), e1 = Math.ceil(Math.max(...pts.map(q => q[0])) + 20);
    const n0 = Math.floor(Math.min(...pts.map(q => q[1])) - 20), n1 = Math.ceil(Math.max(...pts.map(q => q[1])) + 20);
    const PX = 1300, res = await fetch(`api/nmt?bbox=${e0},${n0},${e1},${n1}&px=${PX}`);
    if (!res.ok) throw new Error("nmt " + res.status);
    const im = await (await GeoTIFF.fromArrayBuffer(await res.arrayBuffer())).getImage(), [ras] = await im.readRasters(), Wt = im.getWidth(), Ht = im.getHeight();
    const rx = (e1 - e0) / Wt, ry = (n1 - n0) / Ht, n = r.px, N = n * RK, cell = 10 / RK;
    const P0 = f.forward([bx0, by1]), PX1 = f.forward([bx1, by1]), PY1 = f.forward([bx0, by0]);    // afinicznie: na 4 km błąd < 1 m
    const z = new Float32Array(N * N); let bad = 0;
    for (let Y = 0; Y < N; Y++) for (let X = 0; X < N; X++) {
      const u = (X + 0.5) / N, v = (Y + 0.5) / N, E = P0[0] + (PX1[0] - P0[0]) * u + (PY1[0] - P0[0]) * v, No = P0[1] + (PX1[1] - P0[1]) * u + (PY1[1] - P0[1]) * v;
      const cx = (E - e0) / rx - 0.5, cy = (n1 - No) / ry - 0.5, x0 = Math.max(0, Math.min(Wt - 2, Math.floor(cx))), y0 = Math.max(0, Math.min(Ht - 2, Math.floor(cy))), wx = cx - x0, wy = cy - y0;
      const a = ras[y0 * Wt + x0], b = ras[y0 * Wt + x0 + 1], c = ras[(y0 + 1) * Wt + x0], d = ras[(y0 + 1) * Wt + x0 + 1];
      const val = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
      if (!(val > -100 && val < 3000)) { bad++; z[Y * N + X] = NaN; } else z[Y * N + X] = val;
    }
    if (bad > N * N * 0.05) throw new Error("nmt coverage");
    const lo = r.dem.min, span = Math.max(1, r.dem.max - r.dem.min), az = 315 * Math.PI / 180, alt = 45 * Math.PI / 180, ex = 1.6;
    const c = canvasN(N), x = c.getContext("2d"), out = x.createImageData(N, N), p = out.data, Z = i => (Number.isNaN(z[i]) ? lo : z[i]);
    for (let Y = 0; Y < N; Y++) for (let X = 0; X < N; X++) {
      const i = Y * N + X, xl = Math.max(0, X - 1), xr = Math.min(N - 1, X + 1), yu = Math.max(0, Y - 1), yd = Math.min(N - 1, Y + 1);
      const dzdx = (Z(Y * N + xr) - Z(Y * N + xl)) / ((xr - xl) * cell) * ex, dzdy = (Z(yd * N + X) - Z(yu * N + X)) / ((yd - yu) * cell) * ex;
      const slope = Math.atan(Math.hypot(dzdx, dzdy)), aspect = Math.atan2(dzdy, -dzdx);
      const hs = Math.max(0, Math.cos(alt) * Math.cos(slope) + Math.sin(alt) * Math.sin(slope) * Math.cos(az - aspect)), sh = 0.35 + 0.75 * hs;
      const t = Math.max(0, Math.min(255, Math.round((Z(i) - lo) / span * 255))), k = i * 4;
      for (let j = 0; j < 3; j++) p[k + j] = Math.min(255, LUT.relief[t * 4 + j] * sh); p[k + 3] = 255;
    }
    x.putImageData(out, 0, 0); st.c = c;
  } catch (e) { st.failed = true; }
  st.busy = false; if (state.loc === r.id) draw();
}
// ---------- temperatura: powierzchnia latem (Landsat 8/9 Collection 2 L2 z Microsoft Planetary Computer, CORS)
// i powietrze (archiwum ERA5-Land z Open-Meteo, CORS); liczone w przeglądarce, bez pośrednika
const PC = "https://planetarycomputer.microsoft.com/api/", LST = {}, CLIM = {}, LST_MAX = 6, LST_CHECK = 12;
// token SAS do COG-ów Landsat (konto landsateuwest, kontener landsat-c2): dwa adresy usługi dają ten sam rodzaj tokenu,
// a wersja „po kolekcji” potrafi przez kilka godzin zwracać 502 „Backend returned 400”, więc próbujemy obu
async function pcToken() {
  for (const path of ["sas/v1/token/landsateuwest/landsat-c2", "sas/v1/token/landsat-c2-l2"]) {
    try { const j = await (await fetch(PC + path)).json(); if (j && j.token) return j; } catch (e) { /* następny adres */ }
  }
  throw new Error("pc token");
}
const utmCrs = r => { const c = "EPSG:" + r.epsg; if (!proj4.defs(c)) proj4.defs(c, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`); return c; };
async function lsGrid(url, r, nearest) {          // pasmo sceny Landsat → siatka raportu n×n (afinicznie: na 4 km błąd < 1 m), NaN poza danymi
  const im = await (await GeoTIFF.fromUrl(url, { allowFullFile: false })).getImage(), gk = im.getGeoKeys() || {}, e = gk.ProjectedCSTypeGeoKey;
  const S = "EPSG:" + e; if (!proj4.defs(S)) proj4.defs(S, `+proj=utm +zone=${e % 100}${e > 32700 ? " +south" : ""} +datum=WGS84 +units=m +no_defs`);
  const f = proj4(utmCrs(r), S), [bx0, by0, bx1, by1] = r.bounds, P0 = f.forward([bx0, by1]), PX = f.forward([bx1, by1]), PY = f.forward([bx0, by0]), P1 = f.forward([bx1, by0]);
  const [ox, oy] = im.getOrigin(), [rx, ry0] = im.getResolution(), ry = Math.abs(ry0), W = im.getWidth(), H = im.getHeight();
  const xs = [P0, PX, PY, P1].map(p => (p[0] - ox) / rx), ys = [P0, PX, PY, P1].map(p => (oy - p[1]) / ry);
  const c0 = Math.max(0, Math.floor(Math.min(...xs)) - 2), c1 = Math.min(W, Math.ceil(Math.max(...xs)) + 2), r0 = Math.max(0, Math.floor(Math.min(...ys)) - 2), r1 = Math.min(H, Math.ceil(Math.max(...ys)) + 2);
  const n = r.px, out = new Float32Array(n * n).fill(NaN); if (c1 - c0 < 2 || r1 - r0 < 2) return out;
  const [src] = await im.readRasters({ window: [c0, r0, c1, r1], samples: [0] }), w = c1 - c0, h = r1 - r0;
  for (let Y = 0; Y < n; Y++) for (let X = 0; X < n; X++) {
    const u = (X + 0.5) / n, v = (Y + 0.5) / n, E = P0[0] + (PX[0] - P0[0]) * u + (PY[0] - P0[0]) * v, N = P0[1] + (PX[1] - P0[1]) * u + (PY[1] - P0[1]) * v;
    const fx = (E - ox) / rx - c0 - 0.5, fy = (oy - N) / ry - r0 - 0.5;
    if (nearest) { const ix = Math.round(fx), iy = Math.round(fy); if (ix >= 0 && iy >= 0 && ix < w && iy < h) out[Y * n + X] = src[iy * w + ix]; continue; }
    const ix = Math.floor(fx), iy = Math.floor(fy); if (ix < 0 || iy < 0 || ix + 1 >= w || iy + 1 >= h) continue;
    const i = iy * w + ix, a = src[i], b = src[i + 1], c = src[i + w], d = src[i + w + 1]; if (!a || !b || !c || !d) continue;
    const dx = fx - ix, dy = fy - iy; out[Y * n + X] = ((a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy) * 0.00341802 + 149 - 273.15;   // kelwiny → °C
  }
  return out;
}
// temperatura z Landsata (~5 MB, kilka sekund) dopiero gdy panel zbliża się do ekranu, przy warstwie „Temperatura” albo przy PDF
let lstIO = null;
function lazyLst(r) {
  renderTemp(r); if (lstIO) lstIO.disconnect();
  if (LST[r.id] || !("IntersectionObserver" in window)) return loadLst(r);
  lstIO = new IntersectionObserver(es => { if (!es.some(e => e.isIntersecting)) return; lstIO.disconnect(); lstIO = null; if (state.loc === r.id) loadLst(r); }, { rootMargin: "800px 0px" });
  lstIO.observe($("tp-b"));
}
async function loadLst(r) {
  if (!window.proj4 || LST[r.id]) return;
  const st = LST[r.id] = { busy: true }; renderTemp(r);
  try {
    await loadScript("assets/vendor/geotiff-2.1.3.js");
    const crs = utmCrs(r), [bx0, by0, bx1, by1] = r.bounds, ll = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(p => proj4(crs, "EPSG:4326", p));
    const bbox = [Math.min(...ll.map(p => p[0])), Math.min(...ll.map(p => p[1])), Math.max(...ll.map(p => p[0])), Math.max(...ll.map(p => p[1]))];
    const y1 = new Date().getUTCFullYear(), body = { collections: ["landsat-c2-l2"], bbox, datetime: `${y1 - 4}-06-01T00:00:00Z/${y1}-08-31T23:59:59Z`, limit: 250,
      query: { "eo:cloud_cover": { lt: 50 }, platform: { in: ["landsat-8", "landsat-9"] } }, sortby: [{ field: "properties.eo:cloud_cover", direction: "asc" }],
      fields: { include: ["id", "properties.datetime", "assets.qa_pixel.href", "assets.lwir11.href"], exclude: ["links", "geometry", "bbox", "stac_extensions", "stac_version", "type", "collection"] } };   // tylko potrzebne pola: ~80 kB zamiast ~3,3 MB
    const [sr, tk] = await Promise.all([fetch(PC + "stac/v1/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(x => x.json()),
      pcToken()]);
    const seen = new Set(), cand = (sr.features || []).filter(f => /-0[678]-/.test(f.properties.datetime.slice(4, 8)))
      .filter(f => { const d = f.properties.datetime.slice(0, 10); if (seen.has(d)) return false; seen.add(d); return true; }).slice(0, LST_CHECK);
    const sign = u => u + (u.includes("?") ? "&" : "?") + tk.token, n = r.px, NN = n * n, ok = []; st.pending = 0;
    for (let i = 0; i < cand.length && ok.length < LST_MAX; i += 3) {
      await Promise.all(cand.slice(i, i + 3).map(async f => {
        const qa = await lsGrid(sign(f.assets.qa_pixel.href), r, true); let good = 0;
        const m = new Uint8Array(NN); for (let k = 0; k < NN; k++) { const q = qa[k]; if (q === q && !(q & 1) && (q & 192) && !(q & 58)) { m[k] = 1; good++; } }   // czyste niebo albo woda, bez chmur, cieni i śniegu
        if (good < NN * 0.9 || ok.length + st.pending >= LST_MAX) return;
        st.pending++;
        const T = await lsGrid(sign(f.assets.lwir11.href), r, false); let s = 0, c = 0;
        for (let k = 0; k < NN; k++) if (m[k] && T[k] === T[k]) { s += T[k]; c++; } else T[k] = NaN;
        st.pending--; if (c > NN * 0.85) ok.push({ d: f.properties.datetime.slice(0, 10), id: f.id, T, mean: s / c });
      }));
      st.checked = Math.min(cand.length, i + 3); renderTemp(r);
    }
    if (ok.length < 2) { st.none = true; throw 0; }
    ok.sort((p, q) => p.d.localeCompare(q.d));
    // średnia z różnic względem średniej sceny: dzień z upałem i chłodniejszy dzień ważą tak samo, a luki po chmurach nie przesuwają wyniku
    const M = ok.reduce((s, o) => s + o.mean, 0) / ok.length, sum = new Float32Array(NN), cnt = new Uint8Array(NN);
    ok.forEach(o => { for (let k = 0; k < NN; k++) if (o.T[k] === o.T[k]) { sum[k] += o.T[k] - o.mean; cnt[k]++; } });
    const g = new Float32Array(NN); for (let k = 0; k < NN; k++) g[k] = M + (cnt[k] ? sum[k] / cnt[k] : 0);
    const px = r.pin[0] * n, py = r.pin[1] * n, ring = (a, rad) => { let s = 0, c = 0; for (let Y = Math.max(0, Math.floor(py - rad)); Y <= Math.min(n - 1, Math.ceil(py + rad)); Y++) for (let X = Math.max(0, Math.floor(px - rad)); X <= Math.min(n - 1, Math.ceil(px + rad)); X++) if ((X + 0.5 - px) ** 2 + (Y + 0.5 - py) ** 2 <= rad * rad && a[Y * n + X] === a[Y * n + X]) { s += a[Y * n + X]; c++; } return c ? s / c : NaN; };
    const sorted = Float32Array.from(g).sort(), pc = q => sorted[Math.min(NN - 1, Math.round(q * (NN - 1)))];
    const pt = ring(g, 3), near = ring(g, 50), lo = pc(0.02), hi = Math.max(pc(0.98), lo + 1);
    let below = 0; for (let k = 0; k < NN; k++) if (g[k] < pt) below++;
    const u8 = new Uint8Array(NN); for (let k = 0; k < NN; k++) u8[k] = Math.max(0, Math.min(255, Math.round((g[k] - lo) / (hi - lo) * 255)));
    Object.assign(st, { ok: true, g, u8, lo, hi, pt, near, aoi: M, p5: pc(0.05), p95: pc(0.95), rank: below / NN,
      scenes: ok.map(o => ({ d: o.d, id: o.id, aoi: o.mean, pt: ring(o.T, 3) })) });
  } catch (e) { if (!st.none) st.failed = true; }
  st.busy = false;
  if (state.loc === r.id) { renderTemp(r); if (state.layer === "heat") { renderLegend("heat"); draw(); } }
}
async function loadClimate(r) {                   // klimat z ostatnich 10 pełnych lat; skrót zapamiętany w przeglądarce (dane zmieniają się raz w roku)
  if (CLIM[r.id]) return renderClimate(r);
  const y1 = new Date().getUTCFullYear() - 1, y0 = y1 - 9, key = `landsight.clim.${y1}.${r.lat.toFixed(2)},${r.lon.toFixed(2)}`;
  try { const c = JSON.parse(ls.get(key) || "null"); if (c && c.v === 1) { CLIM[r.id] = c; return renderClimate(r); } } catch (e) {}
  CLIM[r.id] = { busy: true }; renderClimate(r);
  try {
    const j = await (await fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${r.lat.toFixed(4)}&longitude=${r.lon.toFixed(4)}&start_date=${y0}-01-01&end_date=${y1}-12-31&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min&timezone=Europe%2FBerlin&models=era5_land`)).json();
    const D = j.daily, mo = Array.from({ length: 12 }, () => [0, 0, 0, 0]), yr = {}; let hot = 0, summer = 0, frost = 0, ice = 0, trop = 0, s = 0, c = 0;
    D.time.forEach((d, i) => { const a = D.temperature_2m_mean[i], mx = D.temperature_2m_max[i], mn = D.temperature_2m_min[i]; if (a == null || mx == null || mn == null) return;
      const m = mo[+d.slice(5, 7) - 1]; m[0] += a; m[1] += mx; m[2] += mn; m[3]++; s += a; c++; const y = d.slice(0, 4); (yr[y] = yr[y] || [0, 0])[0] += a; yr[y][1]++;
      if (mx >= 30) hot++; if (mx >= 25) summer++; if (mn < 0) frost++; if (mx < 0) ice++; if (mn >= 20) trop++; });
    const ny = Object.keys(yr).length; if (!c || ny < 5) throw 0;
    const years = Object.entries(yr).sort().map(([y, v]) => ({ y: +y, t: +(v[0] / v[1]).toFixed(2) }));
    const C = { v: 1, y0, y1, mean: +(s / c).toFixed(2), months: mo.map(m => [m[0] / m[3], m[1] / m[3], m[2] / m[3]].map(v => +v.toFixed(2))), years,
      hot: +(hot / ny).toFixed(1), summer: +(summer / ny).toFixed(1), frost: +(frost / ny).toFixed(1), ice: +(ice / ny).toFixed(1), trop: +(trop / ny).toFixed(1), elev: j.elevation };
    CLIM[r.id] = C; ls.set(key, JSON.stringify(C));
  } catch (e) { CLIM[r.id] = { failed: true }; setTimeout(() => { if (CLIM[r.id] && CLIM[r.id].failed) delete CLIM[r.id]; }, 60000); }
  if (state.loc === r.id) renderClimate(r);
}
const degC = (v, d = 1) => `${fmt(v, d)} °C`, sgnC = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v), 1)} °C`;
function renderTemp(r) {
  const b = $("tp-b"); if (!b || state.loc !== r.id) return; $("temp-row").hidden = false;
  const st = LST[r.id];
  if (!st || st.busy) { b.innerHTML = skel(st && st.checked ? t("tp.checking", { a: st.checked }) : t("tp.loading")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t(st.none ? "tp.none" : "tp.error"))}${st.none ? "" : retryBtn("lst")}</p>`; return; }
  const d = st.pt - st.aoi, cls = Math.abs(d) < 0.5 ? "same" : d > 0 ? "warm" : "cool";
  const pos = v => Math.max(0, Math.min(100, (v - st.lo) / (st.hi - st.lo) * 100)).toFixed(1);
  let h = `<div class="tp-top"><div class="tp-big"><b class="num">${esc(degC(st.pt))}</b><span>${esc(t("tp.at", { n: st.scenes.length }))}</span></div>` +
    `<span class="tp-diff ${cls}">${esc(cls === "same" ? t("tp.same") : t(d > 0 ? "tp.warmer" : "tp.cooler", { d: sgnC(d) }))}</span></div>`;
  h += `<div class="tp-scale"><div class="tp-bar" style="background:linear-gradient(90deg,${[0, 51, 102, 133, 173, 214, 255].map(i => `rgb(${LUT.lst[i * 4]},${LUT.lst[i * 4 + 1]},${LUT.lst[i * 4 + 2]})`).join(",")})"></div>` +
    [["aoi", st.aoi, t("tp.mAoi")], ["near", st.near, t("tp.mNear")], ["pt", st.pt, t("tp.mPt")]].map(([k, v, l]) => `<span class="tp-m ${k}" style="left:${pos(v)}%" title="${esc(l)}: ${esc(degC(v))}"></span>`).join("") +
    `<div class="tp-ends"><span>${esc(degC(st.lo, 0))}</span><span>${esc(degC(st.hi, 0))}</span></div></div>`;
  h += `<dl class="tp-stats"><div><dt>${esc(t("tp.mNear"))}</dt><dd>${esc(degC(st.near))}</dd></div><div><dt>${esc(t("tp.mAoi"))}</dt><dd>${esc(degC(st.aoi))}</dd></div>` +
    `<div><dt>${esc(t("tp.cool5"))}</dt><dd>${esc(degC(st.p5))}</dd></div><div><dt>${esc(t("tp.hot5"))}</dt><dd>${esc(degC(st.p95))}</dd></div></dl>`;
  const S = st.scenes, W = 420, H = 150, m = { l: 34, r: 8, t: 10, b: 24 }, all = S.flatMap(s => [s.pt, s.aoi]).filter(v => v === v);
  const v0 = Math.floor(Math.min(...all) / 5) * 5, v1 = Math.ceil(Math.max(...all) / 5) * 5 || v0 + 5, X = i => m.l + (i + 0.5) * (W - m.l - m.r) / S.length, Y = v => m.t + (1 - (v - v0) / Math.max(1, v1 - v0)) * (H - m.t - m.b);
  let g = ""; for (let v = v0; v <= v1; v += 5) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${m.l - 6}" y="${Y(v) + 3.5}" text-anchor="end">${v}°</text>`;
  S.forEach((s, i) => { const x = X(i); g += `<g><title>${esc(dateFmt(s.d))}: ${esc(t("tp.mPt"))} ${esc(degC(s.pt))}, ${esc(t("tp.mAoi"))} ${esc(degC(s.aoi))}</title>` +
    (s.pt === s.pt ? `<line x1="${x}" x2="${x}" y1="${Y(s.aoi)}" y2="${Y(s.pt)}" stroke="var(--ink-3)" stroke-width="1.5"/>` : "") +
    `<circle cx="${x}" cy="${Y(s.aoi)}" r="4" fill="var(--sunk)" stroke="var(--ink-3)" stroke-width="1.5"/>` + (s.pt === s.pt ? `<circle cx="${x}" cy="${Y(s.pt)}" r="5" fill="var(--bad)" stroke="var(--surface)" stroke-width="1.5"/>` : "") +
    `<text x="${x}" y="${H - 7}" text-anchor="middle">${s.d.slice(8, 10)}.${s.d.slice(5, 7)}.${s.d.slice(2, 4)}</text></g>`; });
  h += `<div class="clegend"><span><i class="tp-i pt"></i>${esc(t("tp.mPt"))}</span><span><i class="tp-i aoi"></i>${esc(t("tp.mAoi"))}</span></div><div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("tp.aria"))}">${g}</svg></div>`;
  h += `<p class="tp-note">${esc(t("tp.note", { p: fmt0(Math.max(1, Math.min(99, st.rank * 100))) }))}</p><div class="mp-foot"><a href="#" id="tp-map">${esc(t("tp.showMap"))}</a><span>${esc(t("tp.src"))}</span></div>`;
  b.innerHTML = h; renderVerdict(r);
  $("tp-map").onclick = e => { e.preventDefault(); setLayer("heat"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
}
function renderClimate(r) {
  const b = $("cl-b"); if (!b || state.loc !== r.id) return; $("temp-row").hidden = false;
  const C = CLIM[r.id];
  if (!C || C.busy) { b.innerHTML = skel(t("cl.loading")); return; }
  if (C.failed) { b.innerHTML = `<p class="mp-info">${esc(t("cl.error"))}${retryBtn("clim")}</p>`; return; }
  $("cl-sub").textContent = `ERA5-Land · ${C.y0}–${C.y1}`;
  const mn = k => new Date(2020, k, 15).toLocaleDateString(loc(), { month: "short" }).replace(".", ""), mw = C.months.reduce((a, m, k) => m[0] > C.months[a][0] ? k : a, 0), mc = C.months.reduce((a, m, k) => m[0] < C.months[a][0] ? k : a, 0);
  const h5 = C.years.slice(0, 5), t5 = C.years.slice(-5), dT = t5.reduce((s, y) => s + y.t, 0) / t5.length - h5.reduce((s, y) => s + y.t, 0) / h5.length;
  let h = `<div class="tp-top"><div class="tp-big"><b class="num">${esc(degC(C.mean))}</b><span>${esc(t("cl.mean", { a: C.y0, b: C.y1 }))}</span></div></div>`;
  h += `<dl class="tp-stats"><div><dt>${esc(t("cl.hot"))}</dt><dd>${esc(fmt(C.hot))}</dd></div><div><dt>${esc(t("cl.summer"))}</dt><dd>${esc(fmt(C.summer))}</dd></div>` +
    `<div><dt>${esc(t("cl.frost"))}</dt><dd>${esc(fmt(C.frost))}</dd></div><div><dt>${esc(t("cl.ice"))}</dt><dd>${esc(fmt(C.ice))}</dd></div></dl>`;
  const W = 420, H = 170, m = { l: 34, r: 8, t: 12, b: 24 }, lo = Math.floor(Math.min(...C.months.map(x => x[2])) / 5) * 5, hi = Math.ceil(Math.max(...C.months.map(x => x[1])) / 5) * 5;
  const X = k => m.l + (k + 0.5) * (W - m.l - m.r) / 12, Y = v => m.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - m.t - m.b);
  let g = ""; for (let v = lo; v <= hi; v += 5) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"${v === 0 ? ' stroke-width="1.5"' : ""}/><text x="${m.l - 6}" y="${Y(v) + 3.5}" text-anchor="end">${v}°</text>`;
  g += `<path d="${C.months.map((x, k) => (k ? "L" : "M") + X(k).toFixed(1) + " " + Y(x[1]).toFixed(1)).join(" ")} ${C.months.slice().reverse().map((x, k) => "L" + X(11 - k).toFixed(1) + " " + Y(x[2]).toFixed(1)).join(" ")} Z" fill="var(--series-2)" opacity=".22"/>`;
  g += `<path d="${C.months.map((x, k) => (k ? "L" : "M") + X(k).toFixed(1) + " " + Y(x[0]).toFixed(1)).join(" ")}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round"/>`;
  g += C.months.map((x, k) => `<g><title>${esc(mn(k))}: ${esc(t("cl.tip", { a: degC(x[0]), mx: degC(x[1]), mn: degC(x[2]) }))}</title><circle cx="${X(k)}" cy="${Y(x[0])}" r="3.5" fill="var(--series-1)" stroke="var(--surface)" stroke-width="1.5"/><text x="${X(k)}" y="${H - 7}" text-anchor="middle">${esc(mn(k))}</text></g>`).join("");
  h += `<div class="clegend"><span><i></i>${esc(t("cl.lMean"))}</span><span><i class="tp-i band"></i>${esc(t("cl.lBand"))}</span></div><div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("cl.aria"))}">${g}</svg></div>`;
  h += `<p class="tp-note">${esc(t("cl.note", { w: mn(mw), tw: degC(C.months[mw][0]), c: mn(mc), tc: degC(C.months[mc][0]), d: sgnC(dT), a: C.y0, b: C.y1 }))}</p>`;
  h += `<div class="mp-foot"><span>${esc(t("cl.src"))}</span></div>`;
  b.innerHTML = h;
}
// ---------- widok na góry: horyzont z modelu terenu, widoczne szczyty i to, co może je zasłonić ----------
// teren: do 2 km LiDAR GUGiK z raportu (NMT, bez budynków i drzew), dalej Copernicus GLO-30 (przez Workera: bucket bez CORS)
// w przeglądach 120 m (do 15 km) i 240 m (do 150 km); krzywizna Ziemi i refrakcja k = 0,13; szczyty z GeoNames (scripts/peaks_index.py)
const VIEW = {}, VW = { peaks: null, eye: 1.7 }, VW_MAX = 150000, VW_NEAR = 1950, VW_MID = 15000, VW_RAYS = 1440, VW_DIST = [30, 50, 100, 200, 500];
const EARTH = 6371000, drop = d => d * d / (2 * EARTH) * 0.87, D2R = Math.PI / 180;
const VW_EYES = [1.7, 4.5, 7.5, 10.5], VW_H = { house: 9, flats: 15, business: 12, other: 8 };   // typowe wysokości: dom 2 kondygnacje, blok 4–5 kondygnacji, hala
function vwDest(la, lo, az, d) {                  // punkt w odległości d (m) i azymucie az (rad) od (la, lo)
  const p1 = la * D2R, dl = d / EARTH, sp = Math.sin(p1) * Math.cos(dl) + Math.cos(p1) * Math.sin(dl) * Math.cos(az), p2 = Math.asin(sp);
  return [p2 / D2R, lo + Math.atan2(Math.sin(az) * Math.sin(dl) * Math.cos(p1), Math.cos(dl) - Math.sin(p1) * sp) / D2R];
}
function vwInv(la, lo, la2, lo2) {                // [odległość m, azymut rad]
  const p1 = la * D2R, p2 = la2 * D2R, dl = (lo2 - lo) * D2R;
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return [2 * EARTH * Math.asin(Math.min(1, Math.sqrt(a))), (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) + 2 * Math.PI) % (2 * Math.PI)];
}
const gloUrl = (la, lo) => { const t = `Copernicus_DSM_COG_10_N${String(la).padStart(2, "0")}_00_E${String(lo).padStart(3, "0")}_00_DEM`; return "api/proxy?u=" + encodeURIComponent(`https://copernicus-dem-30m.s3.amazonaws.com/${t}/${t}.tif`); };
async function gloTile(la, lo, level) {           // cały przegląd kafla 1°×1° (jeden blok COG)
  try { const tf = await GeoTIFF.fromUrl(gloUrl(la, lo), { allowFullFile: false }), im = await tf.getImage(Math.min(level, (await tf.getImageCount()) - 1));
    const [d] = await im.readRasters({ samples: [0] }); return { W: im.getWidth(), H: im.getHeight(), d }; }
  catch (e) { return null; }
}
function vwSampler(st) {                          // wysokość terenu w (la, lo) w odległości d od obserwatora; NaN gdy brak danych
  return (la, lo, d, gx, gy) => {
    if (d < VW_NEAR && gx >= 0 && gy >= 0 && gx < st.n - 1 && gy < st.n - 1) {
      const x0 = gx | 0, y0 = gy | 0, wx = gx - x0, wy = gy - y0, a = st.dem, n = st.n, i = y0 * n + x0;
      return st.z0 + ((a[i] * (1 - wx) + a[i + 1] * wx) * (1 - wy) + (a[i + n] * (1 - wx) + a[i + n + 1] * wx) * wy) * st.zk;
    }
    const k = Math.floor(la) * 1000 + Math.floor(lo), t = (d < VW_MID && st.t2.get(k)) || st.t3.get(k); if (!t) return NaN;
    const fx = (lo - Math.floor(lo)) * t.W - 0.5, fy = (Math.floor(la) + 1 - la) * t.H - 0.5;
    const x0 = Math.max(0, Math.min(t.W - 2, Math.floor(fx))), y0 = Math.max(0, Math.min(t.H - 2, Math.floor(fy))), wx = Math.min(1, Math.max(0, fx - x0)), wy = Math.min(1, Math.max(0, fy - y0)), i = y0 * t.W + x0;
    const v = (t.d[i] * (1 - wx) + t.d[i + 1] * wx) * (1 - wy) + (t.d[i + t.W] * (1 - wx) + t.d[i + t.W + 1] * wx) * wy;
    return v > -500 ? v : NaN;
  };
}
function vwRay(st, az, maxD, zeye) {              // największy tangens kąta wzniesienia wzdłuż promienia (do maxD) i odległość tego punktu
  const z = st.z, g = az + st.conv, sx = Math.sin(g) / 10, sy = Math.cos(g) / 10; let best = -1, bd = 0, d = 15;
  while (d < maxD) {
    const near = d < VW_NEAR, [la, lo] = vwDest(st.lat, st.lon, az, d), h = z(la, lo, d, st.px + d * sx, st.py - d * sy);
    if (h === h) { const tn = (h - drop(d) - zeye) / d; if (tn > best) { best = tn; bd = d; } }
    d += near ? 10 : d < VW_MID ? 60 : Math.min(240, 120 + d / 1000);
  }
  return [best, bd];
}
async function loadView(r) {
  if (!API || !window.proj4 || !r.dem || VIEW[r.id]) return;
  const st = VIEW[r.id] = { busy: true }; renderView(r);
  try {
    if (!VW.peaks) VW.peaks = (await (await fetch("data/peaks.json")).json()).p;
    await loadScript("assets/vendor/geotiff-2.1.3.js");
    const [lon, lat] = pinLonLat(r), crs = utmCrs(r), [x0, y0] = proj4("EPSG:4326", crs, [lon, lat]), [xn, yn] = proj4("EPSG:4326", crs, [lon, lat + 0.01]);
    Object.assign(st, { lat, lon, z0: r.dem.min, zk: (r.dem.max - r.dem.min) / 255, zg: r.dem.at, n: r.px, px: r.pin[0] * r.px, py: r.pin[1] * r.px, conv: Math.atan2(xn - x0, yn - y0) });
    // szczyty, które mogą wystawać ponad poziom oka (z zapasem na wyższe okna)
    const zTop = st.zg + VW_EYES[VW_EYES.length - 1];
    const cand = []; for (const p of VW.peaks) { if (p[2] < st.zg + 120 || Math.abs(p[0] - lat) > 1.4 || Math.abs(p[1] - lon) > 2.2) continue;
      const [d, az] = vwInv(lat, lon, p[0], p[1]); if (d < 2500 || d > VW_MAX || p[2] - drop(d) <= zTop + d * 0.002) continue; cand.push({ name: p[3], ele: p[2], lat: p[0], lon: p[1], d, az }); }
    st.cand = cand.length;
    if (!cand.length) { st.none = true; throw 0; }
    const need3 = new Set(), need2 = new Set(), key = (la, lo) => Math.floor(la) * 1000 + Math.floor(lo);
    for (const c of cand) for (let d = 0; d <= c.d; d += 4000) { const [la, lo] = vwDest(lat, lon, c.az, d); need3.add(key(la, lo)); }
    for (let a = 0; a < 16; a++) for (const d of [0, 7000, VW_MID]) { const [la, lo] = vwDest(lat, lon, a * Math.PI / 8, d); need2.add(key(la, lo)); need3.add(key(la, lo)); }
    st.t2 = new Map(); st.t3 = new Map(); st.tiles = need2.size + need3.size; st.loaded = 0;
    const jobs = [...[...need2].map(k => [k, 2, st.t2]), ...[...need3].map(k => [k, 3, st.t3])];
    await pool(jobs, 4, async ([k, lv, m]) => { const t = await gloTile(Math.floor(k / 1000), k % 1000, lv); if (t) m.set(k, t); st.loaded++; if (state.loc === r.id && st.loaded % 3 === 0) renderView(r); });
    st.dem = comp.id === r.id && comp.dem ? comp.dem : await loadGray(AK(r, "dem.png"), asset(r, "dem.png"));
    st.z = vwSampler(st); st.cands = cand;
    vwCompute(st);
    st.ok = true;
  } catch (e) { if (!st.none) { st.failed = true; console.warn(e); } }
  st.busy = false;
  if (state.loc === r.id) { renderView(r); if (state.layer === "view") { renderLegend("view"); draw(); } }
}
function vwCompute(st) {                          // przeliczenie dla wybranej wysokości okna (dane terenu zostają w pamięci)
  const zeye = st.zg + VW.eye; st.eye = VW.eye;
  const hor = new Float32Array(VW_RAYS), hd = new Float32Array(VW_RAYS);
  for (let i = 0; i < VW_RAYS; i++) { const [b, d] = vwRay(st, i / VW_RAYS * 2 * Math.PI, VW_MAX, zeye); hor[i] = Math.atan(b) / D2R; hd[i] = d; }
  const vis = [];
  for (const c of st.cands) {
    // wierzchołek: wyższa z wysokości GeoNames i modelu (las na szczycie); zasłonięcie sprawdzamy do kilkuset metrów przed nim, bo model 120–240 m spłaszcza kopułę szczytu
    if (c.zt === undefined) { const h = st.z(c.lat, c.lon, c.d, -1, -1); c.zt = Math.max(c.ele, h === h ? h : 0); }
    const tp = (c.zt - drop(c.d) - zeye) / c.d, [before] = vwRay(st, c.az, c.d - Math.max(300, c.d * 0.04), zeye), m = (Math.atan(tp) - Math.atan(before)) / D2R;
    if (m > -Math.max(0.05, Math.atan(25 / c.d) / D2R)) vis.push({ ...c, ang: Math.atan(tp) / D2R, base: Math.atan(before) / D2R, margin: m });
  }
  vis.sort((a, b) => b.ele - a.ele);
  // kierunki widoku: widoczne szczyty pogrupowane po azymucie (przerwa > 12°)
  const byAz = vis.slice().sort((a, b) => a.az - b.az), sectors = [];
  for (const v of byAz) { const s = sectors[sectors.length - 1]; if (s && (v.az - s.a1) / D2R <= 12) { s.a1 = v.az; s.peaks.push(v); } else sectors.push({ a0: v.az, a1: v.az, peaks: [v] }); }
  if (sectors.length > 1 && (2 * Math.PI - sectors[sectors.length - 1].a1 + sectors[0].a0) / D2R <= 12) { const l = sectors.pop(); sectors[0].peaks.unshift(...l.peaks); sectors[0].a0 = l.a0 - 2 * Math.PI; }
  sectors.forEach(s => { s.top = s.peaks.reduce((a, b) => (b.ele > a.ele ? b : a)); s.n = s.peaks.length; });
  sectors.sort((a, b) => b.top.ele - a.top.ele);
  // co zasłoni najwyższy widoczny szczyt: wysokość budynku (nad gruntem w tym miejscu) w odległości d w jego kierunku
  const main = sectors[0];
  if (main) {
    const p = main.top, g = p.az + st.conv, sx = Math.sin(g) / 10, sy = Math.cos(g) / 10;
    main.block = VW_DIST.map(d => { const h = st.z(0, 0, d, st.px + d * sx, st.py - d * sy), zg = h === h ? h : st.zg;
      const top = Math.max(0, zeye + d * Math.tan(p.ang * D2R) - zg); return { d, top, base: Math.min(top, Math.max(0, zeye + d * Math.tan(Math.max(p.base, -2) * D2R) - zg)) }; });
  }
  Object.assign(st, { hor, hd, vis, sectors, main });
}
const vwAzName = a => t("vw.dir." + ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((a / D2R) % 360) / 45) % 8]);
function vwBlockAt(st, d) {                       // interpolacja wysokości zasłaniającej dla dowolnej odległości (do 500 m)
  const B = st.main && st.main.block; if (!B) return null;
  let i = 0; while (i < B.length - 2 && d > B[i + 1].d) i++; const a = B[i], b = B[i + 1], u = Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d)));
  return { top: a.top + (b.top - a.top) * u, base: a.base + (b.base - a.base) * u };
}
function vwPermits(r, st) {                       // sprawy budowlane w kierunku widoku i czy typowy budynek tej kategorii może go zasłonić
  const P = PERMITS[r.id]; if (!P || !P.items || !st.sectors) return [];
  const out = [];
  for (const it of P.items) {
    if (it.kind === "D" || !it.dist || it.dist > PM_R) continue;
    const ga = Math.atan2(it.x - st.px, st.py - it.y), az = (ga - st.conv + 4 * Math.PI) % (2 * Math.PI);
    const sec = st.sectors.find(s => { const pad = Math.min(15 * D2R, Math.max(4 * D2R, Math.atan(40 / Math.max(it.dist, 1)))); let a = az; if (a < s.a0 - pad) a += 2 * Math.PI; return a >= s.a0 - pad && a <= s.a1 + pad; });
    if (!sec) continue;
    const hgt = VW_H[pmGroup(it)] || 8, b = sec === st.main ? vwBlockAt(st, it.dist) : null;
    out.push({ it, sec, hgt, risk: b ? (hgt >= b.top ? "full" : hgt >= b.base ? "part" : "low") : "dir" });
  }
  return out.sort((a, b) => a.it.dist - b.it.dist);
}
function renderView(r) {
  const el = $("view"); if (!el || state.loc !== r.id) return;
  if (!API || !r.dem) { el.hidden = true; return; }
  el.hidden = false; const b = $("view-b"), st = VIEW[r.id];
  if (!st || st.busy) { b.innerHTML = skel(st && st.tiles ? t("vw.loadingN", { a: st.loaded, b: st.tiles }) : t("vw.loading")); return; }
  if (st.none) { b.innerHTML = `<p class="mp-info">${esc(t("vw.noneRange"))}</p>`; return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("vw.error"))}${retryBtn("view")}</p>`; return; }
  const eyes = `<div class="vw-eyes" role="group" aria-label="${esc(t("vw.eyeAria"))}">${VW_EYES.map((e, i) => `<button type="button" class="chip" data-eye="${e}" aria-pressed="${e === st.eye}">${esc(t("vw.eye." + i))}</button>`).join("")}</div>`;
  let h = eyes;
  if (!st.sectors.length) {
    h += `<p class="vw-head"><b>${esc(t("vw.noneVisible"))}</b></p><p class="mp-info">${esc(t("vw.noneWhy", { n: fmt0(st.cand) }))}</p>`;
  } else {
    const m = st.main, p = m.top;
    h += `<p class="vw-head"><b>${esc(t("vw.yes", { n: st.vis.length }))}</b> ${esc(t("vw.main", { p: p.name, e: fmt0(p.ele), d: fmt(p.d / 1000, 0), dir: vwAzName(p.az) }))}</p>`;
    if (st.sectors.length > 1) h += `<p class="mp-more">${esc(t("vw.other"))} ${st.sectors.slice(1, 4).map(s => `${esc(s.top.name)} (${fmt0(s.top.ele)} m, ${fmt(s.top.d / 1000, 0)} km, ${esc(vwAzName(s.top.az))})`).join(" · ")}</p>`;
  }
  h += vwPanorama(st);
  if (st.main) {
    const B = st.main.block;
    h += `<h4 class="vw-h4">${esc(t("vw.blockTitle", { p: st.main.top.name }))}</h4><table class="vw-tab"><thead><tr><th>${esc(t("vw.dist"))}</th><th>${esc(t("vw.hPart"))}</th><th>${esc(t("vw.hFull"))}</th></tr></thead><tbody>` +
      B.map(x => `<tr><td>${x.d} m</td><td>${esc(t("vw.from", { h: fmt(x.base, 1) }))}</td><td>${esc(t("vw.from", { h: fmt(x.top, 1) }))}</td></tr>`).join("") + `</tbody></table>`;
    h += `<p class="tp-note">${esc(t("vw.blockNote", { h1: fmt(B[2].top, 0) }))}</p>`;
    const P = PERMITS[r.id], pv = vwPermits(r, st);
    if (P && P.busy) h += `<p class="tp-note">${esc(t("vw.pmWait"))}</p>`;
    else if (P && P.items) h += pv.length ? `<h4 class="vw-h4">${esc(t("vw.pmTitle"))}</h4><ul class="vw-pm">${pv.slice(0, 8).map(x => `<li class="${x.risk}"><span class="pm-n">${x.it.n}</span><div><b>${esc(t("pm.k." + x.it.kind))} · ${esc(pmCat(x.it))}</b><small>${x.it.dist} m · ${esc(t("vw.risk." + x.risk, { h: fmt0(x.hgt) }))}</small></div></li>`).join("")}</ul>`
      : `<p class="mp-info">${esc(t("vw.pmNone"))}</p>`;
    const mz = st.mpzp;
    if (mz && mz.length) h += `<h4 class="vw-h4">${esc(t("vw.mpTitle"))}</h4><ul class="vw-mp">${mz.map(z => { const c = mpClass(z.symbol); return `<li><span class="mp-sym ${c ? c.kind : ""}">${esc(z.symbol || "—")}</span><div><b>${z.d} m</b> · ${esc(z.desc || (c ? t("mp.c." + c.code) : ""))}${c ? `<small>${esc(t("mp.v." + c.kind))}</small>` : ""}</div></li>`; }).join("")}</ul>`;
    else if (mz === null) h += `<p class="tp-note">${esc(t("vw.mpWait"))}</p>`;
  }
  h += `<div class="mp-foot"><a href="#" id="vw-map">${esc(t("vw.showMap"))}</a><span>${esc(t("vw.src"))}</span></div>`;
  b.innerHTML = h; renderVerdict(r);
  b.querySelectorAll("[data-eye]").forEach(x => x.onclick = () => { VW.eye = +x.dataset.eye; vwCompute(st); renderView(r); if (state.layer === "view") { renderLegend("view"); draw(); } });
  $("vw-map").onclick = e => { e.preventDefault(); zoomTo(r.pin[0] * r.px, r.pin[1] * r.px, 1.6, true); setLayer("view"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
  if (st.main && st.mpzp === undefined) vwMpzp(r, st);
}
async function vwMpzp(r, st) {                    // przeznaczenie terenu w kierunku szczytu (plan miejscowy co 150 m)
  st.mpzp = null; const p = st.main.top, out = [];
  for (const d of [120, 270, 450]) {
    const [la, lo] = vwDest(st.lat, st.lon, p.az, d);
    try { const j = await (await fetch(`api/mpzp?lat=${la.toFixed(6)}&lon=${lo.toFixed(6)}`)).json(); const z = j.zones && j.zones[0]; if (z && !out.some(q => q.symbol === z.symbol)) out.push({ d, symbol: z.symbol, desc: z.desc }); } catch (e) {}
  }
  st.mpzp = out; if (state.loc === r.id) renderView(r);
}
function vwPanorama(st) {                         // panorama 360°: linia horyzontu (przewyższenie) i podpisane szczyty
  const W = 1080, H = 236, top = 52, base = H - 26, hor = st.hor, lo = Math.min(-0.5, ...hor), hi = Math.max(1, ...hor) + 0.4;
  const X = a => (a / (2 * Math.PI)) * W, Y = v => top + (1 - (v - lo) / (hi - lo)) * (base - top);
  let d = `M0 ${base}`; for (let i = 0; i < VW_RAYS; i += 2) d += ` L${(i / VW_RAYS * W).toFixed(1)} ${Y(hor[i]).toFixed(1)}`; d += ` L${W} ${Y(hor[0]).toFixed(1)} L${W} ${base} Z`;
  let g = `<rect x="0" y="0" width="${W}" height="${base}" fill="url(#vw-sky)"/><path d="${d}" fill="var(--vw-land)"/>`;
  g += `<line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--ink-3)" stroke-dasharray="3 5" opacity=".6"/>`;
  for (const s of st.sectors) g += `<rect x="${X(Math.max(0, s.a0 - 2 * D2R))}" y="${top - 4}" width="${Math.max(4, X(s.a1 - s.a0 + 4 * D2R))}" height="3" rx="1.5" fill="var(--accent)"/>`;
  const labels = []; for (const v of st.vis.slice().sort((a, b) => b.ele - a.ele)) if (labels.length < 14 && !labels.some(l => Math.abs(l.az - v.az) < 5 * D2R)) labels.push(v);
  const rows = [[], [], []];                       // podpisy w trzech rzędach, bez nakładania
  for (const v of labels.sort((a, b) => b.ele - a.ele)) {
    const x = X(v.az), txt = `${v.name} ${fmt0(v.ele)}`, w = txt.length * 6.1 + 10, x0 = Math.max(0, Math.min(W - w, x - w / 2)), ri = rows.findIndex(r => r.every(q => x0 + w < q[0] || x0 > q[1]));
    if (ri < 0) continue; rows[ri].push([x0, x0 + w]); const y = Y(v.ang), ty = 14 + ri * 13;
    g += `<line x1="${x}" x2="${x}" y1="${y - 3}" y2="${ty + 3}" stroke="var(--ink-2)" stroke-width=".8" opacity=".55"/><circle cx="${x}" cy="${y}" r="2.5" fill="var(--ink)"/><text x="${x0 + w / 2}" y="${ty}" text-anchor="middle" class="vw-pk">${esc(txt)}</text>`;
  }
  ["N", "NE", "E", "SE", "S", "SW", "W", "NW"].forEach((k, i) => { g += `<text x="${X(i * Math.PI / 4) + (i ? 0 : 8)}" y="${H - 8}" text-anchor="middle">${esc(t("vw.dir." + k))}</text>`; });
  return `<div class="vw-pano"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("vw.panoAria"))}"><defs><linearGradient id="vw-sky" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--vw-sky1)"/><stop offset="1" stop-color="var(--vw-sky2)"/></linearGradient></defs>${g}</svg></div><p class="vw-cap">${esc(t("vw.panoCap", { e: fmt(st.eye, 1) }))}</p>`;
}
function drawView(g, r, ox, oy, s) {              // klin w kierunku widocznych gór i odległości z wysokością zasłaniającą
  const st = VIEW[r.id]; if (!st || !st.ok) return;
  const cx = ox + r.pin[0] * r.px * s, cy = oy + r.pin[1] * r.px * s, R = r.px * s * 1.5;
  g.save();
  st.sectors.forEach((sc, i) => { const a0 = sc.a0 + st.conv - 3 * D2R - Math.PI / 2, a1 = sc.a1 + st.conv + 3 * D2R - Math.PI / 2;
    g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a0, a1); g.closePath(); g.fillStyle = i ? "rgba(255,255,255,.14)" : "rgba(88,166,255,.26)"; g.fill();
    g.lineWidth = 1.5; g.strokeStyle = i ? "rgba(255,255,255,.55)" : "rgba(130,190,255,.95)"; g.stroke(); });
  if (st.main) {
    const a = st.main.top.az + st.conv, sx = Math.sin(a), sy = -Math.cos(a);
    g.setLineDash([6, 5]); g.lineWidth = 2; g.strokeStyle = "#fff"; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + sx * R, cy + sy * R); g.stroke(); g.setLineDash([]);
    g.font = "600 11px Inter, sans-serif"; g.textBaseline = "middle";
    for (const b of st.main.block) { if (b.d < 100) continue; const x = cx + sx * b.d / 10 * s, y = cy + sy * b.d / 10 * s; if (x < 0 || y < 0 || x > size || y > sizeH) continue;
      g.beginPath(); g.arc(x, y, 4, 0, 7); g.fillStyle = "#fff"; g.fill();
      const txt = `${b.d} m: ≥ ${fmt(b.top, 0)} m`, w = g.measureText(txt).width + 12; g.fillStyle = "rgba(13,21,36,.82)"; g.fillRect(x + 8, y - 10, w, 20); g.fillStyle = "#fff"; g.textAlign = "left"; g.fillText(txt, x + 14, y + 0.5); }
    const lx = Math.max(60, Math.min(size - 60, cx + sx * Math.min(R, size * 0.42))), ly = Math.max(24, Math.min(sizeH - 24, cy + sy * Math.min(R, size * 0.42)));
    const lab = `${st.main.top.name} · ${fmt(st.main.top.d / 1000, 0)} km`; g.font = "600 12.5px Inter, sans-serif"; const w = g.measureText(lab).width + 16;
    g.fillStyle = "rgba(36,64,214,.92)"; g.fillRect(lx - w / 2, ly - 12, w, 24); g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(lab, lx, ly + 0.5);
  }
  const pv = vwPermits(r, st);
  for (const x of pv) { const px = ox + x.it.x * s, py = oy + x.it.y * s; g.beginPath(); g.arc(px, py, 10, 0, 7); g.fillStyle = x.risk === "full" ? "#D6336C" : x.risk === "part" ? "#E8590C" : "#8B95A7"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke();
    g.fillStyle = "#fff"; g.font = "600 10px 'JetBrains Mono', monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(x.it.n, px, py + .5); }
  g.restore();
}
// ---------- osuwiska: System Osłony Przeciwosuwiskowej PIG-PIB (OGC API Features INSPIRE „Zagrożenia geologiczne”, CORS) ----------
// ObservedEvent = zarejestrowane osuwiska, HazardArea = tereny zagrożone ruchami masowymi; granice w WGS84 rzutujemy na siatkę raportu
const SOPO = "https://inspire.pgi.gov.pl/ows/datasets/org.2.2cdb57ed-6490-4a04-af42-a030bb52cc2c_ogcapi/collections/", SLIDE = {};
async function sopoItems(coll, bbox) {
  let url = `${SOPO}${coll}/items?f=json&limit=500&bbox=${bbox.map(v => v.toFixed(5)).join(",")}`; const out = [];
  for (let i = 0; i < 8 && url; i++) {
    const res = await fetch(url); if (!res.ok) throw new Error("sopo " + res.status);
    const j = await res.json(); out.push(...(j.features || []));
    const nx = (j.links || []).find(l => l.rel === "next"); url = nx && (j.features || []).length ? nx.href : null;
  }
  return out;
}
async function loadSlide(r) {
  if (!window.proj4 || SLIDE[r.id]) return;
  const st = SLIDE[r.id] = { busy: true }; renderVerdict(r);
  try {
    const crs = utmCrs(r), [b0, b1, b2, b3] = r.bounds, inv = proj4(crs, "EPSG:4326"), fwd = proj4("EPSG:4326", crs);
    const ll = [[b0, b1], [b2, b1], [b0, b3], [b2, b3]].map(p => inv.forward(p));
    const bbox = [Math.min(...ll.map(p => p[0])), Math.min(...ll.map(p => p[1])), Math.max(...ll.map(p => p[0])), Math.max(...ll.map(p => p[1]))];
    const toGrid = fs => fs.filter(f => f.geometry).map(f => { const g = f.geometry, P = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      return P.map(poly => poly.map(ring => { const a = new Float32Array(ring.length * 2); ring.forEach((c, i) => { const [x, y] = fwd.forward(c); a[2 * i] = (x - b0) / 10; a[2 * i + 1] = (b3 - y) / 10; }); return a; })); });
    const [ev, hz] = await Promise.all([sopoItems("ObservedEvent", bbox), sopoItems("HazardArea", bbox)]);
    st.ev = toGrid(ev).flat(); st.hz = toGrid(hz).flat(); st.nEvF = ev.length; st.nHzF = hz.length;   // [wielokąt][pierścień]
    // wskaźniki pod pinezką: maska 400×400 i odległość do najbliższej granicy osuwiska
    const n = r.px, mask = polys => { const c = canvasN(n), x = c.getContext("2d", { willReadFrequently: true }); x.fillStyle = "#fff"; x.beginPath();
      polys.flat().forEach(ring => { x.moveTo(ring[0], ring[1]); for (let i = 2; i < ring.length; i += 2) x.lineTo(ring[i], ring[i + 1]); x.closePath(); }); x.fill("evenodd");
      const d = x.getImageData(0, 0, n, n).data, m = new Uint8Array(n * n); for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 127 ? 1 : 0; return m; };
    const me = mask(st.ev), mh = mask(st.hz), px = r.pin[0] * n, py = r.pin[1] * n;
    const at = (m, rad) => { for (let y = Math.floor(py - rad); y <= Math.ceil(py + rad); y++) for (let x = Math.floor(px - rad); x <= Math.ceil(px + rad); x++) if (x >= 0 && y >= 0 && x < n && y < n && (x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2 <= rad * rad && m[y * n + x]) return true; return false; };
    const dist = polys => { let best = Infinity; for (const poly of polys) for (const ring of poly) for (let i = 0; i + 3 < ring.length; i += 2) {
      const ax = ring[i], ay = ring[i + 1], bx = ring[i + 2], by = ring[i + 3], dx = bx - ax, dy = by - ay, u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + u * dx - px, ay + u * dy - py)); } return best * 10; };
    const share = (m, rad) => { let s = 0, c = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if ((x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2 <= rad * rad) { c++; s += m[y * n + x]; } return c ? s / c * 100 : 0; };
    const evPt = at(me, 1.5), hzPt = at(mh, 1.5), evD = evPt ? 0 : dist(st.ev), hzD = hzPt ? 0 : dist(st.hz);
    const near = st.ev.filter(p => dist([p]) <= 500).length;
    let evAoi = 0, hzAoi = 0; for (let i = 0; i < me.length; i++) { evAoi += me[i]; hzAoi += mh[i]; }
    Object.assign(st, { ok: true, evPt, hzPt, evD: Math.round(evD), hzD: Math.round(hzD), near, nEv: st.nEvF, nHz: st.nHzF, hz250: share(mh, 25), evHa: evAoi / 100, hzHa: hzAoi / 100 });
  } catch (e) { st.failed = true; setTimeout(() => { if (SLIDE[r.id] && SLIDE[r.id].failed) delete SLIDE[r.id]; }, 60000); }
  st.busy = false;
  if (state.loc === r.id) { renderVerdict(r); if (state.layer === "slide") { renderLegend("slide"); draw(); } }
}
function drawSlide(g, r, ox, oy, s) {             // granice wektorowo: ostre przy każdym przybliżeniu
  const st = SLIDE[r.id]; if (!st || !st.ok) return;
  const path = polys => { g.beginPath(); polys.flat().forEach(ring => { g.moveTo(ox + ring[0] * s, oy + ring[1] * s); for (let i = 2; i < ring.length; i += 2) g.lineTo(ox + ring[i] * s, oy + ring[i + 1] * s); g.closePath(); }); };
  g.save(); g.lineJoin = "round";
  path(st.hz); g.fillStyle = "rgba(255,183,3,.30)"; g.fill("evenodd"); g.lineWidth = 1.5; g.strokeStyle = "rgba(255,200,60,.95)"; g.stroke();
  path(st.ev); g.fillStyle = "rgba(230,57,70,.45)"; g.fill("evenodd"); g.lineWidth = 2; g.strokeStyle = "rgba(255,120,120,1)"; g.stroke();
  g.restore();
}
// ---------- nasłonecznienie (NMPT GUGiK: budynki i drzewa do 200 m, NMT raportu do ~2 km, dalej horyzont z modułu widoku) ----------
// Bezpośrednie słońce przy bezchmurnym niebie w punkcie na wysokości oka SUN.eye; rok liczony co 5 minut.
// Kryterium orientacyjne: rozporządzenie o warunkach technicznych (§ 13): 3 h słońca 21 marca i 21 września w godz. 7–17 (1,5 h w zabudowie śródmiejskiej).
const SUN = { eye: 1.7 }, SUNS = {}, SUN_BIN = 2;   // horyzont w przedziałach co 0,5°
const SUN_YEAR = 2025, SUN_STEP = 5;
function sunPos(ms, lat, lon) {                  // położenie Słońca (algorytm uproszczony, dokładność ~0,1°): [wysokość, azymut od północy] w stopniach
  const d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * D2R, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R, e = (23.439 - 0.00000036 * d) * D2R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * D2R - ra, la = lat * D2R;
  let alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(H)) / D2R;
  const az = (Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(H)) / D2R + 360) % 360;
  if (alt > -1) alt += 1.02 / Math.tan((alt + 10.3 / (alt + 5.11)) * D2R) / 60;   // refrakcja (Bennett)
  return [alt, az];
}
const sunOff = ms => {                           // przesunięcie czasu w Polsce (min): CEST od ostatniej niedzieli marca do ostatniej niedzieli października, 1:00 UTC
  const y = new Date(ms).getUTCFullYear(), last = m => { const x = Date.UTC(y, m + 1, 0); return x - new Date(x).getUTCDay() * 864e5 + 36e5; };
  return ms >= last(2) && ms < last(9) ? 120 : 60;
};
function sunParse(txt) {                         // ESRI ASCII z odpowiedzi multipart WCS
  const i = txt.indexOf("ncols"); if (i < 0) throw new Error("nmpt");
  const lines = txt.slice(i).split("\n"), h = {}; let k = 0;
  for (; k < 8; k++) { const m = /^\s*([a-zA-Z_]+)\s+(-?[\d.eE+-]+)\s*$/.exec(lines[k]); if (!m) break; h[m[1].toLowerCase()] = +m[2]; }
  const n = h.ncols * h.nrows, z = new Float32Array(n); let j = 0;
  for (; k < lines.length && j < n; k++) { const L = lines[k]; if (L.startsWith("--")) break; for (const v of L.trim().split(/\s+/)) if (v && j < n) z[j++] = +v; }
  if (j < n) throw new Error("nmpt short");
  const nd = h.nodata_value; if (nd !== undefined) for (let q = 0; q < n; q++) if (z[q] === nd) z[q] = NaN;
  return { w: h.ncols, h: h.nrows, x0: h.xllcorner, y1: h.yllcorner + h.nrows * h.cellsize, cs: h.cellsize, z };
}
async function loadSun(r) {
  if (!API || !window.proj4 || SUNS[r.id]) return state.loc === r.id && renderSun(r);
  const st = SUNS[r.id] = { busy: true }; renderSun(r); renderVerdict(r);
  try {
    const [lon, lat] = pinLonLat(r), P = def2180(), [X, Y] = proj4("EPSG:4326", P, [lon, lat]), [Xn, Yn] = proj4("EPSG:4326", P, [lon, lat + 0.01]);
    const crs = utmCrs(r), [ux, uy] = proj4("EPSG:4326", crs, [lon, lat]), [uxn, uyn] = proj4("EPSG:4326", crs, [lon, lat + 0.01]);
    Object.assign(st, { lat, lon, X: Math.round(X / 2) * 2, Y: Math.round(Y / 2) * 2, conv: Math.atan2(Xn - X, Yn - Y), uconv: Math.atan2(uxn - ux, uyn - uy) });
    const res = await fetch(`api/nmpt?x=${st.X}&y=${st.Y}`); if (!res.ok) throw new Error("nmpt " + res.status);
    st.g = sunParse(await res.text());
    if (r.dem) st.dem = await loadGray(AK(r, "dem.png"), asset(r, "dem.png")).catch(() => null);
    sunCompute(r, st); st.ok = true;
  } catch (e) { st.failed = true; console.warn(e); }
  st.busy = false;
  if (state.loc === r.id) { renderSun(r); renderVerdict(r); if (state.layer === "sun") setLayer("sun"); }
  loadPriv(r);
}
function sunHorizon(r, st, eye) {                // wysokość horyzontu (°) w przedziałach co 0,5° azymutu (od północy geograficznej)
  const N = 360 * SUN_BIN, hor = new Float32Array(N).fill(-90), src = new Uint8Array(N), G = st.g;
  const zAt = (x, y) => { const fx = (x - G.x0) / G.cs - 0.5, fy = (G.y1 - y) / G.cs - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy);
    if (x0 < 0 || y0 < 0 || x0 >= G.w - 1 || y0 >= G.h - 1) return NaN; const wx = fx - x0, wy = fy - y0, i = y0 * G.w + x0, z = G.z;
    return (z[i] * (1 - wx) + z[i + 1] * wx) * (1 - wy) + (z[i + G.w] * (1 - wx) + z[i + G.w + 1] * wx) * wy; };
  // grunt przy punkcie: najniższe pokrycie w promieniu 6 m (gdy pinezka trafi w dach albo koronę drzewa), nie wyżej niż NMT raportu + 1 m
  let zg = Infinity; for (let dy = -6; dy <= 6; dy += 2) for (let dx = -6; dx <= 6; dx += 2) { const v = zAt(st.X + dx, st.Y + dy); if (v === v && dx * dx + dy * dy <= 36) zg = Math.min(zg, v); }
  const dem = r.dem && Number.isFinite(r.dem.at) ? r.dem.at : NaN; if (dem === dem && (zg === Infinity || zg > dem + 1)) zg = dem;
  // pinezka na budynku albo w koronie drzewa: promień pomija własny obiekt (ciągły obszar > 2,5 m nad gruntem od punktu, do 40 m),
  // więc liczymy słońce przy jego ścianach na wybranej wysokości
  const zp = zAt(st.X, st.Y); st.onObj = zp === zp && zp > zg + 2.5; st.zg = zg; const ze = zg + eye;
  const n = r.px, k = r.dem ? (r.dem.max - r.dem.min) / 255 : 0, px = r.pin[0] * n, py = r.pin[1] * n, cell = (r.bounds[2] - r.bounds[0]) / n;
  for (let i = 0; i < N; i++) {
    const a = (i + 0.5) / SUN_BIN * D2R; let best = -90, s = 0;
    const g = a + st.conv, sx = Math.sin(g), sy = Math.cos(g);
    let own = st.onObj;
    for (let d = own ? 1 : 4; d <= 198; d += d < 60 ? 1 : 2) { const v = zAt(st.X + d * sx, st.Y + d * sy); if (own) { if (v === v && v > zg + 2.5 && d < 40) continue; own = false; } if (v === v) { const b = Math.atan2(v - ze, d) / D2R; if (b > best) { best = b; s = 1; } } }
    if (st.dem) { const u = a + st.uconv, ex = Math.sin(u) / cell, ey = Math.cos(u) / cell;
      for (let d = 200; d < 3000; d += cell) { const gx = px + d * ex, gy = py - d * ey, x0 = gx | 0, y0 = gy | 0; if (x0 < 0 || y0 < 0 || x0 >= n - 1 || y0 >= n - 1) break;
        const v = r.dem.min + st.dem[y0 * n + x0] * k - drop(d), b = Math.atan2(v - ze, d) / D2R; if (b > best) { best = b; s = 2; } } }
    const V = VIEW[r.id]; if (V && V.ok && V.hor) { const j = Math.floor((i + 0.5) / N * V.hor.length) % V.hor.length; if (V.hor[j] > best) { best = V.hor[j]; s = 3; } }
    hor[i] = best; src[i] = s;
  }
  return { hor, src };
}
function sunCompute(r, st) {
  st.eye = SUN.eye; const { hor, src } = sunHorizon(r, st, SUN.eye); st.hor = hor; st.src = src;
  const day = (m, dd) => Math.round((Date.UTC(SUN_YEAR, m, dd) - Date.UTC(SUN_YEAR, 0, 1)) / 864e5);
  const D = 365, sun = new Float32Array(D), pot = new Float32Array(D), N = hor.length;
  const keyDays = { dec: day(11, 21), eq1: day(2, 21), eq2: day(8, 21), jun: day(5, 21) }, paths = {}, work = {};
  for (let i = 0; i < D; i++) {
    const t0 = Date.UTC(SUN_YEAR, 0, 1 + i), off = sunOff(t0 + 12 * 36e5), want = Object.keys(keyDays).find(x => keyDays[x] === i);
    if (want) { paths[want] = []; work[want] = 0; }
    for (let m = 0; m < 1440; m += SUN_STEP) {
      const [alt, az] = sunPos(t0 + (m + SUN_STEP / 2) * 6e4, st.lat, st.lon); if (alt <= 0) continue;
      const lit = alt > hor[Math.floor(az * SUN_BIN) % N]; pot[i] += SUN_STEP; if (lit) sun[i] += SUN_STEP;
      if (want) { const loc = (m + off) / 60; paths[want].push([az, alt, lit, loc]); if (lit && loc >= 7 && loc < 17) work[want] += SUN_STEP; }
    }
  }
  const mon = Array.from({ length: 12 }, (_, m) => { let a = 0, b = 0, c = 0; for (let i = 0; i < D; i++) if (new Date(Date.UTC(SUN_YEAR, 0, 1 + i)).getUTCMonth() === m) { a += sun[i]; b += pot[i]; c++; } return { sun: a / c / 60, pot: b / c / 60 }; });
  const tot = sun.reduce((a, b) => a + b, 0), totP = pot.reduce((a, b) => a + b, 0);
  st.res = { paths, mon, share: tot / totP, eq: (work.eq1 + work.eq2) / 2 / 60,
    dec: { sun: sun[keyDays.dec] / 60, pot: pot[keyDays.dec] / 60 }, jun: { sun: sun[keyDays.jun] / 60, pot: pot[keyDays.jun] / 60 },
    eqd: { sun: (sun[keyDays.eq1] + sun[keyDays.eq2]) / 120, pot: (pot[keyDays.eq1] + pot[keyDays.eq2]) / 120 } };
  // główna przeszkoda: najwyższy horyzont na drodze słońca zimą (azymuty 120–240°)
  let bi = -1; for (let i = 120 * SUN_BIN; i < 240 * SUN_BIN; i++) if (bi < 0 || hor[i] > hor[bi]) bi = i;
  st.res.block = { az: (bi + 0.5) / SUN_BIN, ang: hor[bi], src: src[bi] };
}
function sunVerdict(r) {
  const st = SUNS[r.id];
  if (!API) return null;
  if (!st || st.busy) return { k: "sun", st: "wait", txt: t("sun.wait") };
  if (!st.ok) return { k: "sun", st: "na", txt: t("sun.error"), retry: "sun" };
  const q = st.res, h = fmt(q.eq, 1);
  return q.eq >= 3 ? { k: "sun", st: "good", txt: t("vd.sunOk", { h, d: fmt(q.dec.sun, 1) }) }
    : q.eq >= 1.5 ? { k: "sun", st: "warn", txt: t("vd.sunMid", { h }) }
    : { k: "sun", st: "bad", txt: t("vd.sunLow", { h }) };
}
const sunMon = i => new Intl.DateTimeFormat(LANG, { month: "short", timeZone: "UTC" }).format(Date.UTC(2025, i, 15)).replace(".", "");
const sunH = v => t("sun.h", { h: fmt(v, 1) });
function sunChart(st) {                          // droga Słońca nad horyzontem (azymut 30–330°, wysokość 0–65°)
  const W = 520, H = 210, m = { l: 30, r: 8, t: 8, b: 22 }, a0 = 30, a1 = 330, h1 = 65;
  const X = a => m.l + (a - a0) / (a1 - a0) * (W - m.l - m.r), Y = v => m.t + (1 - Math.max(0, Math.min(h1, v)) / h1) * (H - m.t - m.b);
  let g = "";
  for (let v = 0; v <= 60; v += 15) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${m.l - 5}" y="${Y(v) + 3.5}" text-anchor="end">${v}°</text>`;
  [["NE", 45], ["E", 90], ["SE", 135], ["S", 180], ["SW", 225], ["W", 270], ["NW", 315]].forEach(([k, a]) => g += `<text x="${X(a)}" y="${H - 6}" text-anchor="middle">${esc(t("sun.c." + k))}</text>`);
  // horyzont: wypełnienie od dołu
  let d = `M${X(a0)},${Y(0)}`; for (let a = a0; a <= a1; a += 0.5) d += `L${X(a).toFixed(1)},${Y(st.hor[Math.floor(a * SUN_BIN) % st.hor.length]).toFixed(1)}`;
  g += `<path d="${d}L${X(a1)},${Y(0)}Z" fill="var(--sun-hz)" stroke="var(--ink-3)" stroke-width="1"/>`;
  const col = { jun: "var(--sun-jun)", eq1: "var(--sun-eq)", dec: "var(--sun-dec)" };
  for (const k of ["jun", "eq1", "dec"]) {
    const P = (st.res.paths[k] || []).filter(p => p[0] >= a0 && p[0] <= a1); let seg = "", prev = null;
    for (const p of P) { const pt = `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`; seg += (prev === null || prev !== p[2] ? `" /><path class="${p[2] ? "lit" : "sh"}" d="M` : "L") + pt; prev = p[2]; }
    g += `<g class="sun-p" style="--c:${col[k]}"><path d="M0,0${seg}" /></g>`;
    P.forEach(p => { const lt = p[3]; if (Math.abs(lt - Math.round(lt)) < 0.04 && Math.round(lt) % 3 === 0) g += `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="2.5" fill="${col[k]}"/><text class="sun-t" x="${X(p[0])}" y="${Y(p[1]) - 6}" text-anchor="middle">${Math.round(lt)}</text>`; });
  }
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("sun.aria"))}">${g}</svg></div>`;
}
function sunMonths(st) {
  const M = st.res.mon, W = 520, H = 120, m = { l: 26, r: 6, t: 8, b: 20 }, top = Math.ceil(Math.max(...M.map(x => x.pot)) / 4) * 4;
  const bw = (W - m.l - m.r) / 12, Y = v => m.t + (1 - v / top) * (H - m.t - m.b);
  let g = ""; for (let v = 0; v <= top; v += 4) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${m.l - 5}" y="${Y(v) + 3.5}" text-anchor="end">${v}</text>`;
  M.forEach((x, i) => { const cx = m.l + i * bw;
    g += `<g><title>${esc(t("sun.mTip", { m: sunMon(i), s: fmt(x.sun, 1), p: fmt(x.pot, 1) }))}</title><rect x="${cx + 3}" y="${Y(x.pot)}" width="${bw - 6}" height="${Y(0) - Y(x.pot)}" rx="2" fill="var(--sunk)"/>` +
      `<rect x="${cx + 3}" y="${Y(x.sun)}" width="${bw - 6}" height="${Y(0) - Y(x.sun)}" rx="2" fill="var(--sun-eq)"/><text x="${cx + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(sunMon(i))}</text></g>`; });
  return `<div class="clegend"><span><i class="tp-i" style="background:var(--sun-eq)"></i>${esc(t("sun.lMon"))}</span><span><i class="tp-i" style="background:var(--sunk)"></i>${esc(t("sun.lPot"))}</span></div><div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("sun.mAria"))}">${g}</svg></div>`;
}
function renderSun(r) {
  const el = $("sun"), b = $("sun-b"); if (!el || !b || state.loc !== r.id) return;
  el.hidden = !API; if (!API) return;
  const st = SUNS[r.id];
  if (!st || st.busy) { b.innerHTML = skel(t("sun.loading")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("sun.error"))}${retryBtn("sun")}</p>`; return; }
  const q = st.res, v = sunVerdict(r);
  let h = `<div class="vw-eyes" role="group" aria-label="${esc(t("vw.eyeAria"))}">${VW_EYES.map((e, i) => `<button type="button" class="chip" data-seye="${e}" aria-pressed="${e === st.eye}">${esc(t("vw.eye." + i))}</button>`).join("")}</div>`;
  h += `<p class="vw-head"><b>${esc(t("sun.head", { h: fmt(q.eq, 1) }))}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p>`;
  h += `<dl class="tp-stats sun-stats">${[["dec", q.dec], ["eq", q.eqd], ["jun", q.jun]].map(([k, x]) => `<div><dt>${esc(t("sun.d." + k))}</dt><dd>${esc(sunH(x.sun))}</dd><small>${esc(t("sun.of", { p: fmt(x.pot, 1) }))}</small></div>`).join("")}` +
    `<div><dt>${esc(t("sun.year"))}</dt><dd>${esc(fmt0(q.share * 100))}%</dd><small>${esc(t("sun.yearSub"))}</small></div></dl>`;
  const leg = `<div class="clegend"><span><i class="tp-i" style="background:var(--sun-jun)"></i>${esc(t("sun.d.jun"))}</span><span><i class="tp-i" style="background:var(--sun-eq)"></i>${esc(t("sun.d.eq"))}</span><span><i class="tp-i" style="background:var(--sun-dec)"></i>${esc(t("sun.d.dec"))}</span><span><i class="tp-i" style="background:var(--sun-hz)"></i>${esc(t("sun.lHz"))}</span></div>`;
  h += `<div class="sun-grid"><div>${leg}${sunChart(st)}</div><div>${sunMonths(st)}</div></div>`;
  const B = q.block; if (B.ang > 2) h += `<p class="tp-note">${esc(t("sun.block", { dir: vwAzName(B.az * D2R), a: fmt(B.ang, 0), src: t("sun.src." + B.src) }))}</p>`;
  if (st.onObj) h += `<p class="tp-note">${esc(t("sun.onObj"))}</p>`;
  h += `<p><button type="button" class="retry" data-sunmap="1">${esc(t("sun.onMap"))}</button></p>`;
  h += `${why(t("sun.note"))}<div class="mp-foot"><span>${esc(t("sun.srcLine"))}</span></div>`;
  b.innerHTML = h;
  b.querySelectorAll("[data-seye]").forEach(x => x.onclick = () => { SUN.eye = +x.dataset.seye; sunCompute(r, st); renderSun(r); renderVerdict(r); if (state.layer === "sun") draw(); });
  b.querySelector("[data-sunmap]").onclick = () => { setLayer("sun"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
}
// ---------- cienie na mapie: animacja słońca w wybranym dniu (NMPT GUGiK 400 × 400 m co 2 m, krok 15 min, czas polski) ----------
const SHD = { d: "", key: "", list: [], i: 0, fr: new Map() }, SHD_STEP = 15;
const shDate = () => SHD.d || new Date(Date.now() + sunOff(Date.now()) * 6e4).toISOString().slice(0, 10);
const shHm = lm => `${String(lm / 60 | 0).padStart(2, "0")}:${String(lm % 60).padStart(2, "0")}`;
function shList(r, st) {                         // chwile ze Słońcem nad horyzontem w wybranym dniu
  const k = r.id + "|" + shDate(); if (SHD.key === k) return SHD.list;
  const [y, m, d] = shDate().split("-").map(Number), t0 = Date.UTC(y, m - 1, d), off = sunOff(t0 + 12 * 36e5), L = [];
  // od wschodu (najpóźniej od 6:00) do 21:00 (albo do zachodu, gdy późniejszy); po zachodzie cała okolica w cieniu
  const A = []; for (let lm = 0; lm < 1440; lm += SHD_STEP) { const ms = t0 + (lm - off) * 6e4, [alt, az] = sunPos(ms, st.lat, st.lon); A.push({ lm, ms, alt, az }); }
  const up = A.filter(e => e.alt > 0.5), a0 = Math.min(360, up.length ? up[0].lm : 360), a1 = Math.max(1260, up.length ? up[up.length - 1].lm : 1260);
  for (const e of A) if (e.lm >= a0 && e.lm <= a1) L.push(e);
  SHD.key = k; SHD.list = L; SHD.fr.clear();
  // na start: bieżąca chwila (dziś za dnia), w pozostałe dni najwyższe Słońce
  const now = Date.now(); let i = L.length && now >= L[0].ms && now <= L[L.length - 1].ms + SHD_STEP * 6e4 ? L.findIndex(e => e.ms + SHD_STEP * 3e4 >= now) : -1;
  if (i >= 0 && L[i].alt <= 0.5 && up.length) i = -1;   // wieczorem po zachodzie: start w południe
  if (i < 0) { i = 0; L.forEach((e, j) => { if (e.alt > L[i].alt) i = j; }); }
  SHD.i = i; return L;
}
const shT = r => (r && state.layer === "sun" && SUNS[r.id] && SUNS[r.id].ok && shList(r, SUNS[r.id]).length > 1 ? SHD : null);
function shFrame(st, e) {                        // maska cienia: z każdej komórki idziemy w stronę Słońca; cień, gdy coś wystaje ponad promień
  let c = SHD.fr.get(e.ms); if (c) return c;
  if (e.alt <= 0.5) { const G = st.g; c = document.createElement("canvas"); c.width = G.w; c.height = G.h; const x = c.getContext("2d"); x.fillStyle = "rgba(12,18,44,.65)"; x.fillRect(0, 0, G.w, G.h); SHD.fr.set(e.ms, c); return c; }
  const G = st.g, w = G.w, h = G.h, z = G.z, g = e.az * D2R + st.conv, sx = Math.sin(g), sy = -Math.cos(g), m = Math.max(Math.abs(sx), Math.abs(sy));
  const dx = sx / m, dy = sy / m, rise = G.cs / m * Math.tan(e.alt * D2R);
  if (st.zmax === undefined) { st.zmax = -Infinity; for (const v of z) if (v > st.zmax) st.zmax = v; }
  c = document.createElement("canvas"); c.width = w; c.height = h;
  const cx = c.getContext("2d"), im = cx.createImageData(w, h), D = im.data, zmax = st.zmax;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const q = j * w + i, z0 = z[q]; if (z0 !== z0) continue;
    for (let k = 1; ; k++) {
      const hh = z0 + k * rise; if (hh > zmax) break;
      const x = Math.round(i + k * dx), y = Math.round(j + k * dy); if (x < 0 || y < 0 || x >= w || y >= h) break;
      if (z[y * w + x] > hh + 0.4) { const o = q * 4; D[o] = 12; D[o + 1] = 18; D[o + 2] = 44; D[o + 3] = 165; break; }
    }
  }
  cx.putImageData(im, 0, 0); SHD.fr.set(e.ms, c);
  if (SHD.fr.size > 120) SHD.fr.delete(SHD.fr.keys().next().value);
  return c;
}
function shGeom(r, st) {                         // narożniki okna NMPT (EPSG:2180) w pikselach siatki raportu
  if (st.c) return st.c; const G = st.g, f = proj4(def2180(), utmCrs(r)), [bx0, , , by1] = r.bounds;
  return st.c = [[G.x0, G.y1], [G.x0 + G.w * G.cs, G.y1], [G.x0, G.y1 - G.h * G.cs]].map(p => { const [X, Y] = f.forward(p); return [(X - bx0) / 10, (by1 - Y) / 10]; });
}
const shLit = (st, e) => e.alt > st.hor[Math.floor(e.az * SUN_BIN) % st.hor.length];
function drawShade(g, k, r, ox, oy, s) {
  const st = SUNS[r.id], S = shT(r); if (!S) return;
  const e = S.list[S.i], c = shGeom(r, st); drawAffine(g, k, shFrame(st, e), c, ox, oy, s);
  const [p0, p1, p2] = c.map(([x, y]) => [ox + x * s, oy + y * s]), p3 = [p1[0] + p2[0] - p0[0], p1[1] + p2[1] - p0[1]];
  g.save(); g.setLineDash([6, 5]); g.lineWidth = 1.5; g.strokeStyle = "rgba(255,255,255,.7)";
  g.beginPath(); g.moveTo(...p0); g.lineTo(...p1); g.lineTo(...p3); g.lineTo(...p2); g.closePath(); g.stroke(); g.setLineDash([]);
  if (e.alt <= 0.5) return g.restore();         // Słońce pod horyzontem: bez strzałki
  // kierunek Słońca od pinezki (azymut siatki UTM = azymut geograficzny + zbieżność)
  const n = r.px, px = ox + r.pin[0] * n * s, py = oy + r.pin[1] * n * s, a = e.az * D2R + st.uconv, L = Math.max(46, Math.min(120, 14 * s));
  const qx = px + Math.sin(a) * L, qy = py - Math.cos(a) * L;
  g.strokeStyle = "rgba(255,201,77,.9)"; g.lineWidth = 2; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(px, py); g.lineTo(qx, qy); g.stroke(); g.setLineDash([]);
  g.fillStyle = "#FFC94D"; g.strokeStyle = "#FFC94D"; g.lineWidth = 2;
  for (let j = 0; j < 8; j++) { const b = j * Math.PI / 4; g.beginPath(); g.moveTo(qx + Math.cos(b) * 12, qy + Math.sin(b) * 12); g.lineTo(qx + Math.cos(b) * 16, qy + Math.sin(b) * 16); g.stroke(); }
  g.beginPath(); g.arc(qx, qy, 8.5, 0, Math.PI * 2); g.fill(); g.restore();
}
// ---------- jakość powietrza: model CAMS Europe (Copernicus, ~10 km) przez Open-Meteo, ostatni pełny rok; skrót w localStorage ----------
// Normy roczne: WHO 2021 (PM2,5 5, PM10 15, NO2 10 µg/m³), UE od 2030 r. (10/20/20), obecne w Polsce (20/40/40); PM10 dobowe > 50 µg/m³ dopuszczalne 35 dni w roku.
const AIR = {}, AIR_N = { pm25: [5, 10, 20], pm10: [15, 20, 40], no2: [10, 20, 40] };
async function loadAir(r) {
  if (AIR[r.id]) return renderAir(r);
  const y = new Date().getUTCFullYear() - 1, key = `landsight.air.${y}.${r.lat.toFixed(2)},${r.lon.toFixed(2)}`;
  try { const c = JSON.parse(ls.get(key) || "null"); if (c && c.v === 1) { AIR[r.id] = c; return renderAir(r); } } catch (e) {}
  AIR[r.id] = { busy: true }; renderAir(r);
  try {
    const j = await (await fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${r.lat.toFixed(4)}&longitude=${r.lon.toFixed(4)}&hourly=pm2_5,pm10,nitrogen_dioxide&start_date=${y}-01-01&end_date=${y}-12-31&domains=cams_europe&timezone=Europe%2FWarsaw`)).json();
    const H = j.hourly, f = { pm25: "pm2_5", pm10: "pm10", no2: "nitrogen_dioxide" }, A = { v: 1, y, mon: Array.from({ length: 12 }, () => [0, 0]) }, day = {};
    for (const k in f) { let s = 0, c = 0; H[f[k]].forEach(v => { if (v != null) { s += v; c++; } }); if (c < 6000) throw new Error("air " + k); A[k] = +(s / c).toFixed(1); }
    H.time.forEach((d, i) => { const a = H.pm2_5[i], b = H.pm10[i]; if (a != null) { const m = A.mon[+d.slice(5, 7) - 1]; m[0] += a; m[1]++; } if (b != null) { const q = day[d.slice(0, 10)] || (day[d.slice(0, 10)] = [0, 0]); q[0] += b; q[1]++; } });
    A.mon = A.mon.map(m => +(m[0] / Math.max(1, m[1])).toFixed(1));
    A.smog = Object.values(day).filter(q => q[1] >= 18 && q[0] / q[1] > 50).length;
    AIR[r.id] = A; ls.set(key, JSON.stringify(A));
  } catch (e) { console.warn(e); AIR[r.id] = { failed: true }; }
  if (state.loc === r.id) { renderAir(r); renderVerdict(r); }
}
function airVerdict(r) {
  const A = AIR[r.id];
  if (!A || A.busy) return { k: "air", st: "wait", txt: t("air.loading") };
  if (A.failed) return { k: "air", st: "na", txt: t("air.error"), retry: "air" };
  const over = i => ["pm25", "pm10", "no2"].filter(k => A[k] > AIR_N[k][i]), bad = over(2), warn = over(1), v = { p: fmt(A.pm25, 0), d: A.smog };
  return bad.length || A.smog > 35 ? { k: "air", st: "bad", txt: t("vd.airBad", v) } : warn.length ? { k: "air", st: "warn", txt: t("vd.airWarn", v) } : { k: "air", st: "good", txt: t("vd.airOk", v) };
}
function renderAir(r) {
  const el = $("air"), b = $("air-b"); if (!el || !b || state.loc !== r.id) return; el.hidden = false;
  const A = AIR[r.id];
  if (!A || A.busy) { b.innerHTML = skel(t("air.loading")); return; }
  if (A.failed) { b.innerHTML = `<p class="mp-info">${esc(t("air.error"))}${retryBtn("air")}</p>`; return; }
  const v = airVerdict(r), lab = { pm25: LANG === "pl" ? "PM2,5" : "PM2.5", pm10: "PM10", no2: "NO₂" };
  let h = `<p class="vw-head"><b>${esc(t("air.head", { y: A.y }))}</b> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></p><dl class="tp-stats air-stats">`;
  for (const k of ["pm25", "pm10", "no2"]) { const [w, e] = AIR_N[k], x = A[k], st = x > AIR_N[k][2] ? "bad" : x > e ? "warn" : "good", mx = Math.max(x, AIR_N[k][2]) * 1.1;
    h += `<div><dt>${lab[k]} <small>µg/m³</small></dt><dd class="air-${st}">${esc(fmt(x, 1))}</dd><span class="air-bar" aria-hidden="true"><i style="width:${(x / mx * 100).toFixed(1)}%"></i><b style="left:${(w / mx * 100).toFixed(1)}%"></b><b style="left:${(e / mx * 100).toFixed(1)}%"></b></span><small>${esc(t("air.norm", { w, e }))}</small></div>`; }
  h += `<div><dt>${esc(t("air.smog"))}</dt><dd class="air-${A.smog > 35 ? "bad" : A.smog > 10 ? "warn" : "good"}">${A.smog}</dd><small>${esc(t("air.smogSub"))}</small></div></dl>`;
  const W = 960, H = 170, m = { l: 30, r: 8, t: 10, b: 22 }, top = Math.max(15, Math.ceil(Math.max(...A.mon) / 10) * 10), bw = (W - m.l - m.r) / 12, Y = q => m.t + (1 - q / top) * (H - m.t - m.b);
  let g = ""; for (let q = 0; q <= top; q += top > 40 ? 20 : 10) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(q)}" y2="${Y(q)}" stroke="var(--line)"/><text x="${m.l - 5}" y="${Y(q) + 3.5}" text-anchor="end">${q}</text>`;
  A.mon.forEach((q, i) => { const cx = m.l + i * bw; g += `<g><title>${esc(sunMon(i))}: ${esc(fmt(q, 1))} µg/m³</title><rect x="${cx + 3}" y="${Y(q)}" width="${bw - 6}" height="${Y(0) - Y(q)}" rx="2" fill="${q > 25 ? "var(--bad)" : q > 10 ? "var(--warn)" : "var(--good)"}"/><text x="${cx + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(sunMon(i))}</text></g>`; });
  g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(5)}" y2="${Y(5)}" stroke="var(--ink-2)" stroke-dasharray="4 3"/>`;
  h += `<p class="air-cap">${esc(t("air.mon"))}</p><div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("air.aria"))}">${g}</svg></div>`;
  const wi = (A.mon[0] + A.mon[1] + A.mon[11]) / 3, su = (A.mon[5] + A.mon[6] + A.mon[7]) / 3;
  if (su > 0 && wi / su >= 1.8) h += `<p class="tp-note">${esc(t("air.winter", { x: fmt(wi / su, 1) }))}</p>`;
  h += `${why(t("air.note"))}<div class="mp-foot"><span>${esc(t("air.src", { y: A.y }))}</span></div>`;
  b.innerHTML = h;
}
// ---------- okolica z OpenStreetMap (Overpass przez Workera /api/osm): linie energetyczne, obszary chronione, usługi ----------
const OSM = {};
// to samo zapytanie wysyła zapasowo Worker (worker/src/index.js, osmQuery): zmieniając je, zmień w obu miejscach
const osmQuery = (lat, lon) => { const A = `${(+lat).toFixed(4)},${(+lon).toFixed(4)}`; return `[out:json][timeout:25];
way["power"~"^(line|minor_line|cable)$"](around:700,${A});out tags geom;
(nwr["amenity"~"^(school|kindergarten|pharmacy|doctors|clinic|hospital|post_office)$"](around:1500,${A});
 nwr["shop"~"^(supermarket|convenience|bakery|greengrocer|general)$"](around:1500,${A});
 node["highway"="bus_stop"](around:1000,${A});
 node["railway"~"^(station|halt|tram_stop)$"](around:1500,${A});
 nwr["leisure"~"^(park|playground)$"](around:1000,${A}););out tags center 600;
is_in(${A})->.i;area.i["boundary"~"^(protected_area|national_park)$"];out tags;
(rel["boundary"~"^(protected_area|national_park)$"](around:2000,${A});way["boundary"~"^(protected_area|national_park)$"](around:2000,${A});
 rel["leisure"="nature_reserve"](around:2000,${A});way["leisure"="nature_reserve"](around:2000,${A}););out tags bb;
(way["highway"~"^(motorway|trunk|primary|secondary)$"](around:500,${A});way["railway"~"^(rail|tram)$"][!"service"](around:500,${A}););out tags geom;
way["aeroway"="runway"](around:5000,${A});out tags geom;`; };
// pas techniczny linii (połowa szerokości od osi, wartości ostrożne): 110 kV ~20 m, 220 kV ~30 m, 400 kV ~40 m
const OSM_ZONE = kv => kv >= 380 ? 40 : kv >= 200 ? 30 : 20;
const OSM_AM = [["stop", t => t.highway === "bus_stop" || t.railway === "tram_stop"], ["rail", t => t.railway === "station" || t.railway === "halt"],
  ["shop", t => !!t.shop], ["school", t => t.amenity === "school"], ["kinder", t => t.amenity === "kindergarten"],
  ["health", t => ["doctors", "clinic", "hospital"].includes(t.amenity)], ["pharm", t => t.amenity === "pharmacy"],
  ["post", t => t.amenity === "post_office"], ["park", t => t.leisure === "park" || t.leisure === "playground"]];
const OSM_COL = { hv: "#FF4D3D", mv: "#FFA62B", lv: "#FFE066", unk: "#C9D2E3" };
function osmNature(tg) {                          // rodzaj formy ochrony z tagów OSM
  const s = [tg.protection_title, tg.designation, tg["protection_title:pl"], tg.name, tg.ref].filter(Boolean).join(" ");
  if (+tg.protect_class >= 21 || /pomnik historii|unesco|kulturow|zabyt/i.test(s)) return null;   // ochrona kulturowa, nie przyrodnicza
  if (tg.boundary === "national_park" || tg.protect_class === "2" || /park narodowy/i.test(s)) return "np";
  if (/natura\s*2000/i.test(s) || /^PL[BH]\d/.test(tg.ref || "") || /PL[BH]\d{6}/.test(s)) return "n2k";
  if (/park krajobrazowy/i.test(s)) return "pk";                     // przed rezerwatem: parki bywają oznaczone leisure=nature_reserve
  if (/chronionego krajobrazu/i.test(s)) return "ock";
  if (tg.leisure === "nature_reserve" || /rezerwat/i.test(s)) return "nr";
  if (/użytek ekologiczny|zespół przyrodniczo/i.test(s)) return "ue";
  return "oth";
}
// kafel statycznego indeksu (scripts/osm_index.py, budowany przy wdrożeniu z wyciągu Geofabrik) w kształcie odpowiedzi Overpass;
// null = brak indeksu (wtedy Overpass). Promienie jak w osmQuery: linie 700 m, przystanki i parki 1 km, reszta usług 1,5 km, ochrona 2 km.
let osmMeta = null;
const OSM_R = { "highway=bus_stop": 1000, "leisure=park": 1000, "leisure=playground": 1000 };
const osmTiles = {};
// surowy kafel {m: meta, d: treść} albo null (brak indeksu); jeden fetch na kafel dla panelu „Okolica” i dojazdu
async function osmRaw(lat, lon) {
  const meta = osmMeta || (osmMeta = fetch("osm/meta.json?v=4").then(r => r.ok ? r.json() : null).catch(() => null));
  const m = await meta; if (!m || !m.dy || !Array.isArray(m.c) || !(m.v >= 2)) return null;   // v2: ze źródłami hałasu, v3: z drogami (D)
  const key = `${Math.floor(lat / m.dy)}_${Math.floor(lon / m.dx)}`;
  if (!(m.set || (m.set = new Set(m.c))).has(key)) return { m, d: {} };
  // ?v=: kafle są w pamięci przeglądarek przez dobę, nowy format nie może trafić na stary kafel
  const p = osmTiles[key] || (osmTiles[key] = fetch(`osm/${key}.json?v=4`).then(r => r.ok ? r.json() : null).catch(() => null));
  const d = await p; if (!d) { delete osmTiles[key]; return null; }
  return { m, d };
}
// drogi z indeksu w kształcie odpowiedzi Overpass (tagi, które czyta loadRoad); null = indeks bez dróg albo go nie ma
async function osmRoads(lat, lon) {
  const x = await osmRaw(lat, lon); if (!x || !(x.m.v >= 3)) return null;
  const E = (x.d.D || []).map(([highway, name, sf, priv, c]) => { const g = []; let px = 0, py = 0;
    for (let i = 0; i + 1 < c.length; i += 2) { px += c[i]; py += c[i + 1]; g.push({ lon: px / 1e5, lat: py / 1e5 }); }
    return { type: "way", tags: { highway, name, surface: sf === "p" ? "paved" : sf === "u" ? "unpaved" : "", access: priv ? "private" : "" }, geometry: g }; });
  return { t: x.m.t, elements: E };
}
async function osmTile(lat, lon) {
  const x = await osmRaw(lat, lon); if (!x) return null;
  const m = x.m, d = x.d, E = [];
  const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540, dist = ([x, y]) => Math.hypot((x - lon) * kx, (y - lat) * ky);
  (d.L || []).forEach(([voltage, power, name, g]) => E.push({ type: "way", tags: { power, voltage, name }, geometry: g.map(([x, y]) => ({ lat: y, lon: x })) }));
  (d.R || []).forEach(([k, ref, g]) => E.push({ type: "way", tags: k === "runway" ? { aeroway: k } : k === "rail" || k === "tram" ? { railway: k, ref } : { highway: k, ref }, geometry: g.map(([x, y]) => ({ lat: y, lon: x })) }));
  (d.P || []).forEach(([x, y, kv, name]) => { if (dist([x, y]) > (OSM_R[kv] || 1500)) return; const [k, v] = kv.split("="); E.push({ type: "node", lat: y, lon: x, tags: { [k]: v, name } }); });
  // ochrona przyrody: punkt w wielokącie (z otworami) → jak is_in; inaczej odległość od krawędzi ≤ 2 km
  const segD = (a, b) => { const P = [a, b].map(([x, y]) => [(x - lon) * kx, (y - lat) * ky]), [[ax, ay], [bx, by]] = P, dx = bx - ax, dy = by - ay,
    u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(ax + u * dx, ay + u * dy); };
  (d.A || []).forEach(([tags, polys]) => {
    let inside = false, dm = Infinity;
    for (const rings of polys) { let c = 0;
      for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c ^= 1;
        dm = Math.min(dm, segD(ring[j], ring[i]));
      }
      if (c) inside = true; }
    if (inside) E.push({ type: "area", tags }); else if (dm <= 2000) E.push({ type: "relation", tags });
  });
  return { t: m.t, elements: E };
}
async function loadOsm(r) {
  if (!API || !window.proj4 || OSM[r.id]) return state.loc === r.id && renderOsm(r);
  const st = OSM[r.id] = { busy: true }; renderOsm(r); renderVerdict(r);
  const offP = (async () => {                       // mapy hałasu GIOŚ równolegle i niezależnie od OSM
    const [lon, lat] = pinLonLat(r), fwd = proj4("EPSG:4326", utmCrs(r)), [b0, , , b3] = r.bounds;
    return nzOfficial(await noiseTile(lat, lon), lat, lon, 111320 * Math.cos(lat * Math.PI / 180), 110540, p => { const [X, Y] = fwd.forward([p.lon, p.lat]); return [(X - b0) / 10, (b3 - Y) / 10]; });
  })().catch(() => null);
  try {
    const [lon, lat] = pinLonLat(r);
    // najpierw prosto z Overpass (CORS, limit liczony na adres użytkownika), a gdy nie odpowie: Worker z cache i zapasowymi serwerami
    let j = await osmTile(lat, lon).catch(() => null);
    if (!j) try { const res = await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: osmQuery(lat, lon) }), signal: AbortSignal.timeout(15000) });
      const x = res.ok ? await res.json() : null; if (x && Array.isArray(x.elements) && !(x.remark && /runtime error|timed out/i.test(x.remark))) j = { t: x.osm3s && x.osm3s.timestamp_osm_base, elements: x.elements }; } catch (e) {}
    if (!j) { const res = await fetch(`api/osm?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&v=3`); if (!res.ok) throw new Error("osm " + res.status); j = await res.json(); }
    const E = j.elements || [];
    const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540, mx = p => [(p.lon - lon) * kx, (p.lat - lat) * ky];
    const fwd = proj4("EPSG:4326", utmCrs(r)), [b0, , , b3] = r.bounds, grid = p => { const [X, Y] = fwd.forward([p.lon, p.lat]); return [(X - b0) / 10, (b3 - Y) / 10]; };
    // linie: odległość od punktu do najbliższego odcinka, napięcie z tagu voltage (najwyższe z listy)
    st.lines = E.filter(e => e.type === "way" && e.tags && e.tags.power && e.geometry).map(e => {
      const kv = Math.max(0, ...String(e.tags.voltage || "").split(/[;,]/).map(v => Number(v) / 1000).filter(Number.isFinite));
      const cls = kv >= 100 ? "hv" : kv >= 1 ? "mv" : kv > 0 ? "lv" : e.tags.power === "minor_line" ? "lv" : e.tags.power === "cable" ? "unk" : kv ? "lv" : "unk";
      const P = e.geometry.map(mx); let d = Infinity;
      for (let i = 0; i + 1 < P.length; i++) { const [ax, ay] = P[i], [bx, by] = P[i + 1], dx = bx - ax, dy = by - ay, u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
        d = Math.min(d, Math.hypot(ax + u * dx, ay + u * dy)); }
      return { kv, cls, d: Math.round(d), cable: e.tags.power === "cable", name: e.tags.name || e.tags.operator || "", g: e.geometry.map(grid) };
    }).filter(l => l.d <= 700).sort((a, b) => a.d - b.d);
    // obszary chronione: zawierające punkt (is_in → "area") i w promieniu 2 km
    const nat = tg => ({ kind: osmNature(tg), name: tg.name || tg["name:pl"] || "" });
    const inside = E.filter(e => e.type === "area" && e.tags).map(e => nat(e.tags)).filter(a => a.kind);
    const seen = new Set(inside.map(a => a.name)), near = [];
    E.filter(e => (e.type === "relation" || e.type === "way") && e.tags && !e.tags.power && (e.tags.boundary === "protected_area" || e.tags.boundary === "national_park" || e.tags.leisure === "nature_reserve"))
      .forEach(e => { const a = nat(e.tags); if (!a.kind || (a.name && seen.has(a.name))) return; seen.add(a.name); near.push(a); });
    st.inside = inside; st.near = near;
    // usługi: najbliższy obiekt każdej kategorii i liczba w promieniu 1 km
    st.am = {};
    E.filter(e => e.tags && (e.type === "node" ? e.lat != null : e.center)).forEach(e => {
      const c = OSM_AM.find(([, f]) => f(e.tags)); if (!c || (e.tags.power)) return;
      const p = e.type === "node" ? e : e.center, [x, y] = mx(p), d = Math.round(Math.hypot(x, y)), k = c[0];
      const a = st.am[k] || (st.am[k] = { d: Infinity, name: "", n: 0, pts: [] });
      if (d <= 1000) a.n++; if (d < a.d) { a.d = d; a.name = e.tags.name || ""; } a.pts.push(grid(p));
    });
    // źródła hałasu: drogi główne, kolej i tramwaje do 500 m, pasy startowe ≥ 1800 m (bez trawiastych) do 5 km
    st.noise = [];
    E.filter(e => e.type === "way" && e.geometry && e.tags && !e.tags.power && !(e.tags.tunnel && e.tags.tunnel !== "no") && e.tags.covered !== "yes" && (NZ_L10[e.tags.highway] || NZ_L10[e.tags.railway] || e.tags.aeroway === "runway")).forEach(e => {
      const kind = e.tags.aeroway === "runway" ? "runway" : NZ_L10[e.tags.highway] ? e.tags.highway : e.tags.railway, P = e.geometry.map(mx);
      if (kind === "runway") { let len = 0; for (let i = 0; i + 1 < P.length; i++) len += Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]);
        if (len < 1800 || /grass|dirt|ground|sand/.test(e.tags.surface || "")) return; }
      let d = Infinity; for (let i = 0; i + 1 < P.length; i++) { const [ax, ay] = P[i], [bx, by] = P[i + 1], dx = bx - ax, dy = by - ay, u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
        d = Math.min(d, Math.hypot(ax + u * dx, ay + u * dy)); }
      if (P.length === 1) d = Math.hypot(...P[0]);
      if (d <= (kind === "runway" ? 5000 : 500)) st.noise.push({ kind, d: Math.round(d), ref: e.tags.ref || e.tags.name || "", g: e.geometry.map(grid) });
    });
    st.noise.sort((a, b) => a.d - b.d); st.nz = nzEst(st.noise);
    st.t = j.t; st.ok = true;
  } catch (e) { console.warn(e); st.failed = true; }
  st.off = await offP; st.busy = false;
  if (state.loc === r.id) { renderOsm(r); renderNoise(r); renderVerdict(r); if (state.layer === "osm" || state.layer === "noise") { renderLegend(state.layer); draw(); } }
}
// ---------- hałas: szacunek z odległości od dróg głównych, kolei i lotnisk (OSM), bo mapy akustyczne EEA są niedostępne ----------
// Poziom Lden w odległości d od osi: L10 − 15·log10(d / 10 m), czyli źródło liniowe z tłumieniem gruntu; L10 dobrane tak, by izolinie
// 55 i 65 dB wypadały tam, gdzie zwykle na mapach akustycznych (autostrada ~470/100 m, droga krajowa ~135/30 m, kolej ~215/45 m).
// Bez ekranów, budynków, natężenia ruchu i prędkości: to orientacyjny szacunek, nie pomiar.
// strategiczne mapy hałasu GIOŚ (4. runda, 2022): statyczny indeks scripts/noise_index.py w kaflach jak OSM;
// null = brak indeksu (wtedy sam szacunek); { N: [] } = komórka bez map
let nzMeta = null;
async function noiseTile(lat, lon) {
  const meta = nzMeta || (nzMeta = fetch("noise/meta.json?v=1").then(r => r.ok ? r.json() : null).catch(() => null));
  const m = await meta; if (!m || m.v !== 1 || !Array.isArray(m.c)) return null;
  const key = `${Math.floor(lat / m.dy)}_${Math.floor(lon / m.dx)}`;
  if (!(m.set || (m.set = new Set(m.c))).has(key)) return { r: m.r, N: [] };
  const res = await fetch(`noise/${key}.json?v=1`); if (!res.ok) return null;
  return { r: m.r, N: (await res.json()).N || [] };
}
const NZ_COL = { 55: "#F7E463", 60: "#F4A73B", 65: "#E8613C", 70: "#C62F3F", 75: "#8E1E5A", 80: "#4B1650" };
const nzRange = lv => lv >= 80 ? "≥ 80" : `${lv}–${lv + 4}`;
function nzOfficial(T, lat, lon, kx, ky, grid) {  // poziom w punkcie (najwyższy przedział każdego źródła), czy mapy sięgają w promieniu 1 km, wielokąty do rysowania
  if (!T) return null;
  const at = {}, P = []; let near = Infinity;
  for (const [src, lv, rings] of T.N) {
    let inside = false, dm = Infinity, bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
      const ax = (xj - lon) * kx, ay = (yj - lat) * ky, dx = (xi - xj) * kx, dy = (yi - yj) * ky, u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      dm = Math.min(dm, Math.hypot(ax + u * dx, ay + u * dy));
      bb = [Math.min(bb[0], xi), Math.min(bb[1], yi), Math.max(bb[2], xi), Math.max(bb[3], yi)];
    }
    if (inside) { at[src] = Math.max(at[src] || 0, lv); dm = 0; }
    near = Math.min(near, dm);
    if (dm <= 2500) P.push({ src, lv, g: rings.map(r => r.map(([x, y]) => grid({ lon: x, lat: y }))) });
  }
  const top = Object.entries(at).sort((a, b) => b[1] - a[1])[0];
  return { r: T.r, at, top: top ? { src: top[0], lv: top[1] } : null, near: near <= 1000, polys: P.sort((a, b) => a.lv - b.lv) };
}
const NZ_L10 = { motorway: 80, trunk: 77, primary: 72, secondary: 67, rail: 75, tram: 66 };
const nzAt = (k, d) => NZ_L10[k] - 15 * Math.log10(Math.max(d, 10) / 10), nzDist = (k, L) => 10 * 10 ** ((NZ_L10[k] - L) / 15);
function nzEst(S) {                              // najbliższe źródło każdego rodzaju, suma energetyczna
  const near = {}; for (const x of S) if (x.kind !== "runway" && (!near[x.kind] || x.d < near[x.kind].d)) near[x.kind] = x;
  const src = Object.values(near).map(x => ({ ...x, L: nzAt(x.kind, x.d) })).sort((a, b) => b.L - a.L);
  const L = src.length ? 10 * Math.log10(src.reduce((a, x) => a + 10 ** (x.L / 10), 0)) : 0;
  return { L, src, rw: S.find(x => x.kind === "runway") || null };
}
const nzBand = L => L >= 70 ? "70" : L >= 65 ? "65" : L >= 60 ? "60" : L >= 55 ? "55" : L >= 50 ? "50" : "lo";
function noiseVerdict(st) {
  const O = st.off;
  if (O && O.top) return { k: "noise", st: O.top.lv >= 65 ? "bad" : "warn", txt: t("vd.nzMap", { r: nzRange(O.top.lv), src: t("nz.s." + O.top.src) }), go: "noise" };
  if (O && O.near) return { k: "noise", st: "good", txt: t("vd.nzMapLow"), go: "noise" };
  const N = st.nz, rw = N.rw, top = N.src[0], v = { L: fmt0(Math.round(N.L)), src: top ? t("nz.k." + top.kind) : "", d: top ? fmt0(top.d) : "", r: rw ? fmt0(rw.d) : "" };
  if (rw && rw.d <= 1500) return { k: "noise", st: "bad", txt: t("vd.nzAir", v), go: "noise" };
  if (N.L >= 65) return { k: "noise", st: "bad", txt: t("vd.nzLoud", v), go: "noise" };
  if (N.L >= 55 || (rw && rw.d <= 4000)) return { k: "noise", st: "warn", txt: rw && rw.d <= 4000 && N.L < 55 ? t("vd.nzAirNear", v) : t("vd.nzMid", v), go: "noise" };
  return { k: "noise", st: "good", txt: top ? t("vd.nzLow", v) : t("vd.nzNone"), go: top ? "noise" : undefined };
}
function renderNoise(r) {
  const sec = $("noise"), b = $("noise-b"); if (!sec || !b || state.loc !== r.id) return;
  sec.hidden = !API; if (!API) return;
  const st = OSM[r.id];
  if (!st || st.busy) { b.innerHTML = skel(t("osm.wait")); return; }
  const O = st.off;
  if (O && (O.top || O.near)) {                   // oficjalna mapa akustyczna
    const v = noiseVerdict(st);
    let h = `<div class="tp-top"><div class="tp-big"><b class="num">${O.top ? "L<sub>den</sub> " + esc(nzRange(O.top.lv)) + " dB" : "&lt; 55 dB"}</b><span>${esc(t(O.top ? "nz.mapAt" : "nz.mapLow"))}</span></div> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></div>`;
    h += `<ul class="osm-list nz-list">` + ["road", "rail", "air", "ind"].map(k => `<li><span>${esc(t("nz.s." + k))}</span><b class="mono">${O.at[k] ? esc(nzRange(O.at[k])) + " dB" : `<span class="muted">&lt; 55 dB</span>`}</b></li>`).join("") + `</ul>`;
    h += `${why(t("nz.mapNote"))}<p class="md-src">${esc(t("nz.mapSrc"))}</p>`;
    b.innerHTML = h; return;
  }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("osm.error"))}${retryBtn("osm")}</p>`; return; }
  const N = st.nz, band = nzBand(N.L), v = noiseVerdict(st);
  let h = `<div class="tp-top"><div class="tp-big"><b class="num">${N.src.length ? esc(t("nz.est", { L: fmt0(Math.round(N.L)) })) : "&lt; 45 dB"}</b><span>${esc(t("nz.band." + (N.src.length ? band : "lo")))}</span></div> <span class="pill ${v.st}">${esc(t("vd.s." + v.st))}</span></div>`;
  h += `<ul class="osm-list nz-list">` + (N.src.length ? N.src.map(x => `<li><span>${esc(t("nz.k." + x.kind))}${x.ref ? ` <span class="muted">${esc(x.ref)}</span>` : ""}</span><b class="mono">${esc(t("osm.dist", { d: fmt0(x.d) }))} · ~${fmt0(Math.round(x.L))} dB</b></li>`).join("")
    : `<li><span class="muted">${esc(t("nz.none"))}</span></li>`);
  if (N.rw) h += `<li><span>${esc(t("nz.k.runway"))}${N.rw.ref ? ` <span class="muted">${esc(N.rw.ref)}</span>` : ""}</span><b class="mono">${esc(t("osm.dist", { d: fmt0(N.rw.d) }))}</b></li>`;
  h += `</ul>${why(t("nz.note"))}<p class="md-src">${esc(t("nz.src", { d: st.t ? dateFmt(st.t.slice(0, 10)) : "—" }))}</p>`;
  b.innerHTML = h;
}
const NZC = { c: null };
function drawNoise(g, r, ox, oy, s) {             // izolinie 55 i 65 dB wokół źródeł (szacunek), pasy startowe
  const st = OSM[r.id]; if (!st || st.busy || (!st.ok && !(st.off && st.off.polys.length))) return;
  const px = ox + r.pin[0] * r.px * s, py = oy + r.pin[1] * r.px * s, clip = q => { q.beginPath(); q.arc(px, py, 50 * s, 0, Math.PI * 2); q.clip(); };   // dane tylko do 500 m
  const W = g.canvas.width, H = g.canvas.height, c = NZC.c || (NZC.c = document.createElement("canvas")); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const x = c.getContext("2d"), path = q => { x.beginPath(); q.g.forEach(([a, b], i) => i ? x.lineTo(ox + a * s, oy + b * s) : x.moveTo(ox + a * s, oy + b * s)); };
  const k = g.getTransform().a; x.setTransform(k, 0, 0, k, 0, 0); x.lineJoin = x.lineCap = "round";
  if (st.off && st.off.polys.length) {           // oficjalne zasięgi: wyższy przedział na wierzchu, całość jednym przezroczystym obrazem
    x.clearRect(0, 0, W, H);
    for (const q of st.off.polys) { x.beginPath(); for (const ring of q.g) ring.forEach(([a, b], i) => i ? x.lineTo(ox + a * s, oy + b * s) : x.moveTo(ox + a * s, oy + b * s)); x.fillStyle = NZ_COL[q.lv] || NZ_COL[80]; x.fill("evenodd"); }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 0.55; g.drawImage(c, 0, 0); g.restore(); return;
  }
  for (const [L, col, al] of [[55, "#FFA62B", 0.42], [65, "#E63946", 0.5]]) {
    x.clearRect(0, 0, W, H);
    for (const q of st.noise) if (q.kind !== "runway") { const d = nzDist(q.kind, L); if (d < 5) continue; path(q); x.lineWidth = 2 * d / 10 * s; x.strokeStyle = col; x.stroke(); }
    g.save(); clip(g); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = al; g.drawImage(c, 0, 0); g.restore();
  }
  g.save(); g.lineJoin = g.lineCap = "round";
  for (const q of st.noise) { if (q.kind !== "runway") { g.save(); clip(g); } g.beginPath(); q.g.forEach(([a, b], i) => i ? g.lineTo(ox + a * s, oy + b * s) : g.moveTo(ox + a * s, oy + b * s));
    g.lineWidth = q.kind === "runway" ? 6 : 2; g.strokeStyle = q.kind === "runway" ? "#C77DFF" : q.kind === "rail" || q.kind === "tram" ? "#2B2D42" : "#FFFFFF"; g.setLineDash(q.kind === "rail" ? [6, 4] : []); g.stroke(); if (q.kind !== "runway") g.restore(); }
  g.restore();
}
const osmKv = l => l.kv ? `${fmt0(l.kv)} kV` : t("osm.kvUnk");
function osmVerdicts(r) {
  const st = OSM[r.id];
  if (!st || st.busy) return ["power", "nature", "amen", "noise"].map(k => ({ k, st: "wait", txt: t("osm.wait") }));
  const offOk = st.off && (st.off.top || st.off.near);
  if (!st.ok) return ["power", "nature", "amen", "noise"].map(k => k === "noise" && offOk ? noiseVerdict(st) : ({ k, st: "na", txt: t("osm.error"), retry: "osm" }));
  const hv = st.lines.find(l => l.cls === "hv" && !l.cable), mv = st.lines.find(l => l.cls === "mv" && !l.cable), out = [];
  out.push(hv && hv.d <= OSM_ZONE(hv.kv) ? { k: "power", st: "bad", txt: t("vd.pwZone", { kv: osmKv(hv), d: hv.d }), go: "osm" }
    : hv && hv.d <= 150 ? { k: "power", st: "warn", txt: t("vd.pwNear", { kv: osmKv(hv), d: hv.d }), go: "osm" }
    : mv && mv.d <= 15 ? { k: "power", st: "warn", txt: t("vd.pwMv", { d: mv.d }), go: "osm" }
    : { k: "power", st: "good", txt: hv ? t("vd.pwFar", { kv: osmKv(hv), d: hv.d }) : t("vd.pwNone"), go: st.lines.length ? "osm" : undefined });
  const names = L => [...new Set(L.map(a => t("osm.nt." + a.kind) + (a.name ? ` „${a.name}”` : "")))].slice(0, 3).join(", ");
  const hard = st.inside.filter(a => a.kind === "np" || a.kind === "nr"), soft = st.inside.filter(a => a.kind !== "np" && a.kind !== "nr");
  out.push(hard.length ? { k: "nature", st: "bad", txt: t("vd.ntBad", { list: names(hard) }) }
    : soft.length ? { k: "nature", st: "warn", txt: t("vd.ntWarn", { list: names(soft) }) }
    : st.near.length ? { k: "nature", st: "good", txt: t("vd.ntNear", { list: names(st.near) }) } : { k: "nature", st: "good", txt: t("vd.ntNone") });
  const sh = st.am.shop, sp = [st.am.stop, st.am.rail].filter(Boolean).sort((a, b) => a.d - b.d)[0];
  out.push(sh && sp && sh.d <= 800 && sp.d <= 800 ? { k: "amen", st: "good", txt: t("vd.amOk", { s: fmt0(sh.d), p: fmt0(sp.d) }) }
    : { k: "amen", st: "warn", txt: t("vd.amFar", { s: sh ? t("osm.dist", { d: fmt0(sh.d) }) : t("osm.none"), p: sp ? t("osm.dist", { d: fmt0(sp.d) }) : t("osm.none") }) });
  out.push(st.nz || offOk ? noiseVerdict(st) : { k: "noise", st: "na", txt: t("osm.error"), retry: "osm" });
  return out;
}
function renderOsm(r) {
  const sec = $("osm"), b = $("osm-b"); if (!sec || !b || state.loc !== r.id) return;
  sec.hidden = !API; if (!API) return;
  const st = OSM[r.id];
  if (!st || st.busy) { b.innerHTML = skel(t("osm.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("osm.error"))}${retryBtn("osm")}</p>`; return; }
  const byCls = ["hv", "mv", "lv"].map(c => st.lines.find(l => l.cls === c)).filter(Boolean);
  let h = `<div class="osm-grid"><div><h4>${esc(t("osm.hPower"))}</h4>`;
  h += byCls.length ? `<ul class="osm-list">${byCls.map(l => `<li><span class="osm-sw" style="background:${OSM_COL[l.cls]}"></span><span>${esc(t("osm.v." + l.cls))}${l.kv ? ` · ${esc(osmKv(l))}` : ""}${l.cable ? ` · ${esc(t("osm.cable"))}` : ""}</span><b class="mono">${esc(t("osm.dist", { d: fmt0(l.d) }))}</b></li>`).join("")}</ul>`
    : `<p class="muted">${esc(t("osm.pwNone"))}</p>`;
  const hv = st.lines.find(l => l.cls === "hv" && !l.cable);
  if (hv && hv.d <= OSM_ZONE(hv.kv)) h += `<p class="osm-note bad">${esc(t("osm.pwZone", { kv: osmKv(hv), z: OSM_ZONE(hv.kv) }))}</p>`;
  h += `</div><div><h4>${esc(t("osm.hNature"))}</h4>`;
  const nm = a => `${esc(t("osm.nt." + a.kind))}${a.name ? ` <span class="muted">${esc(a.name)}</span>` : ""}`;
  h += st.inside.length ? `<p class="osm-note warn">${esc(t("osm.ntIn"))}</p><ul class="osm-list">${st.inside.map(a => `<li><span>${nm(a)}</span></li>`).join("")}</ul>` : `<p>${esc(t("osm.ntOut"))}</p>`;
  if (st.near.length) h += `<p class="muted" style="margin-top:8px">${esc(t("osm.ntNear"))}</p><ul class="osm-list">${st.near.slice(0, 6).map(a => `<li><span>${nm(a)}</span></li>`).join("")}</ul>`;
  h += `</div><div><h4>${esc(t("osm.hAmen"))}</h4><ul class="osm-list">`;
  h += OSM_AM.map(([k]) => { const a = st.am[k]; return `<li><span>${esc(t("osm.am." + k))}${a && a.name ? ` <span class="muted">${esc(a.name)}</span>` : ""}</span><b class="mono">${a ? esc(t("osm.dist", { d: fmt0(a.d) })) : `<span class="muted">${esc(t("osm.none"))}</span>`}</b></li>`; }).join("");
  h += `</ul></div></div><p class="md-src">${esc(t("osm.foot", { d: st.t ? dateFmt(st.t.slice(0, 10)) : "—" }))}</p>`;
  b.innerHTML = h;
}
function drawOsm(g, r, ox, oy, s) {               // linie energetyczne (kolor = napięcie) i usługi jako kropki
  const st = OSM[r.id]; if (!st || !st.ok) return;
  g.save(); g.lineJoin = g.lineCap = "round";
  for (const cls of ["lv", "unk", "mv", "hv"]) for (const l of st.lines.filter(q => q.cls === cls)) {
    g.beginPath(); l.g.forEach(([x, y], i) => i ? g.lineTo(ox + x * s, oy + y * s) : g.moveTo(ox + x * s, oy + y * s));
    g.setLineDash(l.cable ? [4, 4] : []); g.lineWidth = cls === "hv" ? 3.2 : cls === "mv" ? 2.2 : 1.4; g.strokeStyle = "rgba(0,0,0,.55)"; g.lineWidth += 2; g.stroke();
    g.lineWidth -= 2; g.strokeStyle = OSM_COL[cls]; g.stroke(); }
  g.setLineDash([]);
  for (const [k, a] of Object.entries(st.am)) for (const [x, y] of a.pts) {
    g.beginPath(); g.arc(ox + x * s, oy + y * s, 3.4, 0, Math.PI * 2); g.fillStyle = k === "stop" || k === "rail" ? "#58A6FF" : k === "park" ? "#3FB37F" : "#F2F4F8"; g.fill();
    g.lineWidth = 1.2; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke(); }
  g.restore();
}
// ---------- łączna ocena: czy to dobre miejsce do budowy i zamieszkania ----------
// lista kontrolna z wyników raportu i danych urzędowych; status: good / warn / bad / wait (jeszcze się wczytuje) / na (brak danych)
// ---------- media przy działce: sieci uzbrojenia terenu z powiatowego GESUT przez KIUT GUGiK ----------
// KIUT rysuje sieci tylko w skali ≤ 1:1000, więc bierzemy okno 200 × 200 m wokół pinezki (0,25 m/px) dla każdej sieci osobno,
// czytamy z obrazu, gdzie są linie (kanał alfa), i liczymy odległość od działki (albo od pinezki, gdy działki nie ma).
const MEDIA = {}, MD_KEYS = ["wod", "kan", "gaz", "ele", "tel", "cie"], MD_HALF = 100, MD_PX = 800, MD_NEAR = 50;
const MD_LAYER = { wod: "przewod_wodociagowy", kan: "przewod_kanalizacyjny", gaz: "przewod_gazowy", ele: "przewod_elektroenergetyczny", tel: "przewod_telekomunikacyjny", cie: "przewod_cieplowniczy" };
const MD_COL = { wod: "#2F6BFF", kan: "#9C6B3C", gaz: "#F2B705", ele: "#E63946", tel: "#2F9E6E", cie: "#C2185B" };
async function loadMedia(r) {
  if (!API || !window.proj4 || MEDIA[r.id]) return state.loc === r.id && renderMedia(r);
  const st = MEDIA[r.id] = { busy: true, nets: {} }; if (state.loc === r.id) renderMedia(r);
  try {
    // raport na żądanie dociąga działkę z ULDK równolegle: chwilę na nią czekamy, żeby liczyć odległość od granicy działki
    for (let i = 0; i < 40 && r.parcel === undefined && isDyn(r.id); i++) await new Promise(f => setTimeout(f, 250));
    const crs = utmCrs(r), P = def2180(), [b0, b1, b2, b3] = r.bounds, n = r.px;
    const fwd = proj4(crs, P), back = proj4(P, crs);
    const [px, py] = fwd.forward([b0 + r.pin[0] * (b2 - b0), b3 - r.pin[1] * (b3 - b1)]);
    const bb = [px - MD_HALF, py - MD_HALF, px + MD_HALF, py + MD_HALF].map(Math.round);
    const gs = (b2 - b0) / n;                       // metry na piksel siatki raportu
    st.c = [[bb[0], bb[3]], [bb[2], bb[3]], [bb[0], bb[1]]].map(q => { const [x, y] = back.forward(q); return [(x - b0) / gs, (b3 - y) / gs]; });
    const toImg = ([gx, gy]) => { const [x, y] = fwd.forward([b0 + gx * gs, b3 - gy * gs]); return [(x - bb[0]) / (bb[2] - bb[0]) * MD_PX, (bb[3] - y) / (bb[3] - bb[1]) * MD_PX]; };
    const ring = r.parcel && r.parcel.ring && r.parcel.ring.length >= 3 ? r.parcel.ring.map(toImg) : null;
    st.parcel = !!ring;
    // maska działki (albo punkt pinezki) do liczenia odległości
    const pinI = toImg([r.pin[0] * n, r.pin[1] * n]), mpp = (2 * MD_HALF) / MD_PX;
    let inside = null;
    if (ring) { const c = new OffscreenCanvas(MD_PX, MD_PX), g = c.getContext("2d"); g.beginPath(); ring.forEach(([x, y], k) => k ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill();
      inside = g.getImageData(0, 0, MD_PX, MD_PX).data; }
    const segD = (x, y) => { let m = Infinity; for (let i = 0; i < ring.length; i++) { const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const tt = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0, ex = ax + tt * dx - x, ey = ay + tt * dy - y; m = Math.min(m, ex * ex + ey * ey); } return Math.sqrt(m); };
    let fails = 0;
    const one = async k => {
      if (fails >= 2 && !MD_KEYS.some(q => st.nets[q] && st.nets[q].ok)) return st.nets[k] = { ok: false };   // powiat nie odpowiada: nie czekamy na resztę
      let res = await fetch(`api/kiut?layer=${MD_LAYER[k]}&bbox=${bb.join(",")}&px=${MD_PX}`);
      if (!res.ok) {               // zapasowo prosto z KIUT (CORS): zadziała, jeśli serwer powiatu też ma CORS
        let e = {}; try { e = await res.json(); } catch (x) {} st.host = st.host || e.host;
        try { res = await fetch(`https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${MD_LAYER[k]}&STYLES=&SRS=EPSG:2180&BBOX=${bb.join(",")}&WIDTH=${MD_PX}&HEIGHT=${MD_PX}&FORMAT=image/png&TRANSPARENT=TRUE`, { signal: AbortSignal.timeout(20000) }); } catch (x) { res = null; }
        if (!res || !res.ok || !(res.headers.get("content-type") || "").startsWith("image/")) { fails++; return st.nets[k] = { ok: false, host: e.host }; }
      } else st.host = res.headers.get("x-kiut-host") || st.host;
      const bm = await createImageBitmap(await res.blob()), c = new OffscreenCanvas(MD_PX, MD_PX), g = c.getContext("2d"); g.drawImage(bm, 0, 0, MD_PX, MD_PX);
      const d = g.getImageData(0, 0, MD_PX, MD_PX).data; let best = Infinity, cnt = 0;
      for (let y = 0; y < MD_PX; y += 2) for (let x = 0; x < MD_PX; x += 2) { const i = (y * MD_PX + x) * 4; if (d[i + 3] < 40) continue; cnt++;
        if (best === 0) continue;
        const dd = inside ? (inside[i + 3] ? 0 : segD(x, y)) : Math.hypot(x - pinI[0], y - pinI[1]); if (dd < best) best = dd; }
      // własny kolor zamiast stylu powiatu; linie pogrubione, żeby były widoczne po pomniejszeniu
      const col = new OffscreenCanvas(MD_PX, MD_PX), cg = col.getContext("2d"); cg.drawImage(c, 0, 0); cg.globalCompositeOperation = "source-in"; cg.fillStyle = MD_COL[k]; cg.fillRect(0, 0, MD_PX, MD_PX);
      st.nets[k] = { ok: true, d: cnt > 3 ? Math.round(best * mpp) : null, img: col };
    };
    // serwery powiatów i KIUT odpowiadają 522 przy kilku zapytaniach naraz: najwyżej dwa, najważniejsze sieci najpierw
    await pool(["wod", "ele", "kan", "gaz", "tel", "cie"], 2, k => one(k).catch(() => (st.nets[k] = { ok: false })));
    st.ok = MD_KEYS.some(k => st.nets[k].ok);
    st.empty = st.ok && MD_KEYS.every(k => !st.nets[k].ok || st.nets[k].d === null);   // same puste mapy: zwykle brak danych w GESUT, nie brak sieci
    if (st.ok) { const c = new OffscreenCanvas(MD_PX, MD_PX), g = c.getContext("2d");
      for (const k of MD_KEYS) { const im = st.nets[k].img; if (!im) continue; for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [2, 0], [0, 2]]) g.drawImage(im, dx, dy); }
      st.img = await createImageBitmap(c); MD_KEYS.forEach(k => delete (st.nets[k] || {}).img); }
  } catch (e) { console.warn("media", e); st.failed = true; }
  st.busy = false;
  if (state.loc === r.id) { renderMedia(r); renderVerdict(r); if (state.layer === "media") { renderLegend("media"); draw(); } }
}
function drawMedia(g, r, ox, oy, s, k) {
  const st = MEDIA[r.id]; if (!st || !st.c) return;
  const [p0, p1, , ] = st.c.map(([x, y]) => [ox + x * s, oy + y * s]), p2 = [ox + st.c[2][0] * s, oy + st.c[2][1] * s];
  g.save(); g.strokeStyle = "rgba(255,255,255,.8)"; g.setLineDash([5, 4]); g.lineWidth = 1.2; g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]);
  g.lineTo(p1[0] + p2[0] - p0[0], p1[1] + p2[1] - p0[1]); g.lineTo(p2[0], p2[1]); g.closePath(); g.stroke(); g.restore();
  if (st.img) drawAffine(g, k, st.img, st.c, ox, oy, s);
}
const mdDist = (st, d) => d === 0 ? t(st.parcel ? "md.at" : "md.atPin") : t(st.parcel ? "md.d" : "md.dPin", { d });
function renderMedia(r) {
  const el = $("media"); if (!el || state.loc !== r.id) return;
  if (!API) { el.hidden = true; return; }
  el.hidden = false; const st = MEDIA[r.id], b = $("media-b");
  if (!st || st.busy) { b.innerHTML = skel(t("md.wait")); return; }
  if (!st.ok) { b.innerHTML = `<p class="mp-info">${esc(t("md.allNa", { h: st.host || "KIUT" }))}${retryBtn("media")}</p><p class="vd-foot">${esc(t("md.foot"))}</p>`; return; }
  if (st.empty) { b.innerHTML = `<p class="mp-info">${esc(t("md.empty"))}</p><p class="md-src">${st.host ? `<span class="mono">${esc(t("md.src", { h: st.host }))}</span>` : ""}</p><p class="vd-foot">${esc(t("md.foot"))}</p>`; return; }
  b.innerHTML = `<ul class="md-list">` + MD_KEYS.map(k => { const q = st.nets[k], cl = !q.ok ? "na" : q.d === null ? "none" : q.d <= MD_NEAR ? "near" : "far";
    return `<li class="${cl}"><i style="background:${MD_COL[k]}"></i><b>${esc(t("md.n." + k))}</b><span>${esc(!q.ok ? t("md.na") : q.d === null ? t("md.none") : mdDist(st, q.d))}</span></li>`; }).join("") +
    `</ul><p class="md-src"><a href="#" data-goto="media">${esc(t("cat.layer"))}</a>${st.host ? ` · <span class="mono">${esc(t("md.src", { h: st.host }))}</span>` : ""}</p><p class="vd-foot">${esc(t("md.foot"))}</p>`;
  b.querySelector("[data-goto]").onclick = e => { e.preventDefault(); setLayer("media"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
}
function mediaVerdict(r) {
  const st = MEDIA[r.id];
  if (!st || st.busy) return { k: "media", st: "wait", txt: t("md.wait") };
  if (!st.ok) return { k: "media", st: "na", txt: t("vd.mdNa"), retry: "media" };
  if (st.empty) return { k: "media", st: "na", txt: t("vd.mdEmpty") };
  const ok = MD_KEYS.filter(k => st.nets[k].ok), near = ok.filter(k => st.nets[k].d !== null && st.nets[k].d <= MD_NEAR), miss = ok.filter(k => !near.includes(k) && k !== "cie" && k !== "tel");
  const nm = a => a.map(k => t("md.n." + k).toLowerCase()).join(", ");
  const key = ["wod", "ele"].every(k => near.includes(k)), txt = [near.length ? t("vd.mdNear", { list: nm(near) }) : "", miss.length ? t("vd.mdMiss", { list: nm(miss) }) : ""].filter(Boolean).join(" ");
  return { k: "media", st: key ? "good" : "warn", txt: txt || t("vd.mdNone"), go: "media" };
}
function mpzpVerdict(r) {
  const mp = MPZP[r.id], z = mp && mp.zones && mp.zones[0], c = z && mpClass(z.symbol);
  return !mp ? { k: "mpzp", st: "wait", txt: t("mp.loading") }
    : c ? { k: "mpzp", st: c.kind === "house" ? "good" : c.kind === "nobuild" ? "bad" : "warn", txt: `${z.symbol}: ${t("mp.v." + c.kind)}`, go: "mpzp" }
    : mp.plan ? { k: "mpzp", st: "warn", txt: t("vd.mpPlan"), go: "mpzp" }
    : mp.status === "none" ? { k: "mpzp", st: "warn", txt: t("vd.mpNone") }
    : mp.status === "drawn" ? { k: "mpzp", st: "warn", txt: t("vd.mpDrawn"), go: "mpzp" } : { k: "mpzp", st: "na", txt: t("vd.mpNa"), retry: mp.status === "no_service" ? "" : "mpzp" };
}
function verdictItems(r) {
  const s = r.scores, m = r.metrics, I = [], cat = k => catsFor(r).find(c => c.k === k), lv = v => v >= 75 ? "good" : v >= 45 ? "warn" : "bad";
  const fl = cat("flood"); I.push({ k: "flood", st: lv(s.flood), txt: fl.why, go: fl.layer });
  const sl = SLIDE[r.id];
  I.push(!sl || sl.busy ? { k: "slide", st: "wait", txt: t("vd.slideWait") } : !sl.ok ? { k: "slide", st: "na", txt: t("vd.slideNa"), retry: "slide" }
    : sl.evPt ? { k: "slide", st: "bad", txt: t("vd.slideAt"), go: "slide" }
    : sl.hzPt ? { k: "slide", st: "bad", txt: t("vd.slideHz"), go: "slide" }
    : sl.evD <= 250 || sl.hzD <= 100 ? { k: "slide", st: "warn", txt: t("vd.slideNear", { d: fmt0(Math.min(sl.evD, sl.hzD)), n: sl.near }), go: "slide" }
    : sl.near ? { k: "slide", st: "good", txt: t("vd.slideFar", { n: sl.near, d: fmt0(sl.evD) }), go: "slide" }
    : { k: "slide", st: "good", txt: t("vd.slideNone") });
  I.push(roadVerdict(r), egibVerdict(r));
  if (API) {
    I.push(mpzpVerdict(r), pogVerdict(r));
    const P = PERMITS[r.id];
    if (!P || P.busy) I.push({ k: "permits", st: "wait", txt: t("pm.wait") });
    else if (P.items && !P.error && !P.none) {
      const big = P.items.filter(it => it.kind !== "D" && (it.cat === "XIII" || ["XVI", "XVII", "XVIII"].includes(it.cat))).sort((a, b) => a.dist - b.dist)[0];
      I.push(big && big.dist <= 200 ? { k: "permits", st: "warn", txt: t("vd.pmBig", { what: pmCat(big), d: big.dist }), go: "permits" }
        : { k: "permits", st: "good", txt: P.items.length ? t("vd.pmSome", { n: P.items.length }) : t("vd.pmNone"), go: "permits" });
    } else I.push({ k: "permits", st: "na", txt: t("pm.error"), retry: P.none ? "" : "permits" });
    I.push(mediaVerdict(r), ...osmVerdicts(r)); const sv = sunVerdict(r); if (sv) I.push(sv);
    const pv = privVerdict(r); if (pv) I.push(pv);
  }
  if (!API) I.push(pogVerdict(r));
  I.push(airVerdict(r));
  const te = cat("terrain"), SL = SLOPE[r.id];   // z API: spadki na działce z LiDAR 1 m; bez niego (albo po błędzie) ocena silnika wokół punktu
  I.push(API && (!SL || SL.busy) ? { k: "terrain", st: "wait", txt: t("sl.wait") } : { ...(slopeVerdict(r) || { k: "terrain", st: lv(s.terrain), txt: te.why }), go: "relief" });
  const L = LST[r.id];
  I.push(L && L.busy ? { k: "heat", st: "wait", txt: t("tp.loading") } :   // bez Landsata (wczytywany leniwie) ocena z silnika
    L && L.ok ? { k: "heat", st: L.pt - L.aoi > 4 ? "warn" : "good", txt: t("vd.heat", { v: degC(L.pt), d: sgnC(L.pt - L.aoi) }), go: "heat" }
    : { k: "heat", st: lv(s.heat), txt: cat("heat").why, go: "heat" });
  I.push({ k: "green", st: lv(s.green), txt: cat("green").why, go: "ndvi" });
  I.push({ k: "change", st: lv(s.stability), txt: cat("stability").why, go: "change" });
  const V = VIEW[r.id];
  if (V && V.ok && V.main) I.push({ k: "view", st: V.main.block[2].top < 10 ? "warn" : "good", txt: t("vd.view", { p: V.main.top.name, h: fmt(V.main.block[2].top, 0) }), go: "view" });
  return I;
}
// panel ze szczegółami pozycji listy kontrolnej (tylko gdy jest na stronie)
const DETAIL = { privacy: "priv", access: "road", land: "egib", terrain: "slope", pog: "pog", mpzp: "mpzp", permits: "permits", media: "media", power: "osm", nature: "osm", amen: "osm", noise: "noise", air: "air", sun: "sun", view: "view", heat: "temp-row", green: "g-green", change: "patches" };
// cztery etapy listy kontrolnej (docs/REPORT_REDESIGN.md, etap C); cel „Działka/Dom” zmienia kolejność w etapie, nie etapy
const STAGES = [["water", ["flood", "slide", "terrain"]], ["law", ["mpzp", "pog", "land", "access", "media", "permits", "power"]],
  ["env", ["noise", "air", "sun", "privacy", "heat", "amen", "nature", "view"]], ["time", ["change", "green"]]];
const stageOf = k => { const i = STAGES.findIndex(([, ks]) => ks.includes(k)); return i < 0 ? 2 : i; };
// widoczność bez czytania układu (offsetParent wymuszał reflow przy każdej pozycji listy): atrybut hidden w górę drzewa do raportu
const shown = el => { for (let e = el; e && e.id !== "v-demo"; e = e.parentElement) if (e.hidden) return false; return !!el; };
const grpShown = g => !g.classList.contains("rgroup") || [...g.children].some(c => (c.classList.contains("panel") || c.classList.contains("row2")) && !c.hidden);   // jak reguła .rgroup:not(:has(…)) w CSS
function detailOf(k) { const id = DETAIL[k], el = id && $(id); return el && shown(el) ? id : ""; }
const tn = (key, n) => { const c = new Intl.PluralRules(loc()).select(n), v = DICT[LANG][key + "." + c] ? c : "many"; return t(key + "." + v, { n: fmt0(n) }); };
function goSec(id) { const el = $(id); if (el) el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); }
// pasek sekcji raportu: linki do grup, które są na stronie, i podświetlenie bieżącej
const RN = { on: false, raf: 0 };
function rnTargets() { return [...$("rnav").querySelectorAll("a")].map(a => [a, $(a.getAttribute("href").slice(1))]); }
function syncRnav() {
  const bar = $("rnav-bar"); if (!bar) return; bar.hidden = false;
  rnTargets().forEach(([a, el]) => { const g = el && (el.closest(".rgroup") || el); a.hidden = !el || !shown(el) || !grpShown(g); });
  if (!RN.on) { RN.on = true;
    $("rnav").addEventListener("click", e => { const a = e.target.closest("a"); if (!a) return; e.preventDefault(); const id = a.getAttribute("href").slice(1);
      if (id === "prov-d") $("prov-d").open = true; goSec(id); });
    addEventListener("scroll", () => { if (!RN.raf) RN.raf = requestAnimationFrame(rnSpy); }, { passive: true }); addEventListener("resize", rnSpy); }
  if (!RN.raf) RN.raf = requestAnimationFrame(rnSpy);   // pomiar położeń w następnej klatce, razem z jej układem (bez dodatkowego wymuszonego przeliczenia)
}
function rnSpy() {
  RN.raf = 0; const bar = $("rnav-bar"); if (!bar || bar.hidden || !$("v-demo").classList.contains("on")) return;
  const top = bar.getBoundingClientRect().top, lim = top + bar.offsetHeight + 24; bar.classList.toggle("stuck", top <= parseFloat(getComputedStyle(bar).top) + 0.5 && scrollY > 0);
  let cur = null; for (const [a, el] of rnTargets()) { if (!a.hidden && el && el.getBoundingClientRect().top <= lim) cur = a; }
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) { const v = rnTargets().filter(([a]) => !a.hidden); if (v.length) cur = v[v.length - 1][0]; }
  rnTargets().forEach(([a]) => a === cur ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"));
  if (cur && cur !== RN.cur) { RN.cur = cur; const n = $("rnav"), x = cur.offsetLeft - n.clientWidth / 2 + cur.offsetWidth / 2; n.scrollTo({ left: x, behavior: "smooth" }); }
}
// „Werdykt w 30 sekund” pod tytułem: zdjęcie działki, opis miejsca, trzy kolumny (plus / uwaga / do sprawdzenia) i kompletność źródeł
const BRIEF = {};
// zamiast czarnego prostokąta „Wczytywanie scen…”: zdjęcie działki z karty „W skrócie” (ten sam kadr co start mapy), dopóki mapa się nie wczyta
function mapPoster(r) {
  const el = $("loading"), B = BRIEF[r.id] || (window.proj4 ? briefPhoto(r) : null), u = B && B.url;
  el.style.backgroundImage = u ? `linear-gradient(to bottom, transparent 55%, var(--frame-base)), url("${u}")` : "";
  el.classList.toggle("poster", !!u);
}
function briefPhoto(r) {
  if (BRIEF[r.id] || !window.proj4) return BRIEF[r.id];
  const crs = utmCrs(r), [b0, b1, b2, b3] = r.bounds, n = r.px, ring = r.parcel && r.parcel.ring && r.parcel.ring.length > 2 ? r.parcel.ring : null;
  const g = ring || [[r.pin[0] * n, r.pin[1] * n]], m = proj4(crs, "EPSG:3857");
  const P = g.map(([x, y]) => m.forward([b0 + x * (b2 - b0) / n, b3 - y * (b3 - b1) / n]));
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const k = 1 / Math.cos(r.lat * Math.PI / 180), h = Math.max(70 * k, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.75);
  const bb = [cx - h, cy - h, cx + h, cy + h], sx = X => (X - bb[0]) / (2 * h) * 100, sy = Y => (bb[3] - Y) / (2 * h) * 100;
  const B = BRIEF[r.id] = { url: null, poly: ring ? P.map(p => `${sx(p[0]).toFixed(2)},${sy(p[1]).toFixed(2)}`).join(" ") : "", pin: [sx(P[0][0]), sy(P[0][1])] };
  if (!ring) { const [px, py] = [b0 + r.pin[0] * (b2 - b0), b3 - r.pin[1] * (b3 - b1)], q = m.forward([px, py]); B.pin = [sx(q[0]), sy(q[1])]; }
  aerFetch(aerialUrl(bb, 512)).then(b => { B.url = URL.createObjectURL(b); if (state.loc === r.id) mapPoster(r); if (state.loc === r.id && !GEN.on) renderVerdict(r); }, () => { B.failed = true; if (state.loc === r.id && !GEN.on) renderVerdict(r); });
  return B;
}
function renderBrief(r, I, head, wait) {
  const el = $("brief"); if (!el) return;
  const ic = { good: "✓", warn: "!", bad: "✕", wait: "…", na: "–" }, rank = { bad: 0, warn: 1 };
  const B = briefPhoto(r) || {};
  if (!B.url && !B.previewRequested && r.years.length && BRIEF[r.id]) {
    const file = `rgb_${r.years[r.years.length - 1].year}.jpg`;
    const src = asset(r, file);
    B.previewRequested = true;
    loadImg(AK(r, file), src).then(() => {
      B.preview = src;
      if (state.loc === r.id && !GEN.on && !B.url) renderVerdict(r);
    }, () => {});
  }
  const photo = B.url ? `<img src="${B.url}" alt="${esc(t("br.photo"))}">` + `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${B.poly ? `<polygon points="${B.poly}" class="br-parcel"/>` : ""}</svg>` +
    (B.poly ? "" : `<i class="br-pin" style="left:${B.pin[0]}%;top:${B.pin[1]}%"></i>`)
    : B.preview ? `<img src="${esc(B.preview)}" alt="${esc(t("br.satellite"))}"><i class="br-pin" style="left:${Number(r.pin[0]) * 100}%;top:${Number(r.pin[1]) * 100}%"></i>`
    : B.failed ? `<span class="br-unavailable">${esc(t("br.unavailable"))}</span>` : `<div class="skel br-skel" aria-hidden="true"><i></i></div>`;
  const caption = B.url ? t(B.poly ? "br.parcel" : "br.place") : B.preview ? t("br.satellite") : "";
  // trzy kolumny: co na plus, na co zwrócić uwagę (z linkami do paneli), co sprawdzić samodzielnie przed decyzją
  const plus = I.filter(i => i.st === "good").slice(0, 4), risk = I.filter(i => i.st === "bad" || i.st === "warn").sort((a, b) => rank[a.st] - rank[b.st]);
  const chk = v30Chk(I);
  const li = i => { const d = detailOf(i.k) || "verdict"; return `<li class="${i.st}"><span class="vd-ic" aria-hidden="true">${ic[i.st]}</span><div><a href="#${d}" data-sec="${d}"><b>${esc(t("vd.k." + i.k))}</b></a><span>${esc(i.txt)}</span></div></li>`; };
  const col = (k, body) => `<div class="v30-col v30-${k}"><h3>${esc(t("v30." + k))}</h3>${body}</div>`;
  const cols = col("plus", plus.length ? `<ul class="br-top">${plus.map(li).join("")}</ul>` : `<p class="muted">${esc(t(wait ? "vd.wait" : "v30.plusNone"))}</p>`) +
    col("warn", risk.length ? `<ul class="br-top">${risk.slice(0, 4).map(li).join("")}</ul>${risk.length > 4 ? `<a class="v30-more" href="#verdict" data-sec="verdict">${esc(t("v30.more", { n: fmt0(risk.length - 4) }))}</a>` : ""}` : `<p class="muted">${esc(t(wait ? "vd.wait" : "v30.warnNone"))}</p>`) +
    col("check", `<ul class="v30-chk">${chk.map(c => `<li>${esc(c)}</li>`).join("")}</ul>`);
  // pasek kompletności: gotowe / w toku / problem źródła (z „Spróbuj ponownie”)
  const K = kpiOf(I), bad = I.filter(i => i.st === "na"), pc = n => (K.n ? n / K.n * 100 : 0).toFixed(2);
  const status = `<div class="v30-status"><span class="v30-sl">${esc(t("v30.stTitle"))}</span><div class="v30-bar" role="img" aria-label="${esc(t("v30.stAria", { d: fmt0(K.d), n: fmt0(K.n) }))}"><i class="ok" style="width:${pc(K.d)}%"></i><i class="wait" style="width:${pc(K.wait)}%"></i><i class="na" style="width:${pc(K.na)}%"></i></div>` +
    `<span class="v30-leg"><span class="ok">${esc(t("v30.st.ok", { n: fmt0(K.d) }))}</span>${K.wait ? `<span class="wait">${esc(t("v30.st.wait", { n: fmt0(K.wait) }))}</span>` : ""}${K.na ? `<span class="na">${esc(t("v30.st.na", { n: fmt0(K.na) }))}: ${bad.map(i => esc(t("vd.k." + i.k)) + (i.retry ? retryBtn(i.retry) : "")).join(", ")}</span>` : ""}</span></div>`;
  $("report-overview").hidden = false;
  el.hidden = false;
  el.innerHTML = `<a class="br-photo" href="#stage" data-br="map" aria-label="${esc(t("rn.map"))}">${photo}${caption ? `<span class="br-cap">${esc(caption)}</span>` : ""}</a>
    <div class="br-main"><div class="br-row"><span class="br-label">${esc(t("v30.title"))}</span><div class="intent intent-s" role="radiogroup" data-intent aria-label="${esc(t("int.label"))}">${["plot", "home"].map(v => `<button type="button" role="radio" data-int="${v}">${esc(t("int.s." + v))}</button>`).join("")}</div></div><h2 class="br-head ${head[0]}">${esc(head[1])}</h2>
      <p class="v30-lead">${esc(v30Lead(I, wait))}</p>
      <div class="br-links"><a href="#verdict" data-br="list">${esc(t("br.all", { n: I.length }))} <span aria-hidden="true">↓</span></a><a href="#stage" data-br="map">${esc(t("rn.map"))} <span aria-hidden="true">↓</span></a></div></div>
    <div class="v30-cols">${cols}</div>${status}`;
  el.querySelectorAll("[data-sec]").forEach(a => a.onclick = e => { e.preventDefault(); goSec(a.dataset.sec); });
  bindIntent(el);
  el.querySelectorAll("[data-br]").forEach(a => a.onclick = e => { e.preventDefault(); goSec(a.dataset.br === "map" ? "v-demo-map" : "verdict"); });
}
// opis miejsca w jednym, dwóch zdaniach: co trzeba wyjaśnić, co jest na plus (nazwy z listy kontrolnej, bez ocen liczbowych)
const lcName = k => { const n = t("vd.k." + k); return LANG === "pl" && n[1] && n[1] === n[1].toLowerCase() ? n[0].toLowerCase() + n.slice(1) : n; };
const listOf = ks => { const a = ks.map(lcName); return a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + t("v30.and") + a[a.length - 1]; };
// co sprawdzić samodzielnie: do trzech pozycji z ryzykiem, uwagą albo bez danych, plus księga wieczysta i wizja lokalna
function v30Chk(I) {
  const rk = { bad: 0, warn: 1, na: 2 }, ks = I.filter(i => i.st in rk).sort((a, b) => rk[a.st] - rk[b.st]).map(i => i.k);
  return [...[...new Set(ks)].filter(k => DICT[LANG]["chk." + k]).slice(0, 3).map(k => t("chk." + k)), t("chk.docs"), t("chk.visit")];
}
function v30Lead(I, wait) {
  const bad = I.filter(i => i.st === "bad").map(i => i.k), warn = I.filter(i => i.st === "warn").map(i => i.k), good = I.filter(i => i.st === "good").map(i => i.k);
  const S = [bad.length ? t("v30.leadBad", { list: listOf(bad.slice(0, 3)) }) + (warn.length ? " " + t("v30.leadAlso", { list: listOf(warn.slice(0, 3)) }) : "")
    : warn.length ? t("v30.leadWarn", { list: listOf(warn.slice(0, 4)) }) : wait ? "" : t("v30.leadOk")];
  if (good.length) S.push(t("v30.leadPlus", { list: listOf(good.slice(0, 3)) }));
  if (wait) S.push(t("v30.leadWait"));
  return S.filter(Boolean).join(" ");
}
// zamiast jednej liczby: ile poważnych ryzyk i spraw do sprawdzenia oraz jaką część listy kontrolnej udało się sprawdzić
function kpiOf(I) {
  const c = st => I.filter(i => i.st === st).length, n = I.length, d = c("good") + c("warn") + c("bad");
  return { nb: c("bad"), nw: c("warn"), n, d, na: c("na"), wait: c("wait"), pct: n ? Math.round(d / n * 100) : 0 };
}
function renderKpis(I) {
  const el = $("kpis"); if (!el) return;
  el.innerHTML = fitTile(fitOf(I));   // kompletność listy jest w pasku stanu „Werdyktu w 30 sekund”
  const b = $("fit-open"); if (b) b.onclick = () => { FITW.open = !FITW.open; renderFitW(); };
  renderFitW();
}
// „Dopasowanie” (P1, Land Match Score z PRODUCT_STRATEGY): średnia ważona kryteriów osobistych z pozycji listy kontrolnej (dobrze 100, uwaga 50, źle 0).
// Brak danych nie liczy się jako zero (kryterium bez wyniku wypada ze średniej i obniża pokrycie); powódź, osuwiska i blokady prawne
// stoją osobno: dopasowanie ich nie równoważy, tylko wymienia je pod wynikiem
const FIT = [["quiet", ["noise", "power", "privacy"]], ["sun", ["sun", "view"]], ["green", ["green", "heat", "air", "nature"]], ["services", ["amen"]], ["infra", ["access", "media"]], ["build", ["mpzp", "pog", "land", "terrain", "permits"]]];
const FIT_V = { good: 100, warn: 50, bad: 0 }, FITW = { open: false };
const fitW = () => { try { const w = JSON.parse(ls.get("landsight.weights") || "null"); return w && typeof w === "object" ? w : null; } catch (e) { return null; } };
function fitOf(I) {
  const W = fitW(); if (!W) return null; let sw = 0, sv = 0, used = 0, tot = 0, wait = false;
  const crit = [];
  FIT.forEach(([c, ks]) => { const w = +W[c] || 0; if (!w) return; tot++;
    const xs = I.filter(i => ks.includes(i.k)); if (xs.some(i => i.st === "wait")) wait = true;
    const ok = xs.filter(i => i.st in FIT_V); if (!ok.length) return;
    // kryterium: najgorsza ocena jego pozycji (bez średniej, która udawałaby dokładność)
    const st = ok.some(i => i.st === "bad") ? "bad" : ok.some(i => i.st === "warn") ? "warn" : "good";
    sw += w; sv += w * FIT_V[st]; used++; crit.push({ c, w, st }); });
  crit.sort((a, b) => b.w - a.w);
  const block = I.filter(i => i.st === "bad" && ["flood", "slide", "mpzp", "pog"].includes(i.k));
  return { v: sw ? 1 : null, good: crit.filter(x => x.st === "good").length, crit, used, tot, wait, block };
}
function fitTile(F) {
  if (!F) return `<div class="kpi kpi-fit"><small>${esc(t("fit.title"))}</small><span>${esc(t("fit.cta"))}</span><button type="button" class="btn fit-btn" id="fit-open" aria-expanded="${FITW.open}" aria-controls="fit-w">${esc(t("fit.set"))}</button></div>`;
  const sub = !F.tot ? t("fit.none") : F.v === null ? t(F.wait ? "fit.wait" : "fit.noData") : t("fit.cov", { a: fmt0(F.used), b: fmt0(F.tot) });
  return `<div class="kpi kpi-fit"><small>${esc(t("fit.title"))}</small><b class="num">${F.v === null ? "–" : fmt0(F.good) + "<i>/" + fmt0(F.used) + "</i>"}</b>` +
    (F.v !== null ? `<span>${esc(t("fit.okN"))}</span><ul class="fit-crit">${F.crit.map(x => `<li class="${x.st}"><i aria-hidden="true"></i>${esc(t("fit.c." + x.c))}<span class="sr">: ${esc(t("vd.s." + x.st))}</span></li>`).join("")}</ul>` : "") + `<span>${esc(sub)}</span>` +
    (F.block.length ? `<span class="fit-block">${esc(t("fit.block", { v: F.block.map(i => t("vd.k." + i.k)).join(", ") }))}</span>` : "") +
    `<button type="button" class="link fit-btn" id="fit-open" aria-expanded="${FITW.open}" aria-controls="fit-w">${esc(t("fit.edit"))}</button></div>`;
}
// panel wag pod kartą „W skrócie” (cała szerokość): sześć kryteriów, każde 0–3; zapis przy każdej zmianie, „Wyczyść” wraca do braku wag
function renderFitW() {
  const host = $("report-overview"); if (!host) return; let el = $("fit-w");
  if (!FITW.open) { if (el) el.remove(); return; }
  if (el) return;   // otwarty panel nie jest przebudowywany przy odświeżaniu raportu (suwak nie traci fokusu)
  el = document.createElement("section"); el.id = "fit-w"; el.className = "fit-w"; host.appendChild(el);
  const W = fitW() || {}, val = c => W[c] === undefined ? 2 : +W[c];
  el.setAttribute("aria-label", t("fit.wTitle"));
  el.innerHTML = `<div class="fit-wh"><h3>${esc(t("fit.wTitle"))}</h3><p>${esc(t("fit.wSub"))}</p></div><div class="fit-grid">` +
    FIT.map(([c]) => `<label class="fit-row"><span>${esc(t("fit.c." + c))}<small>${esc(t("fit.d." + c))}</small></span><input type="range" min="0" max="3" step="1" value="${val(c)}" data-fit="${c}" aria-valuetext="${esc(t("fit.lv." + val(c)))}"><output>${esc(t("fit.lv." + val(c)))}</output></label>`).join("") +
    `</div><div class="fit-wa"><button type="button" class="btn btn-primary" data-fitw="ok">${esc(t("fit.done"))}</button>${fitW() ? `<button type="button" class="btn" data-fitw="clear">${esc(t("fit.clear"))}</button>` : ""}<span class="muted">${esc(t("fit.note"))}</span></div>`;
  const save = () => { const o = {}; el.querySelectorAll("[data-fit]").forEach(x => o[x.dataset.fit] = +x.value); ls.set("landsight.weights", JSON.stringify(o)); };
  el.querySelectorAll("[data-fit]").forEach(x => x.oninput = () => { const l = t("fit.lv." + x.value); x.setAttribute("aria-valuetext", l); x.nextElementSibling.textContent = l; save(); fitRefresh(); });
  el.querySelector('[data-fitw="ok"]').onclick = () => { if (!fitW()) save(); FITW.open = false; fitRefresh(); $("fit-open")?.focus({ preventScroll: true }); };
  const cl = el.querySelector('[data-fitw="clear"]'); if (cl) cl.onclick = () => { try { localStorage.removeItem("landsight.weights"); } catch (e) {} FITW.open = false; fitRefresh(); };
}
function fitRefresh() {   // przelicza kafel bez przebudowy panelu wag (suwak nie traci fokusu)
  const r = R[state.loc]; if (!r || !$("kpis")) return; const I = verdictItems(r), k = $("kpis");
  const old = k.querySelector(".kpi-fit"); if (old) old.outerHTML = fitTile(fitOf(I));
  const b = $("fit-open"); if (b) b.onclick = () => { FITW.open = !FITW.open; renderFitW(); };
  if (!FITW.open) renderFitW();
}
// wiele źródeł kończy się w tej samej chwili (każde woła renderVerdict): składamy listę raz na klatkę,
// bo każde przebudowanie listy, karty „W skrócie” i paska sekcji wymusza przeliczenie układu (na tanich telefonach 100+ ms)
let RVQ = 0;
function renderVerdict(r) {
  if (!r || state.loc !== r.id || RVQ) return;
  RVQ = (document.hidden ? f => setTimeout(f, 60) : requestAnimationFrame)(() => { RVQ = 0; renderVerdictNow(R[state.loc]); });
}
// ---------- paywall (Paddle przez backend Cloud Run; tylko raporty na żądanie, demo zawsze w całości) ----------
// Blokada w przeglądarce to tylko widok: pełne dane z serwera (POST /v1/report) wydaje backend wyłącznie z tokenem,
// który podpisuje po webhooku Paddle (patrz backend/paywall.py). Bez konfiguracji albo gdy backend nie odpowiada, raport jest otwarty.
const PAY = { on: false, cfg: null, busy: {}, err: {}, poll: {}, paddle: null, full: {} };
const payBase = () => (window.LS_CONFIG && window.LS_CONFIG.backend) || "";
const payKey = r => `${Math.round(r.lat * 1e4)}_${Math.round(r.lon * 1e4)}`;
const payGet = k => { try { return JSON.parse(localStorage.getItem(k) || "{}"); } catch (e) { return {}; } };
const paySet = (k, o) => { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };
function payToken(r) { const u = payGet("landsight.unlock")[payKey(r)]; return u && u.exp * 1000 > Date.now() ? u.token : ""; }
const payLocked = r => !!(PAY.on && r && r.dynamic && !payToken(r));
async function payInit() {
  if (!(window.LS_CONFIG && window.LS_CONFIG.paywall && payBase())) return;
  try { const c = await (await fetch(payBase() + "/v1/config")).json(); PAY.cfg = c; PAY.on = !!(c.paywall && c.client_token); } catch (e) { PAY.on = false; }
  const r = R[state.loc]; if (r) renderVerdict(r);
  Object.entries(payGet("landsight.paypend")).forEach(([k, p]) => { if (p && Date.now() - p.t < 864e5) payPoll(k); });   // powrót po przeładowaniu w trakcie płatności
}
function payApply(r) {
  const lock = payLocked(r), el = $("pay");
  $("v-demo").classList.toggle("paylock", lock);
  document.querySelectorAll("#v-demo .rgroup").forEach(g => { if (lock) { g.hidden = true; g.dataset.pl = "1"; } else if (g.dataset.pl) { g.hidden = false; delete g.dataset.pl; } });
  if (!el) return;
  el.hidden = !(PAY.on && r.dynamic); if (el.hidden) return;
  const k = payKey(r), busy = PAY.busy[k], err = PAY.err[k], price = (PAY.cfg && PAY.cfg.price_label) || "";
  if (!lock) {
    el.innerHTML = `<div class="pay-in"><h3>${esc(t("pay.doneTitle"))}</h3><p>${esc(t("pay.doneLead"))}</p>` +
      `<p class="pay-act"><button type="button" class="btn btn-primary" data-pay-pdf>${esc(t("pay.pdf"))}</button>` +
      `<button type="button" class="btn btn-ghost" data-pay-full ${PAY.busy[k + ":full"] ? "disabled" : ""}>${esc(t(PAY.busy[k + ":full"] ? "pay.fullBusy" : "pay.full"))}</button></p>` +
      `<p class="pay-next">${esc(t("pay.fullNote"))}</p>` +
      (PAY.err[k + ":full"] ? `<p class="pay-err" role="alert">${esc(t("pay.err." + PAY.err[k + ":full"]))}</p>` : "") + `</div>`;
  } else {
    el.innerHTML = `<div class="pay-in"><p class="eyebrow">${esc(t("pay.eyebrow"))}</p><h3>${esc(t("pay.title"))}</h3>` +
      `<div class="pay-cols"><div><h4>${esc(t("pay.freeH"))}</h4><ul><li>${esc(t("pay.free1"))}</li><li>${esc(t("pay.free2"))}</li><li>${esc(t("pay.free3"))}</li></ul></div>` +
      `<div><h4>${esc(t("pay.paidH"))}</h4><ul><li>${esc(t("pay.paid1"))}</li><li>${esc(t("pay.paid2"))}</li><li>${esc(t("pay.paid3"))}</li><li>${esc(t("pay.paid4"))}</li></ul></div></div>` +
      `<p class="pay-act"><button type="button" class="btn btn-primary" data-pay ${busy ? "disabled" : ""}>${esc(busy ? t("pay." + busy) : price ? t("pay.btnP", { p: price }) : t("pay.btn"))}</button>` +
      `<span class="muted">${esc(t("pay.note"))}</span></p>` + (err ? `<p class="pay-err" role="alert">${esc(t("pay.err." + err))}</p>` : "") +
      `<p class="pay-next">${esc(t("pay.next"))} <a href="${esc(t("footer.termsHref"))}" target="_blank" rel="noopener">${esc(t("pay.legal"))}</a></p></div>`;
  }
  const b = el.querySelector("[data-pay]"); if (b) b.onclick = () => payStart(r);
  const f = el.querySelector("[data-pay-full]"); if (f) f.onclick = () => payFull(r);
  const pp = el.querySelector("[data-pay-pdf]"); if (pp) pp.onclick = () => $("pdf").click();
}
const loadPaddle = () => PAY.paddle || (PAY.paddle = loadScript("https://cdn.paddle.com/paddle/v2/paddle.js").then(() => {
  const P = window.Paddle; if (!P) throw new Error("paddle");
  if (PAY.cfg.env !== "production") P.Environment.set("sandbox");
  P.Initialize({ token: PAY.cfg.client_token, eventCallback: e => { if (e && e.name === "checkout.completed") Object.keys(payGet("landsight.paypend")).forEach(payPoll); } });
  return P; }));
async function payStart(r) {
  const k = payKey(r); PAY.busy[k] = "opening"; PAY.err[k] = ""; payApply(r);
  try {
    const res = await fetch(payBase() + "/v1/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lat: r.lat, lon: r.lon, label: String(locName(r.id) || "").slice(0, 150) || null }) });
    if (!res.ok) throw new Error(res.status === 429 ? "rate" : "start");
    const c = await res.json(), pend = payGet("landsight.paypend");
    pend[k] = { txn: c.transaction_id, claim: c.claim, t: Date.now(), id: r.id }; paySet("landsight.paypend", pend);
    const P = await loadPaddle();
    P.Checkout.open({ transactionId: c.transaction_id, settings: { locale: LANG, displayMode: "overlay", theme: "light" } });
    PAY.busy[k] = "";
  } catch (e) { PAY.busy[k] = ""; PAY.err[k] = e.message === "rate" ? "rate" : "start"; }
  payApply(r);
}
async function payPoll(k) {
  if (PAY.poll[k]) return; const p = payGet("landsight.paypend")[k]; if (!p) return;
  PAY.poll[k] = true; PAY.busy[k] = "waiting"; const r0 = R[state.loc]; if (r0 && payKey(r0) === k) payApply(r0);
  for (let i = 0; i < 40; i++) {   // ~2 min: webhook Paddle zwykle dochodzi w kilka sekund, a serwer i tak pyta Paddle API
    try { const res = await fetch(`${payBase()}/v1/unlock/status?txn=${encodeURIComponent(p.txn)}&claim=${encodeURIComponent(p.claim)}`);
      if (res.status === 404) break;
      const s = await res.json();
      if (s.status === "paid" && s.token) { const u = payGet("landsight.unlock"); u[k] = { token: s.token, exp: s.exp, txn: p.txn, claim: p.claim }; paySet("landsight.unlock", u);
        const pend = payGet("landsight.paypend"); delete pend[k]; paySet("landsight.paypend", pend); PAY.busy[k] = ""; PAY.err[k] = "";
        break; } } catch (e) {}
    await new Promise(z => setTimeout(z, 3000));
  }
  PAY.poll[k] = false; if (PAY.busy[k] === "waiting") { PAY.busy[k] = ""; PAY.err[k] = "pending"; }
  const r = R[state.loc]; if (r && payKey(r) === k) renderVerdict(r);
}
async function payFull(r) {   // pełny raport z serwera: liczony raz (Cloud Storage), potem z cache; zapis jako plik JSON
  const k = payKey(r), bk = k + ":full"; PAY.busy[bk] = true; PAY.err[bk] = ""; payApply(r);
  try {
    let res;
    // 409 = ten raport liczy właśnie inna instancja: ponawiamy z narastającą przerwą 5 s → 30 s (nie krócej niż Retry-After), łącznie do ~15 min
    for (let i = 0, waited = 0; ; i++) {
      res = await fetch(payBase() + "/v1/report", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + payToken(r) }, body: JSON.stringify({ lat: r.lat, lon: r.lon, label: String(locName(r.id) || "").slice(0, 150) || null }) });
      if (res.status !== 409 || waited > 900) break;
      const ra = +res.headers.get("retry-after") || 0, ms = Math.min(30000, Math.max(ra * 1000, 5000 * 1.5 ** i));
      waited += ms / 1000; await new Promise(z => setTimeout(z, ms));
    }
    if (res.status === 402) { const u = payGet("landsight.unlock"); delete u[k]; paySet("landsight.unlock", u); throw new Error("expired"); }
    if (!res.ok) throw new Error("full");
    const blob = await res.blob(), a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `landsight-${k}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
  } catch (e) { PAY.err[bk] = e.message === "expired" ? "expired" : "full"; }
  PAY.busy[bk] = false; if (state.loc === r.id) renderVerdict(r);
}
function renderVerdictNow(r) {
  const el = $("verdict"); if (!el || !r || state.loc !== r.id) return;
  payApply(r); const lock = payLocked(r);
  // pozycje bez danych na końcu listy: na górze to, co wiemy
  el.hidden = false; const I0 = byStage(verdictItems(r)), I = I0.map((x, n) => [x, n]).sort((a, b) => stageOf(a[0].k) - stageOf(b[0].k) || (a[0].st === "na") - (b[0].st === "na") || a[1] - b[1]).map(a => a[0]), nb = I.filter(i => i.st === "bad").length, nw = I.filter(i => i.st === "warn").length, wait = I.some(i => i.st === "wait");
  const head = nb ? ["bad", t("vd.headBad", { a: tn("vd.nBad", nb) + (nw ? t("vd.and") + tn("vd.nWarn", nw) : "") })] : nw ? ["warn", t("vd.headWarn", { a: tn("vd.nWarn", nw) })] : ["good", t("vd.headOk")];
  const ic = { good: "✓", warn: "!", bad: "✕", wait: "…", na: "–" };
  const li = i => { const d = detailOf(i.k); return `<li class="${i.st}${popOf(r.id, i.k, i.st)}"><span class="vd-ic" aria-hidden="true">${ic[i.st]}</span><div><b>${esc(t("vd.k." + i.k))}</b> <span class="vd-st">${esc(t("vd.s." + i.st))}</span><small>${esc(i.txt)}</small>${d || i.go || i.retry ? `<span class="vd-go">${d ? `<a href="#${d}" data-sec="${d}">${esc(t("vd.more"))}</a>` : ""}${i.go ? `<a href="#" data-goto="${i.go}">${esc(t("vd.onMap"))}</a>` : ""}${i.retry ? retryBtn(i.retry) : ""}</span>` : ""}</div></li>`; };
  // etap: co widać w raporcie (pozycje) i co potwierdzić samodzielnie (kroki dla pozycji z ryzykiem, uwagą albo bez danych)
  const stages = STAGES.map(([sk], n) => { const L = I.filter(i => stageOf(i.k) === n); if (!L.length) return "";
    const rk = { bad: 0, warn: 1, na: 2 }, need = [...new Set(L.filter(i => i.st in rk).sort((a, b) => rk[a.st] - rk[b.st]).map(i => i.k))].filter(k => DICT[LANG]["chk." + k]).map(k => t("chk." + k));
    if (sk === "time") need.push(t("chk.docs"), t("chk.visit"));
    const c = st => L.filter(i => i.st === st).length;
    if (lock && n > 0) return `<section class="vd-stage locked"><header><span class="vd-n">${n + 1}</span><div><h4>${esc(t("st." + sk))}</h4><p>${esc(t("st." + sk + "Sub"))}</p></div><span class="vd-cnt"><span>${esc(tn("pay.items", L.length))}</span></span></header><p class="vd-lock">${esc(t("pay.stLocked"))} <a href="#pay" data-sec="pay">${esc(t("pay.how"))}</a></p></section>`;
    return `<section class="vd-stage"><header><span class="vd-n">${n + 1}</span><div><h4>${esc(t("st." + sk))}</h4><p>${esc(t("st." + sk + "Sub"))}</p></div><span class="vd-cnt">${["bad", "warn"].filter(c).map(st => `<span class="${st}">${esc(t("vd.s." + st))}: ${fmt0(c(st))}</span>`).join("")}</span></header>` +
      `<div class="vd-cols"><div><h5>${esc(t("st.seen"))}</h5><ul class="vd-list">${L.map(li).join("")}</ul></div>` +
      `<div class="vd-self"><h5>${esc(t("st.self"))}</h5>${need.length ? `<ul>${need.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted">${esc(t("st.selfNone"))}</p>`}</div></div></section>`; }).join("");
  $("verdict-b").innerHTML = `<p class="vd-head ${head[0]}"><b>${esc(head[1])}</b>${wait ? ` <span class="muted">${esc(t("vd.wait"))}</span>` : ""}</p>${stages}<p class="vd-foot">${esc(t("vd.foot"))}</p>`;
  renderBrief(r, I, head, wait); renderKpis(I); syncRnav(); renderXpl(r, I, head);
  $("verdict-b").querySelectorAll("[data-sec]").forEach(a => a.onclick = e => { e.preventDefault(); goSec(a.dataset.sec); });
  $("verdict-b").querySelectorAll("[data-goto]").forEach(a => a.onclick = e => { e.preventDefault(); const g = a.dataset.goto;
    if (g === "mpzp" || g === "permits") { const sec = $(g); if (g === "mpzp" && sec) return sec.scrollIntoView({ behavior: "smooth", block: "start" }); }
    setLayer(g); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); });
}
function view() {
  if (GLON()) {   // przekształcenie liczone wokół środka ekranu: Merkator i UTM różnią się skalą na 4 km o kilka metrów, a nakładka musi trafiać w zdjęcie co do piksela
    const n = R[state.loc].px, m = GL.map, c = m.getCenter(), [gx, gy] = GL.toGrid(c.lng, c.lat), d = n / 2 ** (m.getZoom() - GL.fit) / 4;
    const p0 = m.project(GL.toLL(gx - d, gy - d)), p1 = m.project(GL.toLL(gx + d, gy + d)), sx = (p1.x - p0.x) / (2 * d), sy = (p1.y - p0.y) / (2 * d);
    const s = (sx + sy) / 2; return { s, ox: (p0.x + p1.x) / 2 - gx * s, oy: (p0.y + p1.y) / 2 - gy * s, n }; }
  const n = R[state.loc].px, s = Math.min(size, sizeH) / n * state.zoom; return { s, ox: size / 2 - state.cx * s, oy: sizeH / 2 - state.cy * s, n }; }
function clampCenter() { const n = R[state.loc].px, half = n / 2 / state.zoom; state.cx = Math.max(half, Math.min(n - half, state.cx)); state.cy = Math.max(half, Math.min(n - half, state.cy)); }
const YRS = {};   // id → funkcja dociągająca środkowe lata (null, gdy już zamówione)
const moreYears = r => { const f = YRS[r.id]; if (f) f(); };
const yearOK = (r, yi) => !!(IMGS[`${r.id}/rgb_${r.years[yi].year}.jpg`] && ARRV[`${r.id}/ndvi_${r.years[yi].year}.png`]);
function draw() {
  if (!ctx || comp.id !== state.loc || !comp.dem) return;
  const r = R[state.loc], gl = GLON(); if (!gl) clampCenter(); const { s, ox, oy, n } = view(), layer = state.layer;
  if (YRS[r.id] && (layer === "rgb" || layer === "ndvi" || (state.yi > 0 && state.yi < r.years.length - 1))) moreYears(r);
  $("stage").classList.toggle("zoomed", state.zoom > 1.001); $("stage").classList.toggle("gl", gl); $("stage").classList.toggle("cmp", !!state.cmp);
  if (layer === "relief") loadReliefHi(r); else if (layer === "isok") loadIsokHi(r); else if (layer === "mpzp") loadMpzpMap(r);
  else if (layer === "permits") loadPermits(r); else if (layer === "heat") loadLst(r); else if (layer === "view") loadView(r); else if (layer === "slide") loadSlide(r); else if (layer === "media") loadMedia(r); else if (layer === "osm" || layer === "noise") loadOsm(r); else if (layer === "sun") loadSun(r);
  const waitAer = (layer === "aerial" || OVL[layer]) && (gl ? (!GL.ok[r.id] || GL.aerBusy) && !glBad(r) : !aerBest(r) && !(AER.id === r.id && AER.failed));
  const waitDet = (layer === "relief" && RELHI[r.id] && RELHI[r.id].busy) || (layer === "isok" && ISOKHI[r.id] && ISOKHI[r.id].busy) || (layer === "mpzp" && MPT[r.id] && MPT[r.id].busy) || (layer === "permits" && PERMITS[r.id] && PERMITS[r.id].busy) || (layer === "heat" && LST[r.id] && LST[r.id].busy) || (layer === "view" && VIEW[r.id] && VIEW[r.id].busy) || (layer === "slide" && SLIDE[r.id] && SLIDE[r.id].busy) || (layer === "media" && MEDIA[r.id] && MEDIA[r.id].busy) || (layer === "sun" && SUNS[r.id] && SUNS[r.id].busy) || (layer === "noise" && OSM[r.id] && OSM[r.id].busy) || (layer === "osm" && OSM[r.id] && OSM[r.id].busy);
  $("aer-load").hidden = !(waitAer || waitDet); $("aer-load-t").textContent = t(waitDet ? ({ mpzp: "lg.mpzpWait", permits: "pm.wait", heat: "lg.lstWait", view: "vw.wait", slide: "vd.slideWait", media: "md.wait", osm: "osm.wait", noise: "osm.wait", sun: "sun.loading" }[layer] || "lg.detailWait") : "lg.aerialWait");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); if (gl) { ctx.clearRect(0, 0, size, sizeH); GL.dim = null; GL.opaque = false; } else { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, size, sizeH); }
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = state.zoom > 2.5 ? "low" : "high";
  let left = "", right = "";
  const yi = yearOK(r, state.yi) ? state.yi : r.years.length - 1;   // rok jeszcze się wczytuje: na chwilę ostatni
  if (state.cmp && (layer === "rgb" || layer === "ndvi" || layer === "event")) {
    paintLayer(ctx, dpr, r, layer === "event" ? "event-pre" : layer, 0, ox, oy, s);
    const sx = size * state.split; ctx.save(); ctx.beginPath(); ctx.rect(sx, 0, size - sx, sizeH); ctx.clip(); paintLayer(ctx, dpr, r, layer, yi, ox, oy, s); ctx.restore();
    ctx.fillStyle = "#fff"; ctx.fillRect(sx - 1, 0, 2, sizeH); ctx.beginPath(); ctx.arc(sx, sizeH / 2, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#0D1524"; ctx.font = "600 13px Inter, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("⟷", sx, size / 2 + 1);
    left = layer === "event" ? evPre(r) : String(r.years[0].year); right = layer === "event" ? dateFmt(r.event.date) : String(r.years[state.yi].year);
  } else paintLayer(ctx, dpr, r, layer, yi, ox, oy, s);
  const CA = gl && glCmp(r), sh = $("split-h");
  sh.hidden = !(gl && state.cmp && (CA || layer === "rgb" || layer === "ndvi" || layer === "event"));
  if (!sh.hidden) { sh.style.left = (size * state.split) + "px"; sh.setAttribute("aria-valuenow", Math.round(state.split * 100)); }
  if (CA) {   // linia podziału nad dwiema mapami ze zdjęciami lotniczymi
    const sx = size * state.split;
    ctx.fillStyle = "#fff"; ctx.fillRect(sx - 1, 0, 2, sizeH); ctx.beginPath(); ctx.arc(sx, sizeH / 2, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#0D1524"; ctx.font = "600 13px Inter, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("⟷", sx, size / 2 + 1);
    left = String(CA.list[CA.l || 0].y); right = String(CA.list[CA.i].y);
  }
  drawParcel(r, ox, oy, s);
  const px = ox + r.pin[0] * n * s, py = oy + r.pin[1] * n * s, rad = 50 * s;
  ctx.save(); ctx.setLineDash([5, 5]); ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.beginPath(); ctx.arc(px, py, rad, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  ctx.font = "500 10.5px 'JetBrains Mono', monospace"; ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.textAlign = "left"; ctx.textBaseline = "bottom"; ctx.fillText("500 m", px + rad * 0.72 + 4, py - rad * 0.72);
  ctx.beginPath(); ctx.arc(px, py, 9, 0, Math.PI * 2); ctx.fillStyle = "rgba(36,64,214,.35)"; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = "#0D1210"; ctx.stroke();
  if (layer === "change") r.patches.forEach((p, i) => { const x = ox + p.x * n * s, y = oy + p.y * n * s;
    ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fillStyle = "#FF4D3D"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.font = "600 10.5px 'JetBrains Mono', monospace"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(i + 1, x, y + .5); });
  if (gl) glApply();   // nazwy ulic: nad zdjęciem z MapLibre ostre na każdym przybliżeniu, nad obrazem z Sentinel-2 rysowane na nakładce
  if (!gl || GL.opaque) drawLabels(ox, oy, s);
  const L = layerDef(layer);
  const AT = aerT(r), HT = shT(r), he = HT && HT.list[HT.i];
  $("ovl-tl").textContent = state.cmp && left ? `◀ ${left}` : AT ? t("lg.aerYear", { y: AT.list[AT.i].y }) : he ? t(he.alt > 0.5 ? "lg.sunAt" : "lg.sunNight", { d: dateFmt(shDate()), t: shHm(he.lm), a: fmt(he.alt, 0) }) : (L.time ? dateFmt(r.years[state.yi].date) : layer === "event" ? dateFmt(r.event.date) : t("ly." + layer) + (layer === "aerial" && !(gl ? GL.ok[r.id] : aerBest(r)) ? " · " + t("lg.aerialLoading") : ""));
  $("ovl-tr").textContent = state.cmp && right ? `${right} ▶` : layer === "sun" ? "NMPT LiDAR GUGiK" : layer === "aerial" ? "GUGiK · ~0,25 m/px" : layer === "mpzp" ? "KIMPZP · GUGiK" : layer === "permits" ? "GUNB · ULDK" : layer === "view" ? "LiDAR GUGiK · Copernicus GLO-30" : layer === "slide" ? "PIG-PIB · SOPO" : layer === "media" ? "KIUT GUGiK · GESUT" : layer === "osm" ? "© OpenStreetMap" : layer === "noise" ? (OSM[r.id] && OSM[r.id].off && OSM[r.id].off.polys.length ? "GIOŚ · mapy akustyczne" : t("lg.nzTr")) : layer === "isok" ? "Wody Polskie · ISOK" : layer === "relief" ? (RELHI[r.id] && RELHI[r.id].c ? "LiDAR GUGiK · ~3 m/px" : "LiDAR · 10 m/px") : layer === "heat" && LST[r.id] && LST[r.id].ok ? "Landsat 8/9 · 30 m" : `Sentinel-2 · 10 m/px`;
  const mPerPx = 10 / s; let len = 1000; for (const c of [500, 250, 100]) if (len / mPerPx > size * 0.32) len = c;
  $("sb-i").style.width = (len / mPerPx) + "px"; $("sb-l").textContent = len >= 1000 ? "1 km" : len + " m";
  const ti = sliderI(); document.querySelectorAll("#ticks span").forEach(tk => tk.classList.toggle("on", +tk.dataset.i === ti));
  document.querySelectorAll("#strip [data-yi]").forEach(b => { const on = +b.dataset.yi === ti; if (b.getAttribute("aria-pressed") !== String(on)) { b.setAttribute("aria-pressed", on); const st = $("strip"); if (on && !st.hidden) st.scrollTo({ left: b.offsetLeft - st.clientWidth / 2 + b.clientWidth / 2, behavior: "smooth" }); } });
  if (layer === "rgb" || layer === "sun") renderLegend(layer);
}
function toData(e) { const b = cv.getBoundingClientRect(), sx = e.clientX - b.left, sy = e.clientY - b.top, { s, ox, oy, n } = view(); return { sx, sy, x: (sx - ox) / s, y: (sy - oy) / s, n }; }

// ---------- zdjęcie lotnicze: ortofotomapa GUGiK (WMS, EPSG:3857, CORS), rzutowana afinicznie na siatkę UTM ----------
// stan osobny dla każdej lokalizacji: spóźnione obrazy poprzedniego raportu niczego nie blokują
let AER = { id: "", img: {}, busy: {}, c: null, failed: false };
const aerFor = r => (AER.id === r.id ? AER : (AER = { id: r.id, img: {}, busy: {}, c: null, bbox: null, failed: false }));
const aerBest = r => (AER.id === r.id ? AER.img[4096] || AER.img[2048] || AER.img[1024] || null : null);
function mercPx(r, bb) {                          // narożniki prostokąta w EPSG:3857 → piksele siatki raportu (UTM)
  const crs = "EPSG:" + r.epsg;
  if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
  const back = proj4("EPSG:3857", crs), [bx0, , , by1] = r.bounds, [x0, y0, x1, y1] = bb;
  return [[x0, y1], [x1, y1], [x0, y0]].map(p => { const [X, Y] = back.forward(p); return [(X - bx0) / 10, (by1 - Y) / 10]; });
}
function drawAffine(g, k, im, c, ox, oy, s) {
  const [p0, p1, p2] = c.map(([x, y]) => [ox + x * s, oy + y * s]), w = im.naturalWidth || im.width;
  g.save(); g.imageSmoothingQuality = "high";
  g.setTransform(k * (p1[0] - p0[0]) / w, k * (p1[1] - p0[1]) / w, k * (p2[0] - p0[0]) / w, k * (p2[1] - p0[1]) / w, k * p0[0], k * p0[1]);
  g.drawImage(im, 0, 0); g.restore();
}
function aerialGeom(r) {
  const crs = "EPSG:" + r.epsg;
  if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
  const [bx0, by0, bx1, by1] = r.bounds, to = proj4(crs, "EPSG:3857"), back = proj4("EPSG:3857", crs);
  const pts = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(p => to.forward(p));
  const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0])), y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
  const c = [[x0, y1], [x1, y1], [x0, y0]].map(p => { const [X, Y] = back.forward(p); return [(X - bx0) / 10, (by1 - Y) / 10]; });
  return { bbox: [x0, y0, x1, y1], c };
}
// y = rok: archiwalna ortofotomapa (StandardResolutionTime, stan na koniec roku); bez roku najnowsza
function aerialUrl(bbox, px, y) {
  const b = typeof bbox === "string" ? bbox : bbox.map(v => v.toFixed(1)).join(",");
  if (API) return `api/ortho?bbox=${b}&px=${px}&v=2` + (y ? `&t=${y}` : "");   // przez Workera: cache na brzegu Cloudflare
  return `https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution${y ? "Time" : ""}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=&CRS=EPSG:3857` +
    `&BBOX=${b}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg` + (y ? `&TIME=${y}-12-31T00:00:00Z` : "");
}
// GUGiK co kilka zapytań oddaje jednolity biały/czarny obraz zamiast zdjęcia: sprawdzamy każdy kafel
// (pomniejszenie do 16 × 16 px; puste = wszystkie piksele równe i białe/czarne) i ponawiamy do 4 razy
async function aerBlank(blob) {
  try {
    const bm = await createImageBitmap(blob, { resizeWidth: 16, resizeHeight: 16 });
    const c = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(16, 16) : Object.assign(document.createElement("canvas"), { width: 16, height: 16 });
    const g = c.getContext("2d"); g.drawImage(bm, 0, 0, 16, 16); bm.close && bm.close();
    const d = g.getImageData(0, 0, 16, 16).data, v = d[0];
    if (v > 5 && v < 250) return false;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - v) > 2 || Math.abs(d[i + 1] - v) > 2 || Math.abs(d[i + 2] - v) > 2) return false;
    return true;
  } catch (e) { return false; }
}
async function aerFetch(url, signal, tries = 4) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise(res => setTimeout(res, [0, 400, 1200, 2500][i]));
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    try {
      const r = await fetch(url, { signal });
      if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) { last = new Error("ortho " + r.status); continue; }
      const b = await r.blob();
      if (!(await aerBlank(b))) return b;
      last = new Error("ortho blank");
    } catch (e) { if (e.name === "AbortError") throw e; last = e; }
  }
  throw last || new Error("ortho");
}
// wczytywanie stopniowe: 1024 px (szybko) → 2048 px → 4096 px przy przybliżeniu
async function loadAerial(r, px = 1024) {
  if (!window.proj4) return;
  await apiReady;
  const A = aerFor(r);
  if (A.failed || A.img[px] || A.busy[px]) return;
  if (!A.c) { const g = aerialGeom(r); A.c = g.c; A.bbox = g.bbox; }
  A.busy[px] = true;
  const im = new Image(); im.crossOrigin = "anonymous"; im.decoding = "async";
  im.onload = async () => {
    try { await im.decode(); } catch (e) {}
    A.busy[px] = false; A.img[px] = im;
    if (AER !== A) return;
    draw();
    if (px === 1024) loadAerial(r, 2048);
  };
  im.onerror = () => {
    A.busy[px] = false;
    if (px !== 1024 || AER !== A) return;
    A.failed = true; if (GL) return;   // w MapLibre to tylko obraz do PDF
    draw();
    if (state.layer === "aerial") setLayer("rgb");
    document.querySelector('[data-layer="aerial"]')?.remove();
  };
  aerFetch(aerialUrl(A.bbox, px)).then(b => { im.src = URL.createObjectURL(b); }, () => im.onerror());
}
function drawAerial(r, ox, oy, s, g = ctx, k = dpr) {
  if (AER.id !== r.id || !AER.c) return false;
  if (g === ctx && !GL && state.zoom >= 2 && !AER.img[4096]) loadAerial(r, 4096);
  const im = aerBest(r); if (!im) return false;
  drawAffine(g, k, im, AER.c, ox, oy, s); return true;
}

// ---------- archiwalne zdjęcia lotnicze GUGiK: suwak lat na warstwie „Zdjęcie lotnicze” (tylko w MapLibre) ----------
// GUGiK nie podaje listy roczników, więc dla każdego roku pobieramy miniaturę 96 px (500 × 500 m wokół pinezki,
// ~2,5 kB) i zostawiamy lata, w których obraz się zmienił; ostatni rocznik = bieżąca ortofotomapa (ten sam cache co zawsze)
const AERT = {}, AERT_Y0 = 2003;
async function aerSig(blob) {
  const bm = await createImageBitmap(blob, { resizeWidth: 24, resizeHeight: 24 });
  const c = Object.assign(document.createElement("canvas"), { width: 24, height: 24 }), g = c.getContext("2d");
  g.drawImage(bm, 0, 0); bm.close && bm.close();
  const d = g.getImageData(0, 0, 24, 24).data, o = new Float32Array(576);
  for (let i = 0; i < 576; i++) o[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return o;
}
const AERT_KEY = id => "landsight.aert." + id, AERT_TTL = 30 * 864e5;
// ostatni rok w archiwum GUGiK (wymiar TIME z GetCapabilities, CORS, ~14 kB; zapamiętany na tydzień):
// dla późniejszych dat usługa zwraca pusty obraz, więc nie pytamy o nie wcale
async function aerTimeEnd() {
  const y1 = new Date().getFullYear();
  try { const c = JSON.parse(ls.get("landsight.aert.end") || "null"); if (c && Date.now() - c.t < 7 * 864e5 && c.y > 2000) return c.y; } catch (e) {}
  try {
    const x = await (await fetch("https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolutionTime?SERVICE=WMS&REQUEST=GetCapabilities", { signal: AbortSignal.timeout(6000) })).text();
    const m = x.match(/name="time"[^>]*>[^<]*\/(\d{4})-\d\d-\d\dT[^<\/]*\/P/);
    if (m) { const y = Math.min(+m[1], y1); ls.set("landsight.aert.end", JSON.stringify({ t: Date.now(), y })); return y; }
  } catch (e) {}
  return y1 - 1;
}
async function loadAerTime(r) {
  if (AERT[r.id] || !window.proj4) return;
  const S = AERT[r.id] = { busy: true, list: [], i: 0 };
  await apiReady;
  const crs = utmCrs(r), [b0, b1, b2, b3] = r.bounds, ll = proj4(crs, "EPSG:4326", [b0 + r.pin[0] * (b2 - b0), b3 - r.pin[1] * (b3 - b1)]);
  const m = proj4("EPSG:4326", "EPSG:3857").forward(ll), h = 250 / Math.cos(ll[1] * Math.PI / 180), bb = [m[0] - h, m[1] - h, m[0] + h, m[1] + h];
  const done = () => { S.i = Math.max(0, S.list.length - 1); S.busy = false; if (state.loc === r.id && state.layer === "aerial") setLayer("aerial"); loadHist(r); };
  // lista roczników zapamiętana w tej przeglądarce (30 dni): pasek od razu, miniatury z cache Workera / przeglądarki
  try { const c = JSON.parse(ls.get(AERT_KEY(r.id)) || "null");
    if (c && Date.now() - c.t < AERT_TTL && Array.isArray(c.y) && c.y.length > 1 && c.y.every(Number.isInteger)) {
      S.list = c.y.map(y => ({ y, th: (API ? glRoot() : "") + aerialUrl(bb, 96, y) })); return done(); } } catch (e) {}
  // wszystkie lata naraz (GUGiK odpowiada na 23 zapytania w ~3 s); ten sam nalot = identyczne bajty JPEG,
  // a na wypadek różnic w kodowaniu dodatkowo porównanie miniatur 24 × 24 px
  const y1 = new Date().getFullYear(), years = []; for (let y = AERT_Y0; y < y1; y++) years.push(y);
  const endP = aerTimeEnd();   // równolegle z miniaturami; bieżący rok dopiero, gdy jest już w archiwum
  const one = async y => { try {
    const b = await aerFetch(aerialUrl(bb, 96, y), null, API ? 1 : 2), buf = await b.arrayBuffer();   // Worker sam ponawia puste; lata bez zdjęć są puste naprawdę
    const hs = crypto.subtle ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", buf)).slice(0, 8)).join() : "";
    return { y, b, hs, g: await aerSig(b) }; } catch (e) { return null; } };
  const res = await Promise.all([...years.map(one), endP.then(e => e >= y1 ? one(y1) : null)]);
  let prev = null;
  for (const e of res) { if (!e) continue;
    let d = 99; if (prev) { if (e.hs && e.hs === prev.hs) continue; d = 0; for (let j = 0; j < 576; j++) d += Math.abs(e.g[j] - prev.g[j]); d /= 576; }
    if (!prev || d > 4) { S.list.push({ y: e.y, th: URL.createObjectURL(e.b) }); prev = e; } }   // miniatura zostaje na pasku roczników
  if (S.list.length > 1) ls.set(AERT_KEY(r.id), JSON.stringify({ t: Date.now(), y: S.list.map(e => e.y) }));
  done();
}
// ---------- historia działki: te same roczniki ortofotomapy, wycinek samej działki (z zapasem 12 m) ----------
// Bez automatycznego wykrywania zmian: naloty z różnych pór roku i kamer dawały fałszywe „zmiany” (zieleń skakała 89 → 9 → 84%),
// więc pokazujemy same wycinki z obrysem; kliknięcie otwiera ten rocznik na mapie (warstwa „Zdjęcie lotnicze”, suwak lat).
const HIST = window.LS_HIST = {}, HI_PX = 256;   // rozmiar z listy dozwolonych w Workerze /api/ortho (96, 256, …)
async function loadHist(r) {
  const A = AERT[r.id]; if (HIST[r.id] || !A || A.busy || A.list.length < 2 || !window.proj4) { if (state.loc === r.id) renderHist(r); return; }
  const st = HIST[r.id] = { busy: true }; if (state.loc === r.id) renderHist(r);
  try {
    const G = plotRingM(r), crs = utmCrs(r), to = p => proj4("EPSG:4326", "EPSG:3857").forward(proj4(crs, "EPSG:4326", p));
    const ring = (G.ring || Array.from({ length: 24 }, (_, k) => [G.pin[0] + 15 * Math.cos(k * Math.PI / 12), G.pin[1] + 15 * Math.sin(k * Math.PI / 12)])).map(to);
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]), k = 1 / Math.cos(proj4(crs, "EPSG:4326", G.pin)[1] * D2R);      // metry Merkatora na metr w terenie
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2, h = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 12 * k;
    const bb = [cx - h, cy - h, cx + h, cy + h], P = ring.map(([x, y]) => [(x - bb[0]) / (2 * h) * HI_PX, (bb[3] - y) / (2 * h) * HI_PX]);
    const Y = (await Promise.all(A.list.map(async (e, i) => { try { return { y: e.y, i, url: URL.createObjectURL(await aerFetch(aerialUrl(bb, HI_PX, e.y), null, API ? 1 : 3)) }; } catch (x) { return null; } }))).filter(Boolean);
    if (Y.length < 2) throw new Error("few years");
    Object.assign(st, { ok: true, years: Y, P, plot: !!G.ring, side: Math.round(2 * h / k) });
  } catch (e) { st.failed = true; }
  st.busy = false; if (state.loc === r.id) renderHist(r);
}
function renderHist(r) {
  const el = $("hist"); if (!el || state.loc !== r.id) return;
  const A = AERT[r.id], st = HIST[r.id], b = $("hist-b");
  if (A && !A.busy && A.list.length < 2) { el.hidden = true; return; }   // brak archiwum (albo jeden nalot): panelu nie ma
  el.hidden = false;
  if (!st || st.busy) { b.innerHTML = skel(t("hi.wait")); return; }
  if (!st.ok) { el.hidden = true; return; }
  const ring = `<svg viewBox="0 0 ${HI_PX} ${HI_PX}" aria-hidden="true"><polygon points="${st.P.map(p => p.map(v => v.toFixed(1)).join(",")).join(" ")}"/></svg>`, Y = st.years;
  let h = `<p class="vw-head"><b>${esc(t("hi.head", { n: Y.length, a: Y[0].y, b: Y[Y.length - 1].y }))}</b></p>`;
  h += `<div class="hi-strip">${Y.map(e => `<button type="button" data-hyi="${e.i}" aria-label="${esc(t("hi.alt", { y: e.y }))}"><span class="hi-img"><img src="${e.url}" alt="" width="${HI_PX}" height="${HI_PX}" loading="lazy">${ring}</span><span class="hi-y">${e.y}</span></button>`).join("")}</div>`;
  h += `${why(t(st.plot ? "hi.note" : "hi.notePt", { m: st.side }))}<div class="mp-foot"><span>${esc(t("hi.src"))}</span></div>`;
  b.innerHTML = h;
}
function bindHist() {
  $("hist").addEventListener("click", e => { const btn = e.target.closest("[data-hyi]"), r = R[state.loc]; if (!btn || !r) return;
    if (state.layer !== "aerial") setLayer("aerial");
    goSec("v-demo-map");
    if (aerT(r)) { stopPlay(); setYi(+btn.dataset.hyi); } });
}
const aerT = r => (GLON() && r && state.layer === "aerial" && AERT[r.id] && AERT[r.id].list.length > 1 ? AERT[r.id] : null);
// suwak lat: lata zdjęć lotniczych albo lata scen Sentinel-2
function syncSlider() {
  const r = R[state.loc], S = aerT(r), H = !S && shT(r), yi = $("year");
  const ys = S ? S.list.map(e => e.y) : H ? H.list.map(e => e.lm) : r.years.map(e => e.year);
  yi.max = ys.length - 1; yi.value = S ? S.i : H ? H.i : state.yi;
  if (H) $("sun-d").value = shDate();
  const key = (H ? "h" : "") + ys.join(), st = $("strip");
  st.hidden = !S; $("ticks").hidden = !!S;
  if (S && st.dataset.k !== key) { st.dataset.k = key;
    st.innerHTML = S.list.map((e, i) => `<button type="button" data-yi="${i}" aria-pressed="${i === S.i}"><img src="${e.th}" alt="" width="64" height="64"><span>${e.y}</span></button>`).join(""); }
  if ($("ticks").dataset.k !== key) { $("ticks").dataset.k = key; $("ticks").innerHTML = ys.map((y, i) => `<span data-i="${i}">${H ? (y % 180 ? "" : y / 60) : "’" + String(y).slice(2)}</span>`).join(""); }
}
const sliderI = () => { const r = R[state.loc], S = aerT(r) || shT(r); return S ? S.i : state.yi; };
function setYi(v) {
  const r = R[state.loc], S = aerT(r); $("year").value = v;
  const H = !S && shT(r);
  if (S) { S.i = v; glAerYear(r); } else if (H) H.i = v; else state.yi = v;
  draw();
}
// nowe źródła zamiast setTiles: MapLibre trzymałby kafle poprzedniego rocznika i na brzegach mieszał lata
function glSetOrto(map, u) {
  const before = map.getLayer("lbl") ? "lbl" : undefined;
  for (const id of ["orto", "lo"]) { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); }
  map.addSource("lo", { type: "raster", tiles: [u], tileSize: 256, maxzoom: 13 });
  map.addSource("orto", { type: "raster", tiles: [u], tileSize: 256, maxzoom: 19 });
  map.addLayer({ id: "lo", type: "raster", source: "lo", paint: { "raster-fade-duration": 0 } }, before);
  map.addLayer({ id: "orto", type: "raster", source: "orto", paint: { "raster-fade-duration": 120 } }, before);
}
// „Przed / po” na zdjęciach lotniczych: druga mapa (bez obsługi myszy) ze starszym rocznikiem, ta sama kamera,
// przycięta CSS do lewej części ekranu; prawa część to główna mapa z rocznikiem z suwaka
function glCmp(r) {
  const S = aerT(r), on = !!(S && state.cmp);
  if (!on) { if (GL.m2) GL.m2el.hidden = true; $("cmp-lw").hidden = true; return null; }
  if (!GL.m2) {
    const el = GL.m2el = document.createElement("div"); el.className = "gl gl2"; $("gl").after(el);
    const m2 = GL.m2 = new maplibregl.Map({ container: el, style: { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#1b1f24" } }] },
      interactive: false, attributionControl: false, renderWorldCopies: false, fadeDuration: 0, center: GL.map.getCenter(), zoom: GL.map.getZoom(), bearing: GL.map.getBearing() });
    GL.sync = () => GL.m2 && !GL.m2el.hidden && GL.m2.jumpTo({ center: GL.map.getCenter(), zoom: GL.map.getZoom(), bearing: GL.map.getBearing() });
    GL.map.on("move", GL.sync); m2.once("load", () => { GL.m2ok = true; draw(); });
  }
  const sel = $("cmp-l"), key = S.list.map(e => e.y).join();
  if (sel.dataset.k !== key) { sel.dataset.k = key; sel.innerHTML = S.list.map((e, i) => `<option value="${i}">${e.y}</option>`).join(""); }
  sel.value = S.l || 0; $("cmp-lw").hidden = false;
  GL.m2el.hidden = false; GL.m2el.style.clipPath = `inset(0 ${((1 - state.split) * 100).toFixed(2)}% 0 0)`;
  const u = glOrtoUrl(S.list[S.l || 0].y);
  if (GL.m2ok && GL.m2url !== u) { GL.m2url = u; glSetOrto(GL.m2, u); }
  GL.sync(); return S;
}
function glAerYear(r) {
  if (!GLON()) return; const S = AERT[r.id], y = S && S.list.length > 1 && S.i < S.list.length - 1 ? S.list[S.i].y : null, u = glOrtoUrl(y);
  if ((GL.aerUrl || glOrtoUrl()) === u) return; GL.aerUrl = u;
  const map = GL.map; glSetOrto(map, u);
  GL.dimKey = ""; GL.aerBusy = true;
  const done = () => { if (!GL.aerBusy) return; GL.aerBusy = false; draw(); };
  map.once("idle", done); setTimeout(done, 6000);   // kafle na brzegach bywają ponawiane kilka sekund: wskaźnik najwyżej 6 s
}

// ---------- mapa MapLibre GL: ortofotomapa GUGiK jako kafelki WMS, przesuwanie i przybliżanie ----------
// mapa jest obrócona o zbieżność południków, więc siatka UTM raportu leży na ekranie prosto; warstwy raportu,
// pinezkę i działkę rysuje nad nią przezroczysta nakładka #cv (te same funkcje co w PDF). Bez WebGL zostaje sam canvas.
let GL = null;   // { map, ready, id, fit, ll0, ll1, toGrid, toLL, ok: {}, err: {}, dim }
const GLON = () => !!(GL && GL.ready && GL.id === state.loc);
const glPaint = g => g === ctx && GLON();
const glBad = r => (GL.err[r.id] || 0) >= 6 && !GL.ok[r.id];       // kafelki ortofotomapy nie przychodzą: podkład z Sentinel-2
const glRoot = () => location.href.replace(/[?#].*$/, "").replace(/[^/]*$/, "");   // adres bezwzględny (kafelki pobiera MapLibre), bez kodowania {…}
function glOrtoUrl(y) {
  const px = (window.devicePixelRatio || 1) > 1.3 ? 512 : 256;
  return "lso://" + (API ? glRoot() : "") + aerialUrl("{bbox-epsg-3857}", px, y);
}
async function initGL() {
  try { const c = document.createElement("canvas"); if (!(c.getContext("webgl2") || c.getContext("webgl"))) return; } catch (e) { return; }
  GL = { ready: false, ok: {}, err: {}, dim: null, dimKey: "" };
  try {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "assets/vendor/maplibre-gl-5.24.1.css"; document.head.appendChild(css);
    await Promise.all([loadScript("assets/vendor/maplibre-gl-5.24.1.js"), apiReady]);
    const el = document.createElement("div"); el.id = "gl"; el.className = "gl"; $("stage").insertBefore(el, cv);
    // kafelki ortofotomapy przez protokół lso:// (sprawdzenie pustych kafli i ponowienia); pod spodem ta sama ortofotomapa
    // w niskiej rozdzielczości (z13, 1–4 kafle na raport): gdy szczegółowy kafel jednak nie przyjdzie, widać zdjęcie, a nie dziurę
    maplibregl.addProtocol("lso", async (params, ac) => ({ data: await (await aerFetch(params.url.slice(6), ac.signal)).arrayBuffer() }));
    const r0 = R[state.loc], sources = { orto: { type: "raster", tiles: [glOrtoUrl()], tileSize: 256, maxzoom: 19 },
        lo: { type: "raster", tiles: [glOrtoUrl()], tileSize: 256, maxzoom: 13 } },
      layers = [{ id: "bg", type: "background", paint: { "background-color": "#1b1f24" } }, { id: "lo", type: "raster", source: "lo", paint: { "raster-fade-duration": 0 } },
        { id: "orto", type: "raster", source: "orto", paint: { "raster-fade-duration": 120 } }];
    if (API) { sources.lbl = { type: "raster", tiles: [glRoot() + "api/tiles/{z}/{x}/{y}.png"], tileSize: 256, minzoom: 10, maxzoom: 18 };
      layers.push({ id: "lbl", type: "raster", source: "lbl", layout: { visibility: "none" } }); }
    const map = new maplibregl.Map({ container: el, style: { version: 8, sources, layers }, center: [r0.lon, r0.lat], zoom: 12,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, renderWorldCopies: false, fadeDuration: 0,
      cooperativeGestures: true, transformConstrain: glConstrain,
      locale: { "CooperativeGesturesHandler.WindowsHelpText": t("gl.coopWin"), "CooperativeGesturesHandler.MacHelpText": t("gl.coopMac"), "CooperativeGesturesHandler.MobileHelpText": t("gl.coopMobile") } });
    map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
    GL.map = map;
    map.on("error", e => { if (e.sourceId === "orto") { GL.err[state.loc] = (GL.err[state.loc] || 0) + 1; if (glBad(R[state.loc])) draw(); } });
    map.on("data", e => { if (e.sourceId === "orto" && e.tile && !GL.ok[state.loc]) { GL.ok[state.loc] = 1; draw(); } });
    map.on("move", () => { if (!GLON()) return; state.zoom = 2 ** (map.getZoom() - GL.fit); draw(); });
    map.on("click", e => { if (PICK.on && GLON()) pickAt(e.lngLat.lat, e.lngLat.lng, e.point.x, e.point.y); });
    await new Promise(res => { map.once("style.load", res); map.once("load", res); });   // nie czekamy na kafelki ("load" czeka na pierwszy pełny obraz)
    GL.ready = true;
    if (R[state.loc]) { glSetLoc(R[state.loc]); draw(); glFlyIn(); }
  } catch (e) {
    console.warn("MapLibre:", e); GL && GL.map && GL.map.remove(); $("gl")?.remove(); GL = null;
    if (R[state.loc]) { loadAerial(R[state.loc], 1024); draw(); }
  }
}
// kadr startowy: działka (obrys ULDK albo pinezka) z otoczeniem, okno 3,5 × szerokość działki, 180–600 m; f = przybliżenie względem całego obszaru
const ZMAX = 5;   // MapLibre: do 32× (okno ~125 m), ortofotomapa GUGiK ma ~0,25 m/px
function plotCam(r) {
  const n = r.px, mpp = (r.bounds[2] - r.bounds[0]) / n, ring = r.parcel && r.parcel.ring && r.parcel.ring.length > 2 ? r.parcel.ring : null;
  const pts = ring || [[r.pin[0] * n, r.pin[1] * n]], xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * mpp;
  const win = Math.max(180, Math.min(600, span * 3.5)), f = Math.min(2 ** ZMAX, Math.max(1, n * mpp / win));
  return { gx: (Math.min(...xs) + Math.max(...xs)) / 2, gy: (Math.min(...ys) + Math.max(...ys)) / 2, f };
}
// kamera nie wychodzi poza siatkę raportu (jak dawne clampCenter) i trzyma przybliżenie 1×–16×
function glConstrain(ll, z) {
  if (!GL || !GL.ready || !GL.id || GL.fly) return { center: ll, zoom: z };
  z = Math.max(GL.fit, Math.min(GL.fit + ZMAX, z));
  const n = GL.n, half = n / 2 / 2 ** (z - GL.fit), [gx, gy] = GL.toGrid(ll.lng, ll.lat);
  const cx = Math.max(half, Math.min(n - half, gx)), cy = Math.max(half, Math.min(n - half, gy));
  if (cx === gx && cy === gy) return { center: ll, zoom: z };
  const [lng, lat] = GL.toLL(cx, cy); return { center: new maplibregl.LngLat(lng, lat), zoom: z };
}
function glSetLoc(r) {
  const map = GL.map, crs = utmCrs(r), [b0, b1, b2, b3] = r.bounds, n = r.px, kx = (b2 - b0) / n, ky = (b3 - b1) / n;
  const inv = proj4(crs, "EPSG:4326"), fwd = proj4("EPSG:4326", crs), m = proj4(crs, "EPSG:3857");
  const m0 = m.forward([b0, b3]), m1 = m.forward([b2, b3]), bearing = -Math.atan2(m1[1] - m0[1], m1[0] - m0[0]) * 180 / Math.PI;
  GL.id = null; GL.toGrid = null;
  const toLL = (gx, gy) => inv.forward([b0 + gx * kx, b3 - gy * ky]);
  map.jumpTo({ center: toLL(n / 2, n / 2), zoom: 12, bearing });
  const a = map.project(toLL(0, 0)), b = map.project(toLL(n, 0));
  Object.assign(GL, { n, fit: 12 + Math.log2(Math.min(size, sizeH) / Math.hypot(b.x - a.x, b.y - a.y)), ll0: toLL(0, 0), ll1: toLL(n, 0), toLL,
    toGrid: (lng, lat) => { const [X, Y] = fwd.forward([lng, lat]); return [(X - b0) / kx, (b3 - Y) / ky]; } });
  map.setMinZoom(GL.fit - 0.01); map.setMaxZoom(GL.fit + ZMAX);
  GL.id = r.id; { const pc = plotCam(r), c = glConstrain(new maplibregl.LngLat(...toLL(pc.gx, pc.gy)), GL.fit + Math.log2(pc.f)); map.jumpTo(c); state.zoom = 2 ** (c.zoom - GL.fit); }
  if (AERT[r.id]) AERT[r.id].i = Math.max(0, AERT[r.id].list.length - 1);
  glAerYear(r); loadAerTime(r);
  if (AERT[r.id] && !AERT[r.id].busy && state.layer === "aerial") setLayer("aerial");   // lista lat gotowa przed mapą: pokaż pasek teraz
}
// przelot nad działkę: przy nowym adresie kamera zaczyna nieco wyżej (0,45×) i lekko obrócona, i zniża się do kadru działki (plotCam).
// Uruchamia się, gdy mapa jest na ekranie (inaczej przy pierwszym jej pokazaniu); przerywa go każdy ruch użytkownika.
let flyObs = null;
function glFlyIn() {
  if (!GLON() || RMOT.matches) return;
  GL.flyFor = GL.id; const st = $("stage");
  const go = () => {
    if (GL.flyFor !== GL.id || GL.fly || !GLON()) return; GL.flyFor = null;
    const map = GL.map, end = { center: map.getCenter(), zoom: GL.fit, bearing: map.getBearing() }, id = GL.id;
    end.zoom = map.getZoom();   // kadr działki z glSetLoc
    GL.fly = true; map.setMinZoom(GL.fit - 1); map.jumpTo({ zoom: end.zoom - 1.2, bearing: end.bearing - 9 });
    const fin = () => { GL.fly = false; if (GL.id === id) { map.setMinZoom(GL.fit - 0.01); if (map.getZoom() < GL.fit) map.jumpTo({ zoom: GL.fit }); } };
    // start dopiero, gdy kafle szerszego kadru dojdą (najwyżej 1,2 s), żeby nie przelatywać nad pustymi polami
    Promise.race([new Promise(res => map.once("idle", res)), new Promise(res => setTimeout(res, 1200))]).then(() => {
      if (GL.id !== id) return fin();
      map.easeTo({ ...end, duration: 1500, easing: x => 1 - Math.pow(1 - x, 3), essential: false }); map.once("moveend", fin);
    });
  };
  const b = st.getBoundingClientRect();
  if (b.height && b.top < innerHeight * 0.75 && b.bottom > innerHeight * 0.25) return go();
  if (!("IntersectionObserver" in window)) { GL.flyFor = null; return; }
  if (!flyObs) flyObs = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting) && GL && GL.flyFor) go(); }, { threshold: 0.45 });
  flyObs.disconnect(); flyObs.observe(st);
}
// składanie raportu: nagłówek, karta ustaleń i mapa wjeżdżają po kolei przy każdym otwarciu adresu; grupy niżej odsłaniają się przy przewijaniu
function assemble() {
  const v = $("v-demo"); if (!v || RMOT.matches) return;
  v.classList.remove("asm"); void v.offsetWidth; v.classList.add("asm");
  clearTimeout(assemble.t); assemble.t = setTimeout(() => v.classList.remove("asm"), 1600);
  reveal(document.querySelectorAll("#v-demo .rgroup, #verdict"));
}
// pozycja listy, która właśnie przestała czekać na dane, dostaje krótką animację (klasa pop)
const SEEN = {};
const popOf = (ns, k, st) => { const key = ns + "|" + k, was = SEEN[key]; SEEN[key] = st; return was === "wait" && st !== "wait" ? " pop" : ""; };
// przybliżenie f× (1 = cały obszar) ze środkiem w punkcie siatki; bez WebGL ustawia stan dawnego canvasu
function zoomTo(gx, gy, f, ease) {
  if (GLON()) { const o = { center: GL.toLL(gx, gy), zoom: GL.fit + Math.log2(f) }; return ease ? GL.map.easeTo({ ...o, duration: 450 }) : GL.map.jumpTo(o); }
  state.zoom = f; state.cx = gx; state.cy = gy;
}
function glResize() {
  if (!GLON()) return; const f = state.zoom, c = GL.map.getCenter();
  GL.map.resize(); if (GL.m2) GL.m2.resize(); const id = GL.id; glSetLoc(R[id]); GL.map.jumpTo({ center: c, zoom: GL.fit + Math.log2(f) });
}
// przygaszenie zdjęcia pod danymi: w trybie MapLibre przez właściwości warstwy rastrowej (nakładka jest przezroczysta)
function glApply() {
  const d = GL.dim, key = (d ? d.join() : "") + "|" + (LBL.on && !GL.opaque);
  if (key === GL.dimKey) return; GL.dimKey = key; const map = GL.map;
  for (const id of ["lo", "orto"]) {
    map.setPaintProperty(id, "raster-saturation", d ? d[0] - 1 : 0);
    map.setPaintProperty(id, "raster-brightness-max", d ? d[1] : 1);
  }
  if (map.getLayer("lbl")) map.setLayoutProperty("lbl", "visibility", key.endsWith("true") ? "visible" : "none");
}

// ---------- podkład z nazwami ulic (CARTO, dane OpenStreetMap), rzutowany kafelek po kafelku na siatkę UTM ----------
const LBL = { z: 15, on: ls.get("landsight.labels") !== "0", tiles: new Map(), failed: 0, key: "" };
function labelTiles(r) {
  if (!window.proj4) return [];
  const crs = "EPSG:" + r.epsg;
  if (!proj4.defs(crs)) proj4.defs(crs, `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`);
  const inv = proj4(crs, "EPSG:4326"), fwd = proj4("EPSG:4326", crs), [bx0, by0, bx1, by1] = r.bounds, z = LBL.z, n2 = 2 ** z;
  const ll = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(p => inv.forward(p));
  const tx = lon => (lon + 180) / 360 * n2, ty = lat => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n2;
  const lonOf = x => x / n2 * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n2))) * 180 / Math.PI;
  const x0 = Math.floor(Math.min(...ll.map(p => tx(p[0])))), x1 = Math.floor(Math.max(...ll.map(p => tx(p[0]))));
  const y0 = Math.floor(Math.min(...ll.map(p => ty(p[1])))), y1 = Math.floor(Math.max(...ll.map(p => ty(p[1]))));
  const out = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const c = [[x, y], [x + 1, y], [x, y + 1]].map(([cx, cy]) => { const [X, Y] = fwd.forward([lonOf(cx), latOf(cy)]); return [(X - bx0) / 10, (by1 - Y) / 10]; });
    out.push({ url: `api/tiles/${z}/${x}/${y}.png`, c });
  }
  return out;
}
async function loadLabels(r) {
  await apiReady;
  if (!API) { $("lbl-wrap").hidden = true; $("lbl-attr").hidden = true; return; }   // kafelki idą przez Workera z kluczem CARTO
  const key = r.id; if (LBL.key === key) return; LBL.key = key; LBL.list = labelTiles(r); LBL.failed = 0;
  for (const t of LBL.list) {
    if (LBL.tiles.has(t.url)) continue;
    const im = new Image(); im.crossOrigin = "anonymous"; im.decoding = "async";
    im.onload = () => { LBL.tiles.set(t.url, im); draw(); };
    im.onerror = () => { LBL.failed++; if (LBL.failed >= LBL.list.length) { $("lbl-wrap").hidden = true; $("lbl-attr").hidden = true; } };
    im.src = t.url;
  }
}
function drawLabels(ox, oy, s, g = ctx, k = dpr) {
  if (!LBL.on || !LBL.list) return;
  for (const t of LBL.list) {
    const im = LBL.tiles.get(t.url); if (!im) continue;
    const [p0, p1, p2] = t.c.map(([x, y]) => [ox + x * s, oy + y * s]), w = im.naturalWidth;
    g.save();
    g.setTransform(k * (p1[0] - p0[0]) / w, k * (p1[1] - p0[1]) / w, k * (p2[0] - p0[0]) / w, k * (p2[1] - p0[1]) / w, k * p0[0], k * p0[1]);
    g.drawImage(im, 0, 0); g.restore();
  }
}
function bindMap() {
  $("lbl").checked = LBL.on; $("lbl-attr").hidden = !LBL.on;
  $("lbl").addEventListener("change", e => { LBL.on = e.target.checked; ls.set("landsight.labels", LBL.on ? "1" : "0"); $("lbl-attr").hidden = !LBL.on; draw(); });
  $("layers").addEventListener("click", e => {
    if (e.target.closest("[data-more]")) { state.moreLayers = !state.moreLayers; syncLayerMenu(); if (state.moreLayers) document.querySelector("#layers .lyr-i")?.focus({ preventScroll: true }); return; }
    if (e.target.closest("[data-xpl]")) { state.moreLayers = false; syncLayerMenu(); setExplore(!XPL.on); return; }
    if (e.target.closest("[data-t3d]")) { state.moreLayers = false; syncLayerMenu(); stopPlay(); set3d(!state.t3); return; }
    const b = e.target.closest("[data-layer]"); if (b) { stopPlay(); state.moreLayers = false; if (state.t3) set3d(false); setLayer(b.dataset.layer); } });
  const closeMenu = f => { if (!state.moreLayers) return; state.moreLayers = false; syncLayerMenu(); if (f) document.querySelector("#layers .lyr-menu")?.focus(); };
  document.addEventListener("pointerdown", e => { if (!e.target.closest(".lyr-dd")) closeMenu(); });
  $("layers").addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(true); });
  $("year").addEventListener("input", e => { stopPlay(); setYi(+e.target.value); updateReadout(hover); });
  $("cmp").addEventListener("change", e => { state.cmp = e.target.checked; state.split = 0.5; draw(); });
  $("play").addEventListener("click", () => playing ? stopPlay() : startPlay());
  const zoomAt = (f, sx = size / 2, sy = sizeH / 2) => {
    if (GLON()) return GL.map.easeTo({ zoom: GL.map.getZoom() + Math.log2(f), around: GL.map.unproject([sx, sy]), duration: 250 });
    const { s, ox, oy } = view(), dx = (sx - ox) / s, dy = (sy - oy) / s;
    state.zoom = Math.max(1, Math.min(state.layer === "media" ? 10 : 6, state.zoom * f)); const s2 = Math.min(size, sizeH) / R[state.loc].px * state.zoom;
    state.cx = dx - (sx - size / 2) / s2; state.cy = dy - (sy - sizeH / 2) / s2; draw(); };
  $("z-in").onclick = () => zoomAt(1.6); $("z-out").onclick = () => zoomAt(1 / 1.6);
  $("z-plot").onclick = () => { const pc = plotCam(R[state.loc]); if (GLON()) return zoomTo(pc.gx, pc.gy, pc.f, true); state.zoom = Math.min(state.layer === "media" ? 10 : 6, pc.f); state.cx = pc.gx; state.cy = pc.gy; draw(); };
  $("z-0").onclick = () => { const n = R[state.loc].px; if (GLON()) return zoomTo(n / 2, n / 2, 1, true); state.zoom = 1; draw(); };
  cv.addEventListener("wheel", e => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const b = cv.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - b.left, e.clientY - b.top); }, { passive: false });
  cv.addEventListener("click", e => { if (!PICK.on || GLON() || state.cmp) return; const d = toData(e), r = R[state.loc], [b0, b1, b2, b3] = r.bounds;
    const [lon, lat] = proj4(utmCrs(r), "EPSG:4326", [b0 + d.x * (b2 - b0) / d.n, b3 - d.y * (b3 - b1) / d.n]); pickAt(lat, lon, d.sx, d.sy); });
  $("z-pick").onclick = () => setPick(!PICK.on); apiReady.then(() => { $("z-pick").hidden = !API; });
  cv.addEventListener("dblclick", e => { const b = cv.getBoundingClientRect(); zoomAt(2, e.clientX - b.left, e.clientY - b.top); });
  let drag = null;
  // ruch myszy: celownik to dwa elementy przesuwane przez CSS, a mapa przerysowuje się tylko przy przeciąganiu (raz na klatkę)
  const xh = document.createElement("div"); xh.className = "xh"; xh.hidden = true; xh.innerHTML = '<i class="xv"></i><i class="xz"></i>'; $("stage").insertBefore(xh, cv.nextSibling);
  const pending = { d: null, redraw: false, raf: 0 };
  const schedule = () => pending.raf ||= requestAnimationFrame(() => { pending.raf = 0;
    if (pending.redraw) { pending.redraw = false; draw(); }
    xh.hidden = !hover; if (hover) { xh.firstChild.style.transform = `translateX(${hover.sx}px)`; xh.lastChild.style.transform = `translateY(${hover.sy}px)`; }
    updateReadout(pending.d); });
  cv.addEventListener("pointerdown", e => { const d = toData(e);
    if (state.cmp && Math.abs(d.sx - size * state.split) < 22) drag = { split: true };
    else if (state.zoom > 1 && !GLON()) drag = { x: e.clientX, y: e.clientY, cx: state.cx, cy: state.cy };
    else if (state.cmp) { drag = { split: true }; state.split = d.sx / size; draw(); }
    if (drag) { cv.setPointerCapture(e.pointerId); $("stage").classList.add("dragging"); } });
  $("stage").addEventListener("pointermove", e => { if (e.target !== cv && !e.target.closest(".gl")) { hover = null; pending.d = null; return schedule(); }   // przyciski i podpisy na mapie
    const d = toData(e);
    if (drag && drag.split) state.split = Math.max(0.02, Math.min(0.98, d.sx / size));
    else if (drag) { const s = Math.min(size, sizeH) / R[state.loc].px * state.zoom; state.cx = drag.cx - (e.clientX - drag.x) / s; state.cy = drag.cy - (e.clientY - drag.y) / s; }
    hover = e.pointerType === "mouse" || !drag ? d : null; pending.d = d; pending.redraw ||= !!drag; schedule(); });
  const end = () => { drag = null; $("stage").classList.remove("dragging"); };
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  // uchwyt linii podziału w trybie MapLibre: mapę dalej można przesuwać, a linię przeciąga się tylko za uchwyt
  $("strip").addEventListener("click", e => { const b = e.target.closest("[data-yi]"); if (b) { stopPlay(); setYi(+b.dataset.yi); } });
  $("sun-d").addEventListener("change", e => { SHD.d = e.target.value || ""; stopPlay(); syncSlider(); draw(); });
  document.querySelectorAll("[data-sday]").forEach(b => b.addEventListener("click", () => {   // dzień wcześniej / później, ta sama godzina
    const lm = SHD.list[SHD.i] && SHD.list[SHD.i].lm, d = new Date(Date.parse(shDate() + "T12:00:00Z") + +b.dataset.sday * 864e5);
    SHD.d = d.toISOString().slice(0, 10); stopPlay(); const r = R[state.loc], H = shT(r);
    if (H && lm !== undefined) { const j = H.list.findIndex(e => e.lm === lm); if (j >= 0) H.i = j; }
    syncSlider(); draw(); }));
  $("cmp-l").addEventListener("change", e => { const S = aerT(R[state.loc]); if (S) { S.l = +e.target.value; draw(); } });
  const sh = $("split-h"); let shd = false;
  const shAt = e => { const b = $("stage").getBoundingClientRect(); state.split = Math.max(0.02, Math.min(0.98, (e.clientX - b.left) / b.width)); draw(); };
  sh.addEventListener("pointerdown", e => { shd = true; sh.setPointerCapture(e.pointerId); shAt(e); e.preventDefault(); });
  sh.addEventListener("pointermove", e => { if (shd) shAt(e); });
  sh.addEventListener("pointerup", () => shd = false); sh.addEventListener("pointercancel", () => shd = false);
  sh.addEventListener("keydown", e => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault();
    state.split = Math.max(0.02, Math.min(0.98, state.split + (e.key === "ArrowLeft" ? -0.05 : 0.05))); draw(); });
  $("stage").addEventListener("pointerleave", () => { hover = null; pending.d = null; schedule(); });
}
const PLAY = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>', PAUSE = '<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2" y="1.5" width="3" height="9" fill="currentColor"/><rect x="7" y="1.5" width="3" height="9" fill="currentColor"/></svg>';
function startPlay() { if ($("year").disabled) return; const n = +$("year").max, aer = !!aerT(R[state.loc]); if (sliderI() >= n) setYi(0);
  $("play").innerHTML = PAUSE; $("play").setAttribute("aria-label", t("demo.pause"));
  playing = setInterval(() => { if (GL && GL.aerBusy) return; const v = sliderI(); if (v >= n) return stopPlay(); setYi(v + 1); }, aer ? 1500 : shT(R[state.loc]) ? 280 : 900); }   // zdjęcia lotnicze potrzebują chwili na kafelki
function stopPlay() { if (playing) clearInterval(playing); playing = null; $("play").innerHTML = PLAY; $("play").setAttribute("aria-label", t("demo.play")); }
function updateReadout(d) {
  const r = R[state.loc], n = r.px; if (!r) return;
  let x = Math.round(r.pin[0] * n), y = Math.round(r.pin[1] * n), lab = t("ro.point");
  if (d && d.x >= 0 && d.y >= 0 && d.x < n && d.y < n) { x = Math.floor(d.x); y = Math.floor(d.y); lab = t("ro.cursor"); }
  const i = y * n + x, lat = r.lat - (y - n / 2) * 10 / 111320, lon = r.lon + (x - n / 2) * 10 / (111320 * Math.cos(r.lat * Math.PI / 180));
  const nd = ARRV[`${r.id}/ndvi_${r.years[state.yi].year}.png`];
  const cells = [
    [lab, `${lat.toFixed(5)}°N ${lon.toFixed(5)}°E`],
    [t("ro.elev"), comp.dem ? `${fmt0(r.dem.min + comp.dem[i] / 255 * (r.dem.max - r.dem.min))} ${t("ro.asl")}` : "—"],
    [`NDVI ${r.years[state.yi].year}`, nd ? fmt(nd[i] / 127.5 - 1, 2) : "—"],
    [t("ro.cover"), comp.landcover && WCC[comp.landcover[i]] ? wcName(comp.landcover[i]) : "—"],
    [t("ro.water"), comp.water ? `${comp.water[i]}${t("ro.time")}` : "—"],
    LST[r.id] && LST[r.id].ok ? [t("ro.lst"), degC(LST[r.id].g[i])] : [t("ro.heat"), comp.heat ? `${fmt0(comp.heat[i] / 2.55)}/100` : "—"],
  ];
  $("readout").innerHTML = cells.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join("");
}

// ---------- raport ----------
function renderReport(r) {
  $("share").hidden = !r.dynamic; $("share-url").hidden = true; $("share").textContent = t("dyn.share"); cmpButton(r);
  $("d-kind").textContent = locKind(r.id); $("d-name").textContent = locName(r.id); $("d-addr").textContent = r.addr ? fmtAddr(r.addr) : `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}`;
  $("d-parcel").textContent = parcelLine(r.parcel); $("d-parcel").hidden = !r.parcel;
  $("d-meta").innerHTML = `${r.lat.toFixed(4)}°N ${r.lon.toFixed(4)}°E<br>${esc(t("demo.scenesLine", { n: fmt0(r.metrics.n_scenes), a: r.first, b: r.last }))}` + (r.fromLink && r.generated ? `<br>${esc(t("dyn.sharedLine", { d: dateFmt(String(r.generated)) }))}` : "");
  $("d-gen").textContent = t("demo.dataTo", { d: dateFmt(r.years[r.years.length - 1].date) });
  // ocena łączna to ryzyka i kompletność listy kontrolnej (renderKpis); indeks 0–100 z satelity zostaje jako opisana liczba pomocnicza
  $("grade-note").textContent = t("score.idxNote");
  const calm = evMinor(r);
  $("alert-slot").innerHTML = r.event ? `<div class="alert${calm ? " calm" : ""}"><svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 1.5 17 16H1Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 7v4M9 13v.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><div><b>${esc(t(calm ? "alert.calmTitle" : "alert.title"))}</b>${esc(t(calm ? "alert.calmBody" : "alert.body", { d: dateFmt(r.event.date), ha: fmt(r.event.ha), p: fmt(r.event.near_pct || 0) }))}<br><button type="button" id="see-event">${esc(t("alert.show"))}</button></div></div>` : "";
  const se = $("see-event"); if (se) se.onclick = () => { setLayer("event"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); };
  $("cats").innerHTML = catsFor(r).map(c => { const [cl] = lvl(c.s), label = t("vd.s." + cl);   // te same słowa co na liście kontrolnej
    return `<div class="cat"><span class="nm">${esc(t("cat." + c.k))}</span><span class="pill ${cl}">${esc(label)}</span><span class="why">${esc(c.why)} <a href="#" data-goto="${c.layer}">${esc(t("cat.layer"))}</a></span></div>`; }).join("");
  $("cats").querySelectorAll("[data-goto]").forEach(a => a.onclick = e => { e.preventDefault(); setLayer(a.dataset.goto); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); });
  $("summary").innerHTML = summaryFor(r).map(p => `<p>${esc(p)}</p>`).join("");
  renderNdviChart(r); renderLost(r); renderLC(r); renderPatches(r); renderProv(r); renderMpzp(r); renderPermits(r); renderTemp(r); renderClimate(r); renderAir(r); renderNoise(r); renderPriv(r); renderHist(r); renderView(r); renderVerdict(r);
}
function renderNdviChart(r) {
  const el = $("ch-ndvi"), W = 720, H = 260, m = { l: 34, r: 12, t: 12, b: 26 };
  const t0 = Date.parse(`${r.years[0].year}-01-01`), t1 = Date.parse(`${r.last + 1}-01-01`);
  const X = v => m.l + (v - t0) / (t1 - t0) * (W - m.l - m.r), Y = v => m.t + (1 - v / 0.9) * (H - m.t - m.b);
  const pts = r.series.map(p => ({ ...p, t: Date.parse(p.d) })).filter(p => p.t >= t0);
  const byY = {}; pts.forEach(p => { const mo = +p.d.slice(5, 7); if (mo >= 6 && mo <= 8) (byY[p.d.slice(0, 4)] = byY[p.d.slice(0, 4)] || []).push(p.near); });
  const sm = Object.entries(byY).map(([y, a]) => { a.sort((p, q) => p - q); return { t: Date.parse(`${y}-07-15`), v: a[Math.floor(a.length / 2)] }; });
  let g = "";
  for (const v of [0, 0.3, 0.6, 0.9]) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${m.l - 6}" y="${Y(v) + 3.5}" text-anchor="end">${fmt(v, 1)}</text>`;
  for (let y = r.years[0].year; y <= r.last; y++) g += `<text x="${X(Date.parse(y + "-07-01"))}" y="${H - 6}" text-anchor="middle">${y}</text>` + (y > r.years[0].year ? `<line x1="${X(Date.parse(y + "-01-01"))}" x2="${X(Date.parse(y + "-01-01"))}" y1="${m.t}" y2="${H - m.b}" stroke="var(--line)" stroke-dasharray="2 4"/>` : "");
  g += pts.map(p => `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(Math.max(0, p.near)).toFixed(1)}" r="3.2" fill="var(--series-2)" opacity=".85"/>`).join("");
  g += `<path d="${sm.map((p, i) => (i ? "L" : "M") + X(p.t).toFixed(1) + " " + Y(p.v).toFixed(1)).join(" ")}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round"/>`;
  g += sm.map((p, i) => `<circle cx="${X(p.t)}" cy="${Y(p.v)}" r="${i === sm.length - 1 ? 5 : 3.5}" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2"/>`).join("");
  const last = sm[sm.length - 1]; if (last) g += `<text x="${X(last.t) - 8}" y="${Y(last.v) - 10}" text-anchor="end" style="fill:var(--ink);font-weight:500">${fmt(last.v, 2)}</text>`;
  g += `<line class="nd-x" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="var(--ink-3)" stroke-width="1" visibility="hidden"/><circle class="nd-c" r="6" fill="none" stroke="var(--ink)" stroke-width="2" visibility="hidden"/>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("ch.ndviAria"))}">${g}<rect class="nd-hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/></svg><div class="tt" hidden></div>`;
  const svg = el.querySelector("svg"), tt = el.querySelector(".tt"), hit = el.querySelector(".nd-hit"), xl = el.querySelector(".nd-x"), cc = el.querySelector(".nd-c");
  hit.addEventListener("pointermove", e => { const b = svg.getBoundingClientRect(), k = W / b.width, mx = (e.clientX - b.left) * k;
    let best = null, bd = 1e9; pts.forEach(p => { const d = Math.abs(X(p.t) - mx); if (d < bd) { bd = d; best = p; } }); if (!best) return;
    const cx = X(best.t), cy = Y(Math.max(0, best.near));
    xl.setAttribute("x1", cx); xl.setAttribute("x2", cx); xl.setAttribute("visibility", "visible"); cc.setAttribute("cx", cx); cc.setAttribute("cy", cy); cc.setAttribute("visibility", "visible");
    tt.hidden = false; tt.style.left = (cx / k) + "px"; tt.style.top = (cy / k) + "px";
    tt.innerHTML = `${dateFmt(best.d)} · NDVI <b>${fmt(best.near, 2)}</b><small>${esc(best.scene)}</small>`; });
  hit.addEventListener("pointerleave", () => { tt.hidden = true; xl.setAttribute("visibility", "hidden"); cc.setAttribute("visibility", "hidden"); });
}
function renderLost(r) {
  const el = $("ch-lost"), W = 420, H = 230, m = { l: 34, r: 8, t: 22, b: 26 }, d = r.sealed, max = Math.max(10, ...d.map(x => x.lost)) * 1.12;
  const bw = (W - m.l - m.r) / d.length, Y = v => m.t + (1 - v / max) * (H - m.t - m.b), step = max > 60 ? 20 : max > 25 ? 10 : 5; let g = "";
  for (let v = 0; v <= max; v += step) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${m.l - 6}" y="${Y(v) + 3.5}" text-anchor="end">${v}</text>`;
  d.forEach((x, i) => { const bx = m.l + i * bw + bw * 0.18, w = bw * 0.64, h = Math.max(0, Y(0) - Y(x.lost)), last = i === d.length - 1, rr = Math.min(4, h / 2, w / 2);
    if (h > 0) g += `<path d="M${bx} ${Y(0)} V${Y(x.lost) + rr} Q${bx} ${Y(x.lost)} ${bx + rr} ${Y(x.lost)} H${bx + w - rr} Q${bx + w} ${Y(x.lost)} ${bx + w} ${Y(x.lost) + rr} V${Y(0)} Z" fill="var(--series-1)" opacity="${last ? 1 : 0.55}"/>`;
    g += `<text x="${bx + w / 2}" y="${H - 7}" text-anchor="middle">’${String(x.year).slice(2)}</text>`;
    if (last) g += `<text x="${bx + w / 2}" y="${Y(x.lost) - 7}" text-anchor="middle" style="fill:var(--ink);font-weight:500">${fmt(x.lost, 0)} ha</text>`;
    g += `<rect x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${H - m.t - m.b}" fill="transparent" data-i="${i}"/>`; });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("ch.lostAria"))}">${g}</svg><div class="tt" hidden></div>`;
  const svg = el.querySelector("svg"), tt = el.querySelector(".tt");
  svg.querySelectorAll("rect[data-i]").forEach(rc => { rc.addEventListener("pointerenter", () => { const x = d[+rc.dataset.i], k = W / svg.getBoundingClientRect().width;
    tt.hidden = false; tt.style.left = ((m.l + (+rc.dataset.i + 0.5) * bw) / k) + "px"; tt.style.top = (Y(x.lost) / k) + "px";
    tt.innerHTML = `${t("ch.lostTip", { y: x.year, v: fmt(x.lost, 1) })}<small>${esc(t("ch.lostTip2", { g: fmt(x.green, 1) }))}</small>`; });
    rc.addEventListener("pointerleave", () => tt.hidden = true); });
  $("lost-title").textContent = t("ch.lostTitle", { y: r.first });
  const L = d[d.length - 1];
  $("lost-note").textContent = t("ch.lostNote", { y0: r.first, y: L.year, v: fmt(L.lost, 1), f: fmt0(L.lost / 0.714) }) + (greenUp(r.metrics) ? " " + t("ch.lostGain", { g: fmt(r.metrics.gain_ha) }) : "");
}
function renderLC(r) {
  const e = Object.values(r.landcover).sort((a, b) => b.aoi - a.aoi);
  const bar = k => e.filter(v => v[k] > 0.4).map(v => `<i style="width:${v[k]}%;background:${WCC[v.code]}" title="${esc(wcName(v.code))} ${fmt(v[k])}%"></i>`).join("");
  $("lc-bars").innerHTML = `<div class="lc-bar"><div class="lb"><span>${esc(t("lc.r500"))}</span></div><div class="lc-track">${bar("near")}</div></div><div class="lc-bar"><div class="lb"><span>${esc(t("lc.aoi"))}</span></div><div class="lc-track">${bar("aoi")}</div></div>`;
  $("lc-table").innerHTML = `<tr><th>${esc(t("lc.class"))}</th><th>500 m</th><th>4 × 4 km</th></tr>` + e.map(v => `<tr><td><span class="sw" style="background:${WCC[v.code]}"></span>${esc(wcName(v.code))}</td><td class="r">${fmt(v.near)}%</td><td class="r">${fmt(v.aoi)}%</td></tr>`).join("");
}
function dirTo(r, p) {
  const dx = (p.x - r.pin[0]) * 4000, dy = (r.pin[1] - p.y) * 4000, d = Math.hypot(dx, dy), a = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  const dist = d < 1000 ? fmt0(Math.round(d / 10) * 10) + " m" : fmt(d / 1000, 1) + " km";
  return `${dist} ${t("dir." + ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(a / 45) % 8])}`;
}
function renderPatches(r) {
  $("chg-span").textContent = `${r.first} → ${r.last}`;
  const NP = nearPatches(r), far = r.patches.length - NP.length;
  $("patches").innerHTML = NP.length ? NP.map(({ p, i }) => `<div class="patch"><span class="i">${i + 1}</span><span>${esc(t("chg.item", { ha: fmt(p.ha) }))}<small>${esc(t("chg.from", { d: dirTo(r, p) }))}</small></span><a href="#" data-p="${i}" style="font-size:13px">${esc(t("chg.show"))}</a></div>`).join("") + `<p style="font-size:13px;color:var(--ink-2);margin-top:12px">${esc(t("chg.note", { l: fmt(r.metrics.loss_ha), g: fmt(r.metrics.gain_ha) }))}</p>`
    : `<p style="color:var(--ink-2)">${esc(t(r.patches.length ? "chg.noneNear" : "chg.none"))}${r.patches.length ? " " + esc(t("chg.note", { l: fmt(r.metrics.loss_ha), g: fmt(r.metrics.gain_ha) })) : ""}</p>`;
  $("patches").querySelectorAll("[data-p]").forEach(a => a.onclick = e => { e.preventDefault(); const p = r.patches[+a.dataset.p];
    zoomTo(p.x * r.px, p.y * r.px, 2.6, true); setLayer("change"); $("stage").scrollIntoView({ behavior: "smooth", block: "center" }); });
}
function renderProv(r) {
  $("prov").innerHTML = `<div><b>${esc(t("prov.scenes"))}</b><ul class="mono" style="font-size:11.5px">${r.years.map(y => `<li>${y.year}: ${esc(y.scene)} <span style="color:var(--ink-3)">${esc(t("prov.median", { n: y.n - 1 }))}</span></li>`).join("")}${r.event ? `<li>${esc(t("prov.event"))}: ${esc((r.event.scenes || [r.event.scene]).join(", "))} vs ${esc(r.event.pre)}</li>` : ""}</ul></div>
  <div><b>${esc(t("prov.other"))}</b><ul><li>ESA WorldCover 10 m v200 (2021), CC BY 4.0</li><li>${esc(t("prov.dem", { s: r.dem_source || "Copernicus DEM GLO-30" }))}</li><li>JRC Global Surface Water v1.4, 1984–2021</li><li>${esc(t("prov.series", { n: fmt0(r.metrics.n_scenes) }))}</li></ul>
  <p style="margin-top:10px">${t("prov.limits")}</p></div>`;
}

// ---------- wyszukiwarka ----------
// wyszukiwarka adresów: ten sam komponent na stronie głównej (#hq) i w raporcie (#q)
const pendingLabel = new Map();          // nazwa adresu wybranego z listy, zanim raport się policzy
function bindSearch(q, sg) {
  if (!q || q.dataset.bound) return; q.dataset.bound = "1";
  const geo = { q: "", res: [] }; let hl = -1;
  const choices = () => [...sg.querySelectorAll("button[role=option]")];
  const norm = s => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l");
  const pin = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 15s5-4.6 5-8.5A5 5 0 0 0 3 6.5C3 10.4 8 15 8 15Z" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="6.5" r="1.8" fill="currentColor"/></svg>';
  const show = () => { const v = norm(q.value.trim());
    const hits = LOCS.filter(id => !v || norm(locName(id) + " " + R[id].name + " " + R[id].addr).includes(v));
    let h = hits.map((id, i) => `<button type="button" data-loc="${id}" class="${i === hl ? "hl" : ""}">${pin}<span>${esc(locName(id))}<small>${esc(R[id].addr)}</small></span></button>`).join("");
    if (API) {
      h = "";                            // w wersji z API nie pokazujemy przykładów, tylko Twoje raporty i wyniki wyszukiwania
      const mine = recent.get().filter(x => x.id !== state.loc && /^r-\d+-\d+$/.test(x.id) && (!v || norm(x.name).includes(v))).slice(0, 5);
      if (mine.length) h = `<div class="sg-h">${esc(t("dyn.recent"))}</div>` + mine.map(x => `<button type="button" data-loc="${esc(x.id)}">${pin}<span>${esc(shortLabel(x.name))}<small>${esc(t("dyn.kind"))}</small></span></button>`).join("") + h;
      if (v.length >= 3) {
        h += `<div class="sg-h">${esc(t("dyn.addresses"))}</div>`;
        const g = geo.q === q.value.trim() ? geo.res : null;
        if (!g) h += `<div class="note">${esc(t("dyn.searching"))}</div>`;
        else if (!g.length) h += `<div class="note">${esc(t("dyn.noResults"))}</div>`;
        else h += g.map((x, i) => `<button type="button" data-geo="${i}">${pin}<span>${esc(shortLabel(x.label))}<small>${esc(fmtAddr(x.label))}</small></span></button>`).join("");
      } else h += `<div class="note">${esc(t("dyn.hint"))}</div>`;
    }
    else if (v && !hits.length) h = `<div class="note">${esc(t("search.none", { q: q.value.trim() }))}</div>` + LOCS.map(id => `<button type="button" data-loc="${id}"><span>${esc(locName(id))}<small>${esc(locKind(id))}</small></span></button>`).join("");
    else if (v) h += `<div class="note">${esc(t("search.more"))}</div>`;
    sg.innerHTML = h; sg.hidden = false; q.setAttribute("aria-expanded", "true");
    sg.setAttribute("aria-label", t("search.results"));
    sg.querySelectorAll(".sg-h,.note").forEach(el => el.setAttribute("role", "presentation"));
    [...sg.querySelectorAll("button")].forEach((item, i) => {
      item.id = sg.id + "-" + i;
      item.tabIndex = -1;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", i === hl);
      item.classList.toggle("hl", i === hl);
    });
    const selected = choices()[hl];
    if (selected) q.setAttribute("aria-activedescendant", selected.id);
    else q.removeAttribute("aria-activedescendant");
  };
  const hide = () => { sg.hidden = true; q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant"); hl = -1; };
  const go = id => { location.hash = id; q.value = ""; hide(); q.blur(); };
  let timer = null;
  const lookup = () => { const v = q.value.trim(); if (!API || v.length < 3) return; clearTimeout(timer);
    timer = setTimeout(async () => { try { const res = await (await fetch(`api/geocode?lang=${LANG}&q=${encodeURIComponent(v)}`)).json();
      if (q.value.trim() === v) { geo.q = v; geo.res = Array.isArray(res) ? res : []; if (!sg.hidden) show(); } } catch (e) { geo.q = v; geo.res = []; if (!sg.hidden) show(); } }, 380); };
  q.addEventListener("focus", show); q.addEventListener("input", () => { hl = -1; show(); lookup(); });
  q.addEventListener("keydown", e => { if (e.isComposing) return; const b = choices();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const delta = e.key === "ArrowDown" ? 1 : -1;
      hl = b.length ? Math.min(b.length - 1, Math.max(0, hl + delta)) : -1;
      show(); choices()[hl]?.scrollIntoView({ block: "nearest" }); e.preventDefault();
    } else if (e.key === "Enter" && !sg.hidden) { const x = b[hl >= 0 ? hl : 0]; if (x) pick(x); }
    else if (e.key === "Escape") { hide(); q.blur(); } });
  const pick = b => { if (b.dataset.loc) return go(b.dataset.loc); const x = geo.res[+b.dataset.geo]; if (!x) return;
    q.value = ""; hide(); q.blur();
    const id = keyOf(x.lat, x.lon); pendingLabel.set(id, x.label);
    if (location.hash.slice(1) === id) openDynamic(id); else location.hash = id; };
  sg.addEventListener("pointerdown", e => { const b = e.target.closest("[data-loc],[data-geo]"); if (b) { e.preventDefault(); pick(b); } });
  q.addEventListener("blur", hide);
}

// ---------- raporty na żądanie: liczone w przeglądarce (engine.worker.js), pośrednik API na Cloudflare ----------
let API = false;
const apiReady = (async () => {
  // API tylko w wersji z backendem (build z LANDSIGHT_API=1); tam ten sam Worker serwuje stronę, więc bez sprawdzania /api/health (~1 s)
  API = !!(window.LS_CONFIG && window.LS_CONFIG.api);
  document.documentElement.classList.toggle("has-api", API);
  payInit();
})();
let dynToken = 0, lastReq = null, engine = null;
// zapis gotowych raportów w przeglądarce (IndexedDB); przy braku dostępu działa tylko pamięć strony
const idb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open("landsight", 1); r.onupgradeneeded = () => r.result.createObjectStore("reports"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t_ = db.transaction("reports", mode), q = fn(t_.objectStore("reports")); t_.oncomplete = () => res(q && q.result); t_.onerror = () => rej(t_.error); }); };
  return { get: async k => { try { return await tx("readonly", st => st.get(k)); } catch (e) { return null; } },
           put: async (k, v) => { try { await tx("readwrite", st => st.put(v, k)); } catch (e) {} } };
})();
function showProgress(label, st) {
  const d = $("dyn"); d.hidden = false; d.classList.remove("err");
  if (label && !/^…?$/.test(label)) { $("d-name").textContent = shortLabel(label); $("d-kind").textContent = t("dyn.kind"); $("d-addr").textContent = ""; $("d-meta").textContent = ""; $("share").hidden = true; }
  $("dyn-t").textContent = t("dyn.computing", { n: shortLabel(label) || "…" });
  const stage = st.stage && t("dyn.st." + st.stage) !== "dyn.st." + st.stage ? t("dyn.st." + st.stage) : t("dyn.wake");
  $("dyn-s").textContent = stage + (st.mb ? " · " + t("dyn.mb", { mb: fmt(st.mb, 0) }) : "");
  $("dyn-bar").style.width = Math.round((st.pct || 0) * 100) + "%";
  $("dyn-actions").hidden = true;
  document.querySelector(".demo-grid").classList.add("pending");
  if (GEN.on) { GEN.eng = st; GEN.err = ""; genRender(); }
}
function hideProgress() { $("dyn").hidden = true; document.querySelector(".demo-grid").classList.remove("pending"); genStop(); }
function cancelDyn() { dynToken++; if (engine) { engine.terminate(); engine = null; } hideProgress(); }
function showError(code) {
  const d = $("dyn"); d.hidden = false; d.classList.add("err");
  $("dyn-s").textContent = t("err." + code) !== "err." + code ? t("err." + code) : t("err.generic");
  $("dyn-bar").style.width = "0"; $("dyn-actions").hidden = false;
  $("dyn-retry").hidden = !lastReq || ["outside_poland", "too_few_scenes", "no_api"].includes(code);
  if (GEN.on) { GEN.err = code; genRender(); }
}
const keyOf = (lat, lon) => `r-${Math.round(lat * 1e4)}-${Math.round(lon * 1e4)}`;
// krótka lista ostatnich raportów (same nazwy i oceny; pełne raporty są w IndexedDB)
const recent = {
  get() { try { const l = JSON.parse(ls.get("landsight.recent") || "[]"); return Array.isArray(l) ? l : []; } catch (e) { return []; } },
  add(r) { const l = recent.get().filter(x => x.id !== r.id); l.unshift({ id: r.id, name: r.name, total: r.scores.total }); ls.set("landsight.recent", JSON.stringify(l.slice(0, 8))); },
};
function useBundle(b) { const r = b.report; r.layers = b.layers; applyGov(r); R[r.id] = r; recent.add(r); return r; }
let DYN_AUTO = null, DYN_DETAIL = "";   // id raportu, który już raz sam wystartował ponownie po błędzie sieci
async function startDynamic(lat, lon, label) {
  await apiReady;
  lastReq = { lat, lon, label }; DYN_DETAIL = "";
  if (!API) return showError("no_api");
  const token = ++dynToken, id = keyOf(lat, lon);
  const cached = await idb.get(id);
  if (token !== dynToken) return;
  if (cached && cached.report) { const r = useBundle(cached); hideProgress(); if (location.hash.slice(1) !== r.id) location.hash = r.id; else selectLoc(r.id, true); return; }
  // panel postępu od razu (bez czekania na nazwę adresu), żeby ani przez chwilę nie było widać poprzedniego raportu
  const disp0 = label || `${lat.toFixed(4)}, ${lon.toFixed(4)}`; genStart(lat, lon, disp0); showProgress(disp0, { stage: "list", pct: 0.01 });
  if (!label) { try { const g = await (await fetch(`api/reverse?lang=${LANG}&lat=${lat}&lon=${lon}`)).json(); if (g && g.label) { label = g.label; lastReq.label = label; } } catch (e) {} }
  if (token !== dynToken) return;
  const disp = label || `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  if (GEN.r) GEN.r.name = GEN.r.addr = disp;
  showProgress(disp, { stage: "list", pct: 0.01 });
  if (engine) engine.terminate();
  engine = new Worker("assets/engine.worker.js");
  engine.onmessage = async e => {
    if (token !== dynToken) return;
    const m = e.data;
    if (m.type === "progress") showProgress(disp, m);
    else if (m.type === "error") { engine.terminate(); engine = null; console.warn("engine:", m.detail);
      // diagnostyka bez współrzędnych i adresu (rodzaj błędu, etap, przeglądarka), żeby błędy z telefonów dało się odtworzyć
      try { navigator.sendBeacon("api/diag", JSON.stringify({ code: m.code, detail: m.detail, stage: m.stage, pct: m.pct, mb: m.mb, via: m.via, fails: m.fails, retry: DYN_AUTO === id, mem: navigator.deviceMemory || 0 })); } catch (e) {}
      DYN_DETAIL = [m.detail, m.stage].filter(Boolean).join(" · ");
      // błąd sieci (silnik sam ponawia każde zapytanie 3 razy): jeden automatyczny nowy start, a gdy karta jest w tle
      // (np. ktoś przełączył się na komunikator i Android uśpił przeglądarkę), dopiero po powrocie do niej
      if (m.code === "network" && DYN_AUTO !== id) { DYN_AUTO = id;
        const go = () => { if (token === dynToken) startDynamic(lat, lon, label); };
        if (document.hidden) document.addEventListener("visibilitychange", function f() { if (!document.hidden) { document.removeEventListener("visibilitychange", f); go(); } });
        else setTimeout(go, 1500);
        return; }
      showError(m.code); }
    else if (m.type === "done") {
      engine.terminate(); engine = null;
      const b = genAdopt(m.bundle);
      await idb.put(b.report.id, b);
      const r = useBundle(b); hideProgress();
      if (location.hash.slice(1) !== r.id) location.hash = r.id; else selectLoc(r.id, true);
    }
  };
  engine.onerror = () => { if (token === dynToken) showError("generic"); };
  engine.postMessage({ lat, lon, label, api: new URL("api/", location.href).href });
}
async function openDynamic(h) {
  if (R[h]) return selectLoc(h);
  const [la, lo] = h.slice(2).split("-").map(v => +v / 1e4);
  startDynamic(la, lo, pendingLabel.get(h) || "");
}
// ---------- stopniowe generowanie raportu: źródła niezależne od silnika satelitarnego pytane od razu ----------
// Szkic ma tę samą siatkę co silnik (makeAoi w engine.worker.js), więc wyniki (działka, ISOK, MPZP, POG, ROAD, AIR, OSM)
// przechodzą do gotowego raportu bez ponownego pobierania (genAdopt: ten sam obiekt, uzupełniony o dane silnika).
// Do końca liczenia #v-demo ma klasę .gen: poprzedni raport jest ukryty, żeby jego dane nie stały pod nową nazwą.
const GEN = { on: false, r: null, eng: null, err: "", tm: 0, html: "" };
function genStub(lat, lon, label) {
  const r = { id: keyOf(lat, lon), name: label, addr: label, lat, lon, epsg: 32600 + Math.floor((lon + 180) / 6) + 1, px: 400, layers: {}, stub: true };
  const [x, y] = proj4("EPSG:4326", utmCrs(r), [lon, lat]), X = Math.round(x / 10) * 10, Y = Math.round(y / 10) * 10;
  r.bounds = [X - 2000, Y - 2000, X + 2000, Y + 2000];
  r.pin = [+((x - r.bounds[0]) / 10 / 400).toFixed(4), +((r.bounds[3] - y) / 10 / 400).toFixed(4)];
  return r;
}
function genStart(lat, lon, label) {
  genStop(); Object.assign(GEN, { on: true, eng: { stage: "list", pct: 0.01 }, err: "", html: "" });
  Object.keys(SEEN).forEach(k => { if (k.startsWith("gen|")) delete SEEN[k]; });
  $("v-demo").classList.add("gen"); $("gen").hidden = false;
  genSeal();
  const r = GEN.r = window.proj4 ? genStub(lat, lon, label) : null;
  if (r) {
    fetchParcel(r).then(p => { r.parcel = p; if (GEN.r === r) loadRoad(r); });   // dojazd liczony od granicy działki
    fetchIsok(r).catch(() => { r.isokErr = true; });
    loadMpzp(r); loadPog(r); loadEgib(r); loadAir(r); loadOsm(r);
  }
  GEN.tm = setInterval(genRender, 600); genRender();
}
function genStop() { clearInterval(GEN.tm); GEN.on = false; GEN.r = null; $("v-demo").classList.remove("gen"); $("gen").hidden = true; }
function genAdopt(b) {
  const g = GEN.r, f = b.report;
  if (!g || g.id !== f.id) return b;
  const same = g.epsg === f.epsg && g.bounds.every((v, k) => Math.abs(v - f.bounds[k]) < 0.01) && Math.abs(g.pin[0] - f.pin[0]) < 2e-4 && Math.abs(g.pin[1] - f.pin[1]) < 2e-4;
  if (!same) { [MPZP, POG, EGIB, ROAD, OSM, BRIEF].forEach(S => { delete S[f.id]; }); return b; }
  const L = { ...b.layers, ...g.layers }; delete g.layers; delete g.stub; delete g.isokErr;
  return { report: Object.assign(g, f), layers: L };
}
function genItems(g) {
  const I = [], i = g.isok, P = g.parcel;
  I.push(P === undefined ? { k: "parcel", st: "wait", txt: t("gen.parcelWait") } : P ? { k: "parcel", st: "info", txt: t("gen.parcel", { n: P.number || P.id, a: fmt0(P.area_m2), c: P.commune || P.region }) } : { k: "parcel", st: "na", txt: t("gen.noParcel") });
  I.push(i ? { k: "isok", st: i.hist_pt ? "bad" : i.haz_pt || i.hist_near > 5 || i.haz_near > 20 ? "warn" : "good", txt: isokWhy(g) } : g.isokErr ? { k: "isok", st: "na", txt: t("gen.isokErr") } : { k: "isok", st: "wait", txt: t("gen.isokWait") });
  if (API) I.push(mpzpVerdict(g));
  I.push(pogVerdict(g), egibVerdict(g), roadVerdict(g), airVerdict(g));
  if (API) I.push(...osmVerdicts(g));
  return I;
}
function genRender() {
  if (!GEN.on) return;
  const g = GEN.r, I = g ? genItems(g) : [], e = GEN.eng || {}, ic = { good: "✓", warn: "!", bad: "✕", wait: "…", na: "–", info: "✓" };
  const stage = GEN.err ? (t("err." + GEN.err) !== "err." + GEN.err ? t("err." + GEN.err) : t("err.generic"))
    : (e.stage && t("dyn.st." + e.stage) !== "dyn.st." + e.stage ? t("dyn.st." + e.stage) : t("dyn.wake")) + (e.mb ? " · " + t("dyn.mb", { mb: fmt(e.mb, 0) }) : "");
  const sat = `<div class="gen-sat${GEN.err ? " err" : ""}"><span class="vd-ic${GEN.err ? "" : " spin"}" aria-hidden="true">${GEN.err ? "✕" : ""}</span><div><b>${esc(t("vd.k.sat"))}</b><small>${esc(stage)}</small>${GEN.err && DYN_DETAIL ? `<small class="gen-det">${esc(t("err.detail", { d: DYN_DETAIL }))}</small>` : ""}` +
    (GEN.err ? `<span class="vd-go"><button type="button" class="retry" data-gen="retry"${!lastReq || ["outside_poland", "too_few_scenes", "no_api"].includes(GEN.err) ? " hidden" : ""}>${esc(t("err.retry"))}</button><button type="button" class="retry" data-gen="close">${esc(t("dyn.close"))}</button></span>`
      : `<div class="dyn-track"><i style="width:${Math.round((e.pct || 0) * 100)}%"></i></div><small>${esc(t("gen.satWhat"))}</small>`) + `</div></div>`;
  const B = g && g.parcel !== undefined ? briefPhoto(g) || {} : {};
  const photo = B.url ? `<img src="${B.url}" alt="${esc(t("br.photo"))}"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${B.poly ? `<polygon points="${B.poly}" class="br-parcel"/>` : ""}</svg>` +
    (B.poly ? "" : `<i class="br-pin" style="left:${B.pin[0]}%;top:${B.pin[1]}%"></i>`) + `<span class="br-cap">${esc(t(B.poly ? "br.parcel" : "br.place"))}</span>` : B.failed ? `<span class="br-unavailable">${esc(t("br.unavailable"))}</span>` : `<div class="skel br-skel"><i></i></div>`;
  const h = `<div class="gen-top"><div class="br-photo">${photo}</div><div class="gen-main"><p class="gen-lead">${esc(t("gen.lead"))}</p>${sat}</div></div>` +
    (I.length ? `<ul class="vd-list gen-list">${I.map(i => `<li class="${i.st}${popOf("gen", i.k, i.st)}"><span class="vd-ic${i.st === "wait" ? " spin" : ""}" aria-hidden="true">${i.st === "wait" ? "" : ic[i.st]}</span><div><b>${esc(t("vd.k." + i.k))}</b>${i.st !== "wait" && i.st !== "info" ? ` <span class="vd-st">${esc(t("vd.s." + i.st))}</span>` : ""}<small>${esc(i.txt)}</small></div></li>`).join("")}</ul>` : "");
  if (h !== GEN.html) { GEN.html = h; $("gen-b").innerHTML = h; }
  const n = I.length + 1, d = I.filter(i => i.st !== "wait").length;
  $("gen-n").textContent = t("gen.count", { d: fmt0(d), n: fmt0(n) });
}
// ---------- udostępnione linki (#s-<id>): raport z KV (Worker /api/share), sprawdzany w przeglądarce przed pokazaniem ----------
// Identyfikator to skrót SHA-256 treści, więc link pokazuje dokładnie raport nadawcy; nikt nie podmieni raportu pod adresem dla innych.
// Treść pochodzi od innego użytkownika: cleanShared usuwa znaki, którymi dałoby się wstrzyknąć HTML/CSS, i przepuszcza tylko obrazy data:.
const SHARE_RE = /^s-[A-Za-z0-9_-]{22}$/;
const gzipStr = async str => new Uint8Array(await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
const gunzipStr = async buf => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
function cleanShared(b) {
  const bad = /[<>"'`;{}\\]/g, num = x => typeof x === "number";
  const walk = (v, d) => {
    if (d > 10) return null;
    if (typeof v === "string") return v.replace(bad, "").slice(0, 2000);
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "boolean" || v === null) return v;
    if (Array.isArray(v)) return v.slice(0, 5000).map(x => walk(x, d + 1));
    if (typeof v === "object") { const o = {}; for (const k of Object.keys(v).slice(0, 500)) if (/^[\w.-]{1,64}$/.test(k) && !["__proto__", "constructor", "prototype"].includes(k)) o[k] = walk(v[k], d + 1); return o; }
    return null;
  };
  if (!b || typeof b !== "object" || !b.report || typeof b.layers !== "object" || !b.layers) throw new Error("share_bad");
  const r = walk(b.report, 0), L = {};
  if (!/^r-\d{5,6}-\d{5,6}$/.test(r.id) || !num(r.lat) || !num(r.lon) || !r.scores || !num(r.scores.total) || !Array.isArray(r.years) || !r.years.length || !Array.isArray(r.bounds) || r.bounds.length !== 4 || !r.bounds.every(num) || !num(r.px) || !r.metrics || !Array.isArray(r.pin)) throw new Error("share_bad");
  for (const [k, v] of Object.entries(b.layers)) if (/^[a-z0-9_]{1,40}\.(png|jpg)$/.test(k) && typeof v === "string" && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v)) L[k] = v;
  return { report: r, layers: L };
}
async function openShared(h) {
  const id = h.slice(2);
  showProgress("", { stage: "share" }); $("d-name").textContent = t("share.loading"); $("d-kind").textContent = t("dyn.kind"); $("d-addr").textContent = ""; $("d-meta").textContent = ""; $("share").hidden = true;
  try {
    const res = await fetch(`api/share/${id}`); if (!res.ok) throw new Error(res.status === 404 ? "share_gone" : "share_net");
    const b = cleanShared(JSON.parse(await gunzipStr(await res.arrayBuffer())));
    const r = b.report; r.layers = b.layers; r.dynamic = true; r.shared = id; r.fromLink = true;
    applyGov(r); R[r.id] = r;
    if (!(await idb.get(r.id))) { const { layers, ...rep } = r; await idb.put(r.id, { report: rep, layers }); }
    hideProgress(); selectLoc(r.id, true);
  } catch (e) { console.warn(e); lastReq = null; showError(/^share_/.test(e && e.message) ? e.message : "share_bad"); }
}
async function shareLink(r) {                     // link #s-… do raportu (wysyłany raz; przy błędzie zostaje link #r-…, który liczy raport od nowa)
  if (r.shared) return location.origin + location.pathname + "#s-" + r.shared;
  try {
    const b = await idb.get(r.id); if (!b || !b.report) throw 0;
    const res = await fetch("api/share", { method: "POST", headers: { "content-type": "application/gzip" }, body: await gzipStr(JSON.stringify(b)) });
    if (!res.ok) throw 0; const { id } = await res.json(); if (!/^[A-Za-z0-9_-]{22}$/.test(id || "")) throw 0;
    r.shared = id; b.report.shared = id; await idb.put(r.id, b);
    return location.origin + location.pathname + "#s-" + id;
  } catch (e) { return location.origin + location.pathname + "#" + r.id; }
}
// ---------- porównanie adresów (#porownaj): do 3 raportów (demo albo zapisane w IndexedDB) na tej samej liście kontrolnej ----------
const CMP_MAX = 3;
const cmpList = {
  get() { try { const l = JSON.parse(ls.get("landsight.cmp") || "[]"); return Array.isArray(l) ? l.filter(x => typeof x === "string").slice(0, CMP_MAX) : []; } catch (e) { return []; } },
  set(l) { ls.set("landsight.cmp", JSON.stringify(l.slice(-CMP_MAX))); },
  has(id) { return cmpList.get().includes(id); },
  toggle(id) { const l = cmpList.get(); cmpList.set(l.includes(id) ? l.filter(x => x !== id) : [...l, id]); },
};
function cmpButton(r) {                           // przycisk w nagłówku raportu i link do porównania
  const b = $("cmpadd"), g = $("cmpgo"); if (!b || !g) return;
  const on = cmpList.has(r.id), n = cmpList.get().length;
  b.hidden = false; b.setAttribute("aria-pressed", on); b.textContent = t(on ? "cmp.added" : "cmp.add");
  g.hidden = n < 2; g.textContent = t("cmp.go", { n });
}
async function cmpReport(id) {                    // raport demo z pamięci, zapisany na żądanie z IndexedDB
  if (R[id]) return R[id];
  if (!/^r-\d+-\d+$/.test(id)) return null;
  const b = await idb.get(id); if (!b || !b.report) return null;
  const r = b.report; r.layers = b.layers; applyGov(r); R[r.id] = r; return r;
}
let cmpTimer = null;
async function renderCmp() {
  const el = $("cmp-b"); if (!el) return;
  clearTimeout(cmpTimer);
  const ids = cmpList.get(), reps = (await Promise.all(ids.map(cmpReport)));
  if (!window.proj4) await loadScript("assets/vendor/proj4-2.15.0.js").catch(() => {});
  // dane asynchroniczne dla każdego adresu (te same co w raporcie, bez map GESUT powiatów i LST); wyniki zostają w pamięci strony
  reps.forEach(r => { if (!r) return; loadSlide(r); loadAir(r); loadPog(r); loadEgib(r); loadRoad(r); if (API) { loadMpzp(r); loadPermits(r); loadOsm(r); loadSun(r); loadView(r); loadSlope(r); } });
  const ok = reps.filter(Boolean);
  // propozycje do dodania: demo i ostatnie raporty spoza porównania
  const sug = [...LOCS, ...recent.get().filter(x => /^r-\d+-\d+$/.test(x.id)).map(x => x.id)].filter((x, i, a) => a.indexOf(x) === i && !ids.includes(x)).slice(0, 8);
  const nm = id => { const x = recent.get().find(y => y.id === id); return R[id] ? locName(id) : x ? shortLabel(x.name) : id; };
  let h = "";
  if (ids.length < CMP_MAX && sug.length) h += `<div class="cmp-add"><span class="muted">${esc(t("cmp.addHere"))}</span>${sug.map(id => `<button type="button" class="chip" data-cmp-add="${esc(id)}">+ ${esc(nm(id))}</button>`).join("")}</div>`;
  if (!ok.length) { el.innerHTML = h + `<p class="mp-info">${esc(t("cmp.empty"))}</p>`; cmpBind(el); return; }
  const ic = { good: "✓", warn: "!", bad: "✕", wait: "…", na: "–" }, rows = [], items = ok.map(r => verdictItems(r).filter(i => i.k !== "media"));
  items.forEach(I => I.forEach(i => { if (!rows.includes(i.k)) rows.push(i.k); }));
  const F = ok.map((r, j) => fitOf(verdictItems(r)));   // dopasowanie z pełnej listy (z mediami), tak jak w raporcie
  const head = ok.map((r, j) => { const K = kpiOf(items[j]);
    return `<th scope="col"><a href="#${esc(r.id)}" class="cmp-name">${esc(locName(r.id))}</a><span class="muted">${esc(r.dynamic ? t("dyn.kind") : t(`loc.${r.id}.kind`))}</span>` +
      `<span class="cmp-sum"><span class="bad">${esc(t("cmp.nBad", { n: K.nb }))}</span> · <span class="warn">${esc(t("cmp.nWarn", { n: K.nw }))}</span> · ${esc(t("cmp.done", { d: K.d, n: K.n }))}</span>` +
      (F[j] && F[j].v !== null ? `<span class="cmp-fit">${esc(t("fit.title"))}: <b>${esc(t("fit.okOf", { a: fmt0(F[j].good), b: fmt0(F[j].used) }))}</b>${F[j].block.length ? ` <span class="bad">· ${esc(t("fit.blockShort", { n: F[j].block.length }))}</span>` : ""}</span>` : "") +
      `<button type="button" class="cmp-x" data-cmp-del="${esc(r.id)}" aria-label="${esc(t("cmp.remove", { n: locName(r.id) }))}">×</button></th>`; }).join("");
  // „Tylko różnice” (domyślnie): bez wierszy, w których wszystkie adresy mają ten sam stan (oprócz wczytywanych)
  const diff = ok.length > 1 && localStorage.getItem("landsight.cmpdiff") !== "all";
  const same = k => { const S = items.map(I => (I.find(x => x.k === k) || {}).st); return S.every(x => x && x !== "wait" && x === S[0]); };
  const shownRows = diff ? rows.filter(k => !same(k)) : rows, hid = rows.length - shownRows.length;
  if (ok.length > 1) h += `<div class="cmp-mode seg" role="group" aria-label="${esc(t("cmp.modeAria"))}"><button type="button" data-cmp-mode="diff" aria-pressed="${diff}">${esc(t("cmp.onlyDiff"))}</button><button type="button" data-cmp-mode="all" aria-pressed="${!diff}">${esc(t("cmp.allRows"))}</button></div>`;
  const body = (shownRows.length ? shownRows : []).map(k => `<tr><th scope="row">${esc(t("vd.k." + k))}</th>${items.map(I => { const i = I.find(x => x.k === k);
    return i ? `<td class="${i.st}"><span class="vd-ic" aria-hidden="true">${ic[i.st]}</span><span class="sr">${esc(t("vd.s." + i.st))}: </span>${esc(i.txt)}</td>` : `<td class="na"><span class="muted">—</span></td>`; }).join("")}</tr>`).join("");
  const miss = ids.filter((id, j) => !reps[j]);
  h += `<div class="cmp-wrap"><table class="cmp-tab" style="--n:${ok.length}"><colgroup><col class="cmp-c0">${ok.map(() => "<col>").join("")}</colgroup><thead><tr><td></td>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  if (diff && hid) h += `<p class="tp-note cmp-hid">${esc(tn("cmp.hidden", hid))} <button type="button" class="link" data-cmp-mode="all">${esc(t("cmp.showAll"))}</button></p>`;
  if (diff && !shownRows.length) h += `<p class="mp-info">${esc(t("cmp.noDiff"))}</p>`;
  if (miss.length) h += `<p class="tp-note">${esc(t("cmp.missing", { n: miss.length }))} <button type="button" class="link" data-cmp-clean>${esc(t("cmp.clean"))}</button></p>`;
  h += `<p class="vd-foot">${esc(t("cmp.foot"))}</p>`;
  el.innerHTML = h; cmpBind(el);
  // dopóki coś się wczytuje, odświeżamy co 1,5 s (najwyżej 2 minuty)
  const wait = items.some(I => I.some(i => i.st === "wait")), t0 = renderCmp.t0 || (renderCmp.t0 = Date.now());
  if (wait && Date.now() - t0 < 120000 && $("v-porownaj").classList.contains("on")) cmpTimer = setTimeout(renderCmp, 1500); else renderCmp.t0 = 0;
}
function cmpBind(el) {
  el.querySelectorAll("[data-cmp-add]").forEach(b => b.onclick = () => { cmpList.toggle(b.dataset.cmpAdd); renderCmp.t0 = 0; renderCmp(); });
  el.querySelectorAll("[data-cmp-del]").forEach(b => b.onclick = () => { cmpList.toggle(b.dataset.cmpDel); renderCmp(); });
  el.querySelectorAll("[data-cmp-mode]").forEach(b => b.onclick = () => { localStorage.setItem("landsight.cmpdiff", b.dataset.cmpMode); renderCmp(); });
  const c = el.querySelector("[data-cmp-clean]"); if (c) c.onclick = () => { Promise.all(cmpList.get().map(cmpReport)).then(rs => { cmpList.set(cmpList.get().filter((x, j) => rs[j])); renderCmp(); }); };
}
// ---------- eksport raportu do PDF (jsPDF + font Inter z polskimi znakami, ładowane dopiero po kliknięciu) ----------
const loadScript = src => new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
async function fontB64(url) {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer()); let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}
function mapImage(r, layer, yi, px, labels = false, zoom = 1) {   // obraz warstwy z pinezką i okręgiem 500 m (+ nazwy ulic z naszej domeny); zoom > 1: wycinek wokół pinezki
  const c = document.createElement("canvas"); c.width = c.height = px; const x = c.getContext("2d");
  x.imageSmoothingQuality = "high";
  const s = px / r.px * zoom, ox = zoom > 1 ? px / 2 - r.pin[0] * r.px * s : 0, oy = zoom > 1 ? px / 2 - r.pin[1] * r.px * s : 0, cx = ox + r.pin[0] * r.px * s, cy = oy + r.pin[1] * r.px * s;
  x.fillStyle = "#000"; x.fillRect(0, 0, px, px);
  paintLayer(x, 1, r, layer, yi, ox, oy, s);
  drawParcel(r, ox, oy, s, x);
  if (labels && LBL.key === r.id) drawLabels(ox, oy, s, x, 1);
  if (zoom === 1) { x.lineWidth = px / 160; x.strokeStyle = "rgba(0,0,0,.45)"; x.beginPath(); x.arc(cx, cy, 50 * s, 0, 7); x.stroke();
    x.setLineDash([px / 70, px / 90]); x.lineWidth = px / 260; x.strokeStyle = "#fff"; x.beginPath(); x.arc(cx, cy, 50 * s, 0, 7); x.stroke(); x.setLineDash([]); }
  x.beginPath(); x.arc(cx, cy, px / 70, 0, 7); x.fillStyle = "#fff"; x.fill(); x.lineWidth = px / 200; x.strokeStyle = "#0D1210"; x.stroke();
  try { return c.toDataURL("image/jpeg", 0.9); } catch (e) { return labels ? mapImage(r, layer, yi, px, false) : ""; }
}
// PDF: zdjęcie lotnicze samej działki (GUGiK, EPSG:3857) z obrysem ULDK i podziałką; minH = najmniejsza połowa okna w metrach, pad = zapas wokół działki
function plotBox(r, minH, pad) {
  const G = plotRingM(r), crs = utmCrs(r), m = proj4(crs, "EPSG:3857"), k = 1 / Math.cos(r.lat * D2R);
  const ring = G.ring ? G.ring.map(p => m.forward(p)) : null, pin = m.forward(G.pin), pts = ring || [pin];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const h = Math.max(minH * k, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + pad * k);
  return { bb: [cx - h, cy - h, cx + h, cy + h], ring, pin, side: Math.round(2 * h / k) };
}
async function plotShot(r, B, px, y, scale) {
  const b = await aerFetch(aerialUrl(B.bb, px, y), null, API ? 2 : 3), im = await createImageBitmap(b);
  const c = document.createElement("canvas"); c.width = c.height = px; const x = c.getContext("2d"); x.drawImage(im, 0, 0, px, px);
  const [X0, , X1, Y1] = B.bb, P = ([X, Y]) => [(X - X0) / (X1 - X0) * px, (Y1 - Y) / (X1 - X0) * px];
  if (B.ring) { x.beginPath(); B.ring.map(P).forEach(([u, v], i) => (i ? x.lineTo : x.moveTo).call(x, u, v)); x.closePath(); x.lineJoin = "round";
    x.lineWidth = px / 150; x.strokeStyle = "rgba(13,18,16,.6)"; x.stroke(); x.lineWidth = px / 330; x.strokeStyle = "#FFD60A"; x.stroke(); }
  else { const [u, v] = P(B.pin); x.beginPath(); x.arc(u, v, px / 90, 0, 7); x.fillStyle = "#fff"; x.fill(); x.lineWidth = px / 260; x.strokeStyle = "#0D1210"; x.stroke(); }
  if (scale) {   // podziałka w lewym dolnym rogu: ok. 1/4 okna
    const L = [10, 20, 25, 50, 100, 200, 250, 500].filter(v => v <= B.side / 4).pop() || 10, w = L / B.side * px, f = px / 48, x0 = px / 28, y0 = px - px / 28;
    x.fillStyle = "rgba(255,255,255,.88)"; x.fillRect(x0 - f * 0.5, y0 - f * 2, w + f * 4.2, f * 2.6);
    x.fillStyle = "#0D1210"; x.fillRect(x0, y0 - f * 0.55, w, f * 0.3); x.fillRect(x0, y0 - f * 0.95, f * 0.14, f * 0.7); x.fillRect(x0 + w - f * 0.14, y0 - f * 0.95, f * 0.14, f * 0.7);
    x.font = `600 ${f}px Inter, sans-serif`; x.textBaseline = "middle"; x.fillText(`${L} m`, x0 + w + f * 0.5, y0 - f * 0.45); }
  return c.toDataURL("image/jpeg", 0.88);
}
// wybór sekcji PDF: okładka z listą kontrolną i źródła są zawsze; pozostałe sekcje można wyłączyć (localStorage, lista wyłączonych)
const PDF_SEC = ["map", "summary", "layers", "official", "sunnoise", "t3d", "charts"];
const pdfOff = () => { try { const a = JSON.parse(localStorage.getItem("landsight.pdfsec") || "[]"); return Array.isArray(a) ? a.filter(k => PDF_SEC.includes(k)) : []; } catch (e) { return []; } };
const pdfOn = k => !pdfOff().includes(k);
function renderPdfSec() {
  const box = $("pdf-sec"), off = pdfOff();
  box.innerHTML = `<p class="pdf-sec-h" id="pdf-sec-h">${t("pdf.sec.title")}</p>` +
    PDF_SEC.map(k => `<label class="pdf-sec-i"><input type="checkbox" data-psec="${k}"${off.includes(k) ? "" : " checked"}${k === "t3d" && !window.WebGL2RenderingContext ? " disabled" : ""}><span>${t("pdf.sec." + k)}</span></label>`).join("") +
    `<p class="pdf-sec-n">${t("pdf.sec.always")}</p>`;
}
function pdfSecOpen(on) {
  const box = $("pdf-sec"), b = $("pdf-opt"); if (on === box.hidden) { if (on) renderPdfSec(); box.hidden = !on; b.setAttribute("aria-expanded", String(on)); }
  if (on) { const f = box.querySelector("input:not(:disabled)"); if (f) f.focus(); }
}
async function exportPdf() {
  const btn = $("pdf"), r = R[state.loc]; if (!r || comp.id !== r.id || payLocked(r)) return;
  btn.disabled = true; btn.textContent = t("pdf.busy");
  pdfSecOpen(false);
  const on = Object.fromEntries(PDF_SEC.map(k => [k, pdfOn(k)]));
  const t3p = on.t3d ? t3Snapshot(r).catch(e => { console.warn("3D:", e); return null; }) : Promise.resolve(null);   // równolegle z resztą oczekiwania
  // strona 2: sama działka na zdjęciu lotniczym (okno ≥ 200 m), a nie cały obszar 4 × 4 km
  const PB = window.proj4 ? plotBox(r, 100, 40) : null, mainP = on.map && PB ? plotShot(r, PB, 1024, null, true).catch(() => null) : Promise.resolve(null);
  // archiwum zdjęć lotniczych: ta sama działka w kilku rocznikach (zamiast rozmytych miniatur Sentinel-2)
  for (let i = 0; on.layers && i < 40 && AERT[r.id] && AERT[r.id].busy; i++) await new Promise(f => setTimeout(f, 250));
  const AL = on.layers && PB && AERT[r.id] && !AERT[r.id].busy ? AERT[r.id].list : [], hy = AL.length > 1 ? [...new Set([0, Math.round((AL.length - 1) / 3), Math.round(2 * (AL.length - 1) / 3), AL.length - 1])].map(i => AL[i].y) : [];
  const HB = hy.length ? plotBox(r, 60, 20) : null, histP = Promise.all(hy.map(yy => plotShot(r, HB, 512, yy, false).then(u => ({ y: yy, u }), () => null)));
  let mainImg = await mainP;
  if (on.map && !mainImg && !aerBest(r)) { loadAerial(r, 1024);   // zapasowo: wycinek ze zdjęcia całego obszaru
    for (let i = 0; i < 60 && !aerBest(r) && !(AER.id === r.id && AER.failed); i++) await new Promise(f => setTimeout(f, 250)); }
  if (API && on.sunnoise) { loadSun(r); loadOsm(r); }
  loadLst(r); if (API && on.official) { loadMpzpMap(r); if (r.isok) loadIsokHi(r); }
  for (let i = 0; i < 80 && [MPT[r.id], ISOKHI[r.id], MEDIA[r.id], LST[r.id]].some(q => q && q.busy); i++) await new Promise(f => setTimeout(f, 250));
  // lista kontrolna: do ~20 s na źródła, które jeszcze odpowiadają (NMPT GUGiK potrafi liczyć ponad minutę); co nie zdąży, w PDF jako „nie sprawdzono”
  for (let i = 0; i < 80 && verdictItems(r).some(x => x.st === "wait"); i++) await new Promise(f => setTimeout(f, 250));
  try {
    await loadScript("assets/vendor/jspdf-3.0.1.js");
    const [reg, bold] = await Promise.all([fontB64("assets/vendor/fonts/Inter-Regular.ttf"), fontB64("assets/vendor/fonts/Inter-Bold.ttf")]);
    const doc = new window.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true });
    doc.addFileToVFS("Inter-Regular.ttf", reg); doc.addFont("Inter-Regular.ttf", "Inter", "normal");
    doc.addFileToVFS("Inter-Bold.ttf", bold); doc.addFont("Inter-Bold.ttf", "Inter", "bold");
    const C = { ink: [13, 18, 16], ink2: [61, 70, 63], ink3: [83, 92, 84], line: [211, 205, 191], sunk: [237, 233, 223], accent: [62, 92, 18],
      good: [63, 106, 34], warn: [143, 82, 0], bad: [176, 46, 28], goodBg: [226, 235, 207], warnBg: [244, 230, 204], badBg: [245, 222, 214] };
    const M = 14, W = 210 - 2 * M; let y = 0;
    const font = (size, w = "normal", col = C.ink) => { doc.setFont("Inter", w); doc.setFontSize(size); doc.setTextColor(...col); };
    const lh = size => size * 0.3528 * 1.4;
    const need = h => { if (y + h > 297 - 16) { doc.addPage(); y = 18; } };
    const para = (txt, x, w, size = 9, col = C.ink2, wgt = "normal") => { font(size, wgt, col); const lines = doc.splitTextToSize(String(txt), w); need(lines.length * lh(size)); font(size, wgt, col); doc.text(lines, x, y + lh(size) * 0.75); y += lines.length * lh(size); return lines.length; };
    const heading = (txt, after = 12) => { need(12 + after); y += 4; font(12, "bold"); doc.text(txt, M, y + 4); y += 8; };

    // nagłówek
    doc.setFillColor(...C.ink); doc.rect(0, 0, 210, 14, "F");
    font(10, "bold", [237, 233, 223]); doc.text("LANDSIGHT", M, 9);
    font(8, "normal", [168, 176, 166]); doc.text(t("pdf.subtitle"), 210 - M, 9, { align: "right" });
    // znak działki (warstwice terenu wokół adresu) w prawym górnym rogu okładki; tekst nagłówka obok niego jest węższy
    const mk = plotMark(r), mkR = 13, mkX = 210 - M - mkR, mkY = 20 + mkR, TW = mk ? W - 2 * mkR - 6 : W;
    if (mk) {
      doc.setDrawColor(...C.line); doc.setLineWidth(0.25); doc.circle(mkX, mkY, mkR + 0.6, "S");
      const P = ([x, y]) => [mkX + (x - 50) / 50 * mkR, mkY + (y - 50) / 50 * mkR];
      mk.lines.forEach(l => { doc.setDrawColor(...(l.ix ? C.accent : C.ink3)); doc.setLineWidth(l.ix ? 0.35 : 0.15);
        for (let i = 1; i < l.p.length; i++) { const a = P(l.p[i - 1]), b = P(l.p[i]); doc.line(a[0], a[1], b[0], b[1]); } });
      doc.setFillColor(...C.accent); doc.circle(mkX, mkY, 0.9, "F");
      font(6.5, "normal", C.ink3); doc.text(t("mark.cap", { s: fmt(mk.step, mk.step < 1 ? 2 : mk.step < 10 ? 1 : 0) }), mkX, mkY + mkR + 4, { align: "center" });
    }
    y = 22; font(8, "bold", C.ink3); doc.text(locKind(r.id).toUpperCase(), M, y);
    y += 2; para(locName(r.id), M, TW, 20, C.ink, "bold");
    para(r.addr || `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}`, M, TW, 10, C.ink2);
    if (r.parcel) para(parcelLine(r.parcel), M, TW, 8.5, C.ink2);
    if (mk) y = Math.max(y, mkY + mkR + 7);
    const mp = MPZP[r.id], mz = mp && mp.zones && mp.zones[0], mc = mz && mpClass(mz.symbol);
    if (mz || (mp && mp.plan)) para(t("pdf.mpzp", { v: mz ? [mz.symbol, mz.desc || (mc ? t("mp.c." + mc.code) : "")].filter(Boolean).join(" – ") : mp.plan.name }), M, W, 8.5, C.ink2);
    const pmx = PERMITS[r.id]; if (pmx && pmx.items && !pmx.busy && !pmx.error && !pmx.none) {
      const cnt = {}; pmx.items.forEach(it => { const g = pmGroup(it); cnt[g] = (cnt[g] || 0) + 1; });
      para(t("pdf.permits", { v: pmx.items.length ? `${pmx.items.length} (${PM_GROUPS.filter(g => cnt[g[0]]).map(g => `${t("pm.g." + g[0])}: ${cnt[g[0]]}`).join(", ")})` : "0" }), M, W, 8.5, C.ink2); }
    const lsx = LST[r.id], clx = CLIM[r.id];
    const vdx = byStage(verdictItems(r)).map(i => i.st === "wait" ? { ...i, st: "na", txt: t("pdf.notChecked") } : i);
    if (vdx.length) {   // werdykt w 30 sekund: opis miejsca i to, co trzeba sprawdzić samodzielnie
      y += 1; para(t("v30.title"), M, W, 9, C.ink, "bold"); y += 0.4; para(v30Lead(vdx, false), M, W, 8.5, C.ink2); y += 0.8;
      para(t("v30.check"), M, W, 8.5, C.ink, "bold"); y += 0.3;
      v30Chk(vdx).forEach((c, i) => { font(8, "normal"); const L = doc.splitTextToSize(c, W - 5); need(L.length * lh(8)); font(8, "bold", C.ink3); doc.text(`${i + 1}.`, M, y + lh(8) * 0.75); font(8, "normal", C.ink2); doc.text(L, M + 5, y + lh(8) * 0.75); y += L.length * lh(8) + 0.4; });
      y += 1.5; }
    if (vdx.length) { y += 1; para(t("pdf.verdict"), M, W, 9, C.ink, "bold"); y += 0.6;
      let stg = -1;
      vdx.forEach(i => {   // nagłówek etapu, potem kropka w kolorze statusu
        if (stageOf(i.k) !== stg) { stg = stageOf(i.k); need(10); y += 0.8; font(7.5, "bold", C.ink3); doc.text(`${stg + 1}. ${t("st." + STAGES[stg][0])}`.toUpperCase(), M, y + 3); y += 4.6; }   // pogrubiona nazwa i status, potem opis
        const col = i.st === "bad" ? C.bad : i.st === "warn" ? C.warn : i.st === "good" ? C.good : C.ink3, head = `${t("vd.k." + i.k)} · ${t("vd.s." + i.st)}: `;
        font(8, "bold", C.ink); const hw = doc.getTextWidth(head); font(8, "normal"); const lines = doc.splitTextToSize(i.txt, W - 4 - hw);
        need(lines.length * lh(8)); doc.setFillColor(...col); doc.circle(M + 1.1, y + lh(8) * 0.5, 1.05, "F");
        font(8, "bold", C.ink); doc.text(head, M + 4, y + lh(8) * 0.75); font(8, "normal", C.ink2); doc.text(lines, M + 4 + hw, y + lh(8) * 0.75); y += lines.length * lh(8) + 0.5; });
      y += 1; }
    const vwx = VIEW[r.id]; if (vwx && vwx.ok) para(vwx.main ? t("pdf.view", { p: vwx.main.top.name, e: fmt0(vwx.main.top.ele), d: fmt(vwx.main.top.d / 1000, 0), h: fmt(vwx.main.block[2].top, 0), eye: fmt(vwx.eye, 1) }) : t("pdf.viewNone"), M, W, 8.5, C.ink2);
    if (lsx && lsx.ok) para(t("pdf.lst", { v: degC(lsx.pt), a: degC(lsx.aoi), n: lsx.scenes.length }), M, W, 8.5, C.ink2);
    if (clx && clx.mean != null) para(t("pdf.clim", { v: degC(clx.mean), h: fmt(clx.hot), f: fmt(clx.frost), a: clx.y0, b: clx.y1 }), M, W, 8.5, C.ink2);
    para(`${r.lat.toFixed(5)}°N ${r.lon.toFixed(5)}°E · MGRS ${r.tile} · EPSG:${r.epsg} · ${t("pdf.scenes", { n: r.metrics.n_scenes, a: r.first, b: r.last })} · ${t("pdf.generated", { d: new Date().toLocaleDateString(loc()) })}`, M, W, 7.5, C.ink3);
    y += 3;

    // mapa + ocena (mapa z podpisem musi zmieścić się na stronie)
    if (on.map) {
    need(92 + 7); const top = y, S = 92;
    const aerialOk = !!aerBest(r);
    if (mainImg) { doc.addImage(mainImg, "JPEG", M, top, S, S);
      font(7, "normal", C.ink3); doc.text(doc.splitTextToSize(t(PB.ring ? "pdf.plotCap" : "pdf.plotCapPt", { m: fmt0(PB.side) }), S), M, top + S + 4); }
    else { doc.addImage(mapImage(r, aerialOk ? "aerial" : "rgb", r.years.length - 1, 1400, true, 4), "JPEG", M, top, S, S);
      font(7, "normal", C.ink3); doc.text(`${aerialOk ? t("pdf.aerialSrc") : dateFmt(r.years[r.years.length - 1].date) + " · Sentinel-2"} · ${t("pdf.win1k")}`, M, top + S + 4); }
    const X = M + S + 8, CW = W - S - 8, v = r.scores.total, K = kpiOf(vdx);
    // dwa kafle jak na stronie: ryzyka i sprawdzone pozycje listy kontrolnej; indeks 0–100 z satelity tylko jako opisana liczba
    const kw = (CW - 4) / 2, kh = 31; y = top;
    [[t("kpi.risk"), fmt0(K.nb), (K.nb ? tn("kpi.nBad", K.nb) : t("kpi.noBad")) + (K.nw ? " · " + tn("vd.nWarn", K.nw) : ""), C[K.nb ? "bad" : K.nw ? "warn" : "good"]],
     [t("kpi.done"), `${fmt0(K.d)}/${fmt0(K.n)}`, t("kpi.pct", { p: fmt0(K.pct) }) + (K.na ? " · " + t("kpi.na", { n: fmt0(K.na) }) : ""), C.ink]].forEach(([lab, big, sub, col], i) => {
      const kx = X + i * (kw + 4);
      doc.setFillColor(...C.sunk); doc.roundedRect(kx, y, kw, kh, 2, 2, "F");
      font(6.5, "bold", C.ink3); doc.text(lab.toUpperCase(), kx + 3, y + 5);
      font(18, "bold", col); doc.text(big, kx + 3, y + 13.5);
      font(7.3, "normal", C.ink2); doc.text(doc.splitTextToSize(sub, kw - 6).slice(0, 3), kx + 3, y + 18.5);
    });
    y = top + kh + 1; font(8, "normal", C.ink2);
    const fx = fitOf(vdx); if (fx && fx.v !== null) { const ft = `${t("fit.title")}: ${t("fit.okOf", { a: fx.good, b: fx.used })} (${fx.crit.map(x => `${t("fit.c." + x.c)}: ${t("vd.s." + x.st)}`).join(", ")})${fx.block.length ? ". " + t("fit.block", { v: fx.block.map(i => t("vd.k." + i.k)).join(", ") }) : ""}`;
      const fl = doc.splitTextToSize(ft, CW); font(8, "bold", C.ink); doc.text(fl, X, y + 4); y += fl.length * lh(8) + 1; font(8, "normal", C.ink2); }
    if (r.event) {
      const calm = evMinor(r), body = t(calm ? "alert.calmBody" : "alert.body", { d: dateFmt(r.event.date), ha: fmt(r.event.ha), p: fmt(r.event.near_pct || 0) });
      font(8, "normal"); const bl = doc.splitTextToSize(body, CW - 6), h = 8 + bl.length * lh(8);
      doc.setFillColor(...(calm ? C.sunk : C.badBg)); doc.roundedRect(X, y, CW, h, 2, 2, "F");
      font(8.5, "bold", calm ? C.ink : C.bad); doc.text(t(calm ? "alert.calmTitle" : "alert.title"), X + 3, y + 5); font(8, "normal", C.ink); doc.text(bl, X + 3, y + 9.5); y += h + 3;
    }
    // paski wskaźników satelitarnych (catsFor) nie trafiają do PDF: ich słowa (np. „Uwaga” przy upale z modelu) przeczyły liście kontrolnej na okładce
    y = Math.max(y, top + S + 10);
    }

    // podsumowanie
    if (on.summary) { heading(t("score.summary"));
      for (const p of summaryFor(r)) { para(p, M, W, 9.5, C.ink); y += 1.5; } }

    // działka na archiwalnych zdjęciach lotniczych (te same okno i obrys w każdym roczniku)
    const tw = (W - 3 * 4) / 4, hist = (await histP).filter(Boolean);
    if (on.layers && hist.length > 1) {
      heading(t("pdf.hist", { a: hist[0].y, b: hist[hist.length - 1].y }), tw + 16);
      hist.forEach((e, i) => { const x = M + i * (tw + 4); doc.addImage(e.u, "JPEG", x, y, tw, tw); font(8, "bold", C.ink); doc.text(String(e.y), x, y + tw + 4); });
      y += tw + 6; para(t(HB.ring ? "pdf.histNote" : "pdf.histNotePt", { m: fmt0(HB.side) }), M, W, 7.5, C.ink2); y += 2;
    }
    // mapy z rejestrów urzędowych: tylko te, które są już wczytane; każda z tytułem i objaśnieniem prostym językiem
    const md = MEDIA[r.id], mt = MPT[r.id];
    const off = [r.isok && ["isok", 2, "pdf.of.isok"], API && mt && !mt.busy && !mt.empty && mt.tiles.length && ["mpzp", 4, "pdf.of.mpzp"],
      md && md.ok && md.img && ["media", 10, "pdf.of.media"]].filter(Boolean)
      .map(([l, z, k]) => [mapImage(r, l, r.years.length - 1, 720, false, z), k]).filter(([im]) => im);
    if (on.official && off.length) {
      const ow = (W - 2 * 5) / 3; font(7.3, "normal");
      const tx = off.map(([, k]) => doc.splitTextToSize(t(k + "N"), ow)), th = Math.max(...tx.map(l => l.length)) * lh(7.3) + 7;
      heading(t("pdf.official"), ow + th);
      off.forEach(([im, k], i) => { const x = M + i * (ow + 5); doc.addImage(im, "JPEG", x, y, ow, ow);
        font(8.5, "bold", C.ink); doc.text(t(k), x, y + ow + 4.5); font(7.3, "normal", C.ink2); doc.text(tx[i], x, y + ow + 8.5); });
      y += ow + th + 3;
    }
    // słońce i hałas (tylko z API: NMPT GUGiK i indeks hałasu/OSM)
    const vLine = v => { if (!v) return; const col = C[v.st] || C.ink3, head = `${t("vd.s." + v.st)}: `;
      font(8.5, "bold", C.ink); const hw = doc.getTextWidth(head); font(8.5, "normal"); const L = doc.splitTextToSize(v.txt, W - 4 - hw);
      need(L.length * lh(8.5)); doc.setFillColor(...col); doc.circle(M + 1.1, y + lh(8.5) * 0.5, 1.05, "F");
      font(8.5, "bold", col); doc.text(head, M + 4, y + lh(8.5) * 0.75); font(8.5, "normal", C.ink2); doc.text(L, M + 4 + hw, y + lh(8.5) * 0.75); y += L.length * lh(8.5) + 1.5; };
    const sst = SUNS[r.id];
    if (API && on.sunnoise && sst && sst.ok && sst.res) {
      const q = sst.res, SC = { jun: hex("#E8A317"), eq1: hex("#E07A2E"), dec: hex("#4F6BD8") }, HZ = [204, 207, 212];
      heading(t("sun.title"), 112); vLine(sunVerdict(r));
      // cztery kafle: 21 grudnia, równonoc, 21 czerwca, udział w roku
      const bw = (W - 3 * 3) / 4, bh = 17;
      [["sun.d.dec", sunH(q.dec.sun), t("sun.of", { p: fmt(q.dec.pot, 1) })], ["sun.d.eq", sunH(q.eqd.sun), t("sun.of", { p: fmt(q.eqd.pot, 1) })],
       ["sun.d.jun", sunH(q.jun.sun), t("sun.of", { p: fmt(q.jun.pot, 1) })], ["sun.year", `${fmt0(q.share * 100)}%`, t("sun.yearSub")]].forEach(([k, big, sub], i) => {
        const bx = M + i * (bw + 3); doc.setFillColor(...C.sunk); doc.roundedRect(bx, y, bw, bh, 1.5, 1.5, "F");
        font(6.5, "bold", C.ink3); doc.text(t(k).toUpperCase(), bx + 2.5, y + 4.2); font(11, "bold", C.ink); doc.text(big, bx + 2.5, y + 9.6);
        font(6.3, "normal", C.ink2); doc.text(doc.splitTextToSize(sub, bw - 5).slice(0, 2), bx + 2.5, y + 13); });
      y += bh + 5;
      // droga Słońca nad horyzontem (azymut 30–330°, wysokość 0–65°) i słońce w miesiącach
      const cw = W * 0.6, ch = 52, gx = M + 7, gw = cw - 7, gy = y + 4, a0 = 30, a1 = 330, h1 = 65;
      font(8, "bold", C.ink); doc.text(t("pdf.sunChart"), M, y + 1); doc.text(t("pdf.sunMon"), M + cw + 6, y + 1);
      const X = a => gx + (a - a0) / (a1 - a0) * gw, Y = v => gy + (1 - Math.max(0, Math.min(h1, v)) / h1) * ch;
      doc.setLineWidth(0.12); doc.setDrawColor(...C.line);
      for (let v = 0; v <= 60; v += 15) { doc.line(gx, Y(v), gx + gw, Y(v)); font(6, "normal", C.ink3); doc.text(`${v}°`, gx - 1.2, Y(v) + 1, { align: "right" }); }
      [["NE", 45], ["E", 90], ["SE", 135], ["S", 180], ["SW", 225], ["W", 270], ["NW", 315]].forEach(([k, a]) => { font(6, "normal", C.ink3); doc.text(t("sun.c." + k), X(a), gy + ch + 3.5, { align: "center" }); });
      const hp = []; for (let a = a0; a <= a1; a += 1) hp.push([X(a), Y(sst.hor[Math.floor(a * SUN_BIN) % sst.hor.length])]);
      const pts = [[X(a0), Y(0)], ...hp, [X(a1), Y(0)]], dl = pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]);
      doc.setFillColor(...HZ); doc.lines(dl, pts[0][0], pts[0][1], [1, 1], "F", true);
      for (const k of ["jun", "eq1", "dec"]) {
        const P = (q.paths[k] || []).filter(p => p[0] >= a0 && p[0] <= a1); doc.setDrawColor(...SC[k]);
        const pale = SC[k].map(c => Math.round(c + (255 - c) * 0.45));   // zasłonięte Słońce: jaśniej i przerywaną linią
        for (let i = 1; i < P.length; i++) { const lit = P[i][2] && P[i - 1][2];
          doc.setDrawColor(...(lit ? SC[k] : pale)); doc.setLineWidth(lit ? 0.6 : 0.35); doc.setLineDashPattern(lit ? [] : [1.2, 1], 0); doc.line(X(P[i - 1][0]), Y(P[i - 1][1]), X(P[i][0]), Y(P[i][1])); }
        doc.setLineDashPattern([], 0); doc.setFillColor(...SC[k]);
        P.forEach(p => { const lt = p[3]; if (Math.abs(lt - Math.round(lt)) < 0.04 && Math.round(lt) % 3 === 0) { doc.circle(X(p[0]), Y(p[1]), 0.55, "F"); font(5.5, "normal", C.ink2); doc.text(String(Math.round(lt)), X(p[0]), Y(p[1]) - 1.3, { align: "center" }); } });
      }
      const mx0 = M + cw + 6 + 5, mw = W - cw - 6 - 5, Mo = q.mon, top = Math.ceil(Math.max(...Mo.map(x => x.pot)) / 4) * 4, YB = v => gy + (1 - v / top) * ch, sl = mw / 12;
      doc.setLineWidth(0.12); doc.setDrawColor(...C.line);
      for (let v = 0; v <= top; v += 4) { doc.line(mx0, YB(v), mx0 + mw, YB(v)); font(6, "normal", C.ink3); doc.text(String(v), mx0 - 1.2, YB(v) + 1, { align: "right" }); }
      Mo.forEach((x, i) => { const bx = mx0 + i * sl + sl * 0.15, w = sl * 0.7;
        doc.setFillColor(...C.line); doc.rect(bx, YB(x.pot), w, YB(0) - YB(x.pot), "F");
        doc.setFillColor(...SC.eq1); doc.rect(bx, YB(x.sun), w, YB(0) - YB(x.sun), "F");
        font(5.3, "normal", C.ink3); doc.text(sunMon(i).slice(0, 3), bx + w / 2, gy + ch + 3.5, { align: "center" }); });
      y = gy + ch + 9;
      // legenda
      let lx = M; const leg = (col, txt, dash) => { font(6.8, "normal", C.ink2); doc.setFillColor(...col); doc.rect(lx, y - 2.1, 3.2, 2.2, "F"); doc.text(txt, lx + 4.2, y); lx += 4.2 + doc.getTextWidth(txt) + 4; };
      leg(SC.jun, t("sun.d.jun")); leg(SC.eq1, t("sun.d.eq")); leg(SC.dec, t("sun.d.dec")); leg(HZ, t("sun.lHz")); leg(C.line, t("sun.lPot"));
      y += 3;
      const B = q.block; if (B.ang > 2) para(t("sun.block", { dir: vwAzName(B.az * D2R), a: fmt(B.ang, 0), src: t("sun.src." + B.src) }), M, W, 8, C.ink2);
      if (sst.onObj) para(t("sun.onObj"), M, W, 8, C.ink2);
      para(t("pdf.sunNote", { e: fmt(sst.eye, 1) }), M, W, 7.5, C.ink3);
      para(t("sun.srcLine"), M, W, 7, C.ink3); y += 2;
    }
    const nst = OSM[r.id], nOff = nst && nst.off && (nst.off.top || nst.off.near);
    if (API && on.sunnoise && nst && !nst.busy && (nOff || (nst.ok && nst.nz))) {
      const S = 66, nim = mapImage(r, "noise", r.years.length - 1, 720, false, 4);
      heading(t("nz.title"), S + 8);
      const top0 = y; if (nim) doc.addImage(nim, "JPEG", M, y, S, S);
      const X0 = M + S + 6, CW = W - S - 6; y = top0;
      const big = nOff ? (nst.off.top ? `Lden ${nzRange(nst.off.top.lv)} dB` : "< 55 dB") : nst.nz.src.length ? t("nz.est", { L: fmt0(Math.round(nst.nz.L)) }) : "< 45 dB";
      const sub = nOff ? t(nst.off.top ? "nz.mapAt" : "nz.mapLow") : t("nz.band." + (nst.nz.src.length ? nzBand(nst.nz.L) : "lo"));
      font(16, "bold", C.ink); doc.text(big, X0, y + 6); y += 9;
      const tx = (txt, size, col, wgt = "normal") => { font(size, wgt, col); const L = doc.splitTextToSize(txt, CW); doc.text(L, X0, y + lh(size) * 0.75); y += L.length * lh(size); };
      tx(sub, 8, C.ink2); y += 1;
      const v = noiseVerdict(nst); tx(`${t("vd.s." + v.st)}: ${v.txt}`, 8, C[v.st] || C.ink2, "bold"); y += 2;
      const rowsN = nOff ? ["road", "rail", "air", "ind"].map(k => [t("nz.s." + k), nst.off.at[k] ? `${nzRange(nst.off.at[k])} dB` : "< 55 dB"])
        : nst.nz.src.length ? nst.nz.src.map(x => [t("nz.k." + x.kind) + (x.ref ? ` ${x.ref}` : ""), `${t("osm.dist", { d: fmt0(x.d) })} · ~${fmt0(Math.round(x.L))} dB`]) : [[t("nz.none"), ""]];
      if (!nOff && nst.nz.rw) rowsN.push([t("nz.k.runway") + (nst.nz.rw.ref ? ` ${nst.nz.rw.ref}` : ""), t("osm.dist", { d: fmt0(nst.nz.rw.d) })]);
      rowsN.forEach(([a, b]) => { font(8, "normal", C.ink); const L = doc.splitTextToSize(a, CW - 34); doc.text(L, X0, y + 3.2); font(8, "bold", C.ink); doc.text(b, X0 + CW, y + 3.2, { align: "right" });
        y += L.length * lh(8) + 1; doc.setDrawColor(...C.line); doc.setLineWidth(0.12); doc.line(X0, y, X0 + CW, y); y += 0.8; });
      y += 2;
      if (nOff) { let lx = X0; font(6.8, "normal", C.ink2); [55, 60, 65, 70, 75].forEach(lv => { doc.setFillColor(...hex(NZ_COL[lv])); doc.rect(lx, y - 2.1, 3.2, 2.2, "F"); const s2 = nzRange(lv); doc.text(s2, lx + 4.2, y); lx += 4.2 + doc.getTextWidth(s2) + 3; }); doc.text("dB", lx, y); y += 3; }
      tx(t(nOff ? "pdf.nzMap" : "pdf.nzEst"), 7.5, C.ink2);
      tx(nOff ? t("nz.mapSrc") : t("nz.src", { d: nst.t ? dateFmt(nst.t.slice(0, 10)) : "—" }), 7, C.ink3);
      y = Math.max(y, top0 + S) + 4;
    }
    // teren w 3D
    const t3i = await t3p;
    if (t3i && t3i.url) {
      const ih = Math.min(125, W * t3i.h / t3i.w), iw = ih * t3i.w / t3i.h;     // kwadratowy kadr z raportu nie zajmuje całej strony
      heading(t("pdf.t3d"), ih + 8);
      doc.addImage(t3i.url, "JPEG", M + (W - iw) / 2, y, iw, ih); y += ih + 1;
      para(t3i.cap, M, W, 7.5, C.ink2); y += 3;
    }

    // wykresy: NDVI, utrata zieleni, pokrycie terenu, zmiany
    if (on.charts) {
    heading(t("ch.ndviTitle"), 62);
    const gx0 = M + 8, gy0 = y, gw2 = W - 8, gh = 38, t0 = Date.parse(`${r.years[0].year}-01-01`), t1 = Date.parse(`${r.last + 1}-01-01`);
    const PX = tt => gx0 + (tt - t0) / (t1 - t0) * gw2, PY = vv => gy0 + gh - Math.max(0, Math.min(0.9, vv)) / 0.9 * gh;
    doc.setLineWidth(0.15); doc.setDrawColor(...C.line);
    for (const vv of [0, 0.3, 0.6, 0.9]) { doc.line(gx0, PY(vv), gx0 + gw2, PY(vv)); font(6.5, "normal", C.ink3); doc.text(fmt(vv, 1), gx0 - 2, PY(vv) + 1, { align: "right" }); }
    for (let yy = r.years[0].year; yy <= r.last; yy++) { font(6.5, "normal", C.ink3); doc.text(String(yy), PX(Date.parse(`${yy}-07-01`)), gy0 + gh + 4, { align: "center" }); }
    doc.setFillColor(154, 166, 186); for (const p of r.series) { const tt = Date.parse(p.d); if (tt >= t0) doc.circle(PX(tt), PY(p.near), 0.45, "F"); }
    const byY = {}; r.series.forEach(p => { const mo = +p.d.slice(5, 7); if (mo >= 6 && mo <= 8) (byY[p.d.slice(0, 4)] = byY[p.d.slice(0, 4)] || []).push(p.near); });
    const pts = Object.entries(byY).map(([yy, a]) => { a.sort((p, q) => p - q); return [PX(Date.parse(`${yy}-07-15`)), PY(a[a.length >> 1])]; });
    doc.setDrawColor(...C.accent); doc.setLineWidth(0.6); for (let i = 1; i < pts.length; i++) doc.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    doc.setFillColor(...C.accent); pts.forEach(p => doc.circle(p[0], p[1], 0.8, "F"));
    y = gy0 + gh + 7; font(7.5, "normal", C.ink3); doc.text(`${t("ch.ndviMean")} · ${t("ch.ndviScene")}: ${t("pdf.dots")}`, M, y); y += 2.5;
    para(t("ch.ndviHelp"), M, W, 8, C.ink2); y += 1;

    // utrata zieleni
    heading(t("ch.lostTitle", { y: r.first }), 40);
    const bx0 = M, bw0 = W, bh = 22, mx = Math.max(10, ...r.sealed.map(s => s.lost)) * 1.15, slot = bw0 / r.sealed.length;
    r.sealed.forEach((s, i) => { const h = s.lost / mx * bh, x = bx0 + i * slot + slot * 0.2, w = slot * 0.6;
      doc.setFillColor(...(i === r.sealed.length - 1 ? C.accent : [146, 160, 236])); if (h > 0) doc.rect(x, y + bh - h, w, h, "F");
      font(6.8, "normal", C.ink3); doc.text(String(s.year), x + w / 2, y + bh + 3.5, { align: "center" }); font(6.8, "bold", C.ink); doc.text(`${fmt(s.lost, 0)} ha`, x + w / 2, y + bh - h - 1.2, { align: "center" }); });
    y += bh + 6; const L = r.sealed[r.sealed.length - 1];
    para(t("ch.lostNote", { y0: r.first, y: L.year, v: fmt(L.lost, 1), f: fmt0(L.lost / 0.714) }) + (greenUp(r.metrics) ? " " + t("ch.lostGain", { g: fmt(r.metrics.gain_ha) }) : ""), M, W, 8, C.ink2);

    // pokrycie terenu
    const rows = Object.values(r.landcover).sort((a, b) => b.aoi - a.aoi);
    heading(`${t("lc.title")} (ESA WorldCover 2021)`, 6 + rows.length * 5.5);
    font(7, "bold", C.ink3); doc.text(t("lc.class").toUpperCase(), M, y + 3); doc.text("500 m", M + 120, y + 3, { align: "right" }); doc.text("4 × 4 km", M + 160, y + 3, { align: "right" }); y += 5;
    rows.forEach(v2 => { const [rr, gg, bb] = hex(WCC[v2.code]); doc.setFillColor(rr, gg, bb); doc.rect(M, y + 0.8, 3, 3, "F");
      font(8.5, "normal"); doc.text(wcName(v2.code), M + 5, y + 3.5); font(8.5, "normal", C.ink2); doc.text(`${fmt(v2.near)}%`, M + 120, y + 3.5, { align: "right" }); doc.text(`${fmt(v2.aoi)}%`, M + 160, y + 3.5, { align: "right" });
      doc.setDrawColor(...C.line); doc.setLineWidth(0.15); doc.line(M, y + 5.2, M + 160, y + 5.2); y += 5.5; });

    // zmiany
    const NPx = nearPatches(r);
    if (NPx.length) {
      heading(t("chg.title"), 16);
      NPx.forEach(({ p }, i) => { need(6); font(8.5, "normal"); doc.text(`${i + 1}. ${t("chg.item", { ha: fmt(p.ha) })} · ${t("chg.from", { d: dirTo(r, p) })}`, M, y + 3.5); y += 5.2; });
      para(t("chg.note", { l: fmt(r.metrics.loss_ha), g: fmt(r.metrics.gain_ha) }), M, W, 8, C.ink2);
    }
    }

    // źródła i zastrzeżenia
    heading(t("prov.title"), 20);
    para(`${t("prov.scenes")}: ${r.years.map(x => `${x.year} ${x.scene}`).join("; ")}.`, M, W, 7.5, C.ink2);
    if (r.event) para(`${t("prov.event")}: ${(r.event.scenes || [r.event.scene]).join(", ")} vs ${r.event.pre}.`, M, W, 7.5, C.ink2);
    para(t("prov.gov"), M, W, 7.5, C.ink2);
    para(`${t("prov.other")}: ESA WorldCover 10 m v200 (2021, CC BY 4.0); ${t("prov.dem", { s: r.dem_source || "Copernicus DEM GLO-30" })}; JRC Global Surface Water v1.4 (1984–2021). ${t("prov.series", { n: r.metrics.n_scenes })}.`, M, W, 7.5, C.ink2);
    para(t("prov.limits").replace(/<[^>]+>/g, ""), M, W, 7.5, C.ink2);
    y += 2; para(`${t("footer.attr")} ${t("footer.disclaimer")}`, M, W, 7, C.ink3);
    need(8); font(8, "normal", C.accent); doc.textWithLink(t("pdf.online"), M, y + 4, { url: location.href }); y += 6;

    // stopki
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); font(7, "normal", C.ink3); doc.text(`Landsight · ${locName(r.id)}`, M, 297 - 8); doc.text(`${i} / ${n}`, 210 - M, 297 - 8, { align: "right" }); }
    const slug = locName(r.id).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
    doc.save(`landsight-${slug || r.id}.pdf`);
  } catch (e) { console.error(e); alert(t("pdf.err")); }
  finally { btn.disabled = false; btn.textContent = t("pdf.btn"); }
}
function bindPdf() {
  // pobieranie pliku działa poza podglądem Claude (tam pobrania są zablokowane); build ustawia LS_CONFIG.print
  if (!(window.LS_CONFIG && window.LS_CONFIG.print)) return;
  $("pdf-wrap").hidden = false;
  $("pdf").addEventListener("click", exportPdf);
  $("pdf-opt").addEventListener("click", () => pdfSecOpen($("pdf-sec").hidden));
  $("pdf-sec").addEventListener("change", e => { const k = e.target.dataset.psec; if (!k) return;
    const off = new Set(pdfOff()); e.target.checked ? off.delete(k) : off.add(k);
    try { localStorage.setItem("landsight.pdfsec", JSON.stringify([...off])); } catch (x) {} });
  document.addEventListener("click", e => { if (!$("pdf-sec").hidden && !e.target.closest("#pdf-wrap")) pdfSecOpen(false); });
  $("pdf-wrap").addEventListener("keydown", e => { if (e.key === "Escape" && !$("pdf-sec").hidden) { e.stopPropagation(); pdfSecOpen(false); $("pdf-opt").focus(); } });
}
function bindDynamic() {
  bindPdf(); bindHist();
  $("dyn-retry").addEventListener("click", () => lastReq && startDynamic(lastReq.lat, lastReq.lon, lastReq.label));
  $("gen").addEventListener("click", e => { const b = e.target.closest("[data-gen]"); if (b) $(b.dataset.gen === "retry" ? "dyn-retry" : "dyn-close").click(); });
  $("dyn-close").addEventListener("click", () => { cancelDyn(); if (/^r-/.test(location.hash.slice(1)) && !R[location.hash.slice(1)]) location.hash = state.loc; });
  $("cmpadd").addEventListener("click", () => { cmpList.toggle(state.loc); cmpButton(R[state.loc]); });
  $("share").addEventListener("click", async () => {
    $("share").textContent = t("share.making"); $("share").disabled = true;
    const url = await shareLink(R[state.loc]); $("share").disabled = false;
    try { await navigator.clipboard.writeText(url); $("share").textContent = t("dyn.copied"); }
    catch (e) { const sel = getSelection(), rng = document.createRange(); $("share-url").textContent = url; $("share-url").hidden = false; rng.selectNodeContents($("share-url")); sel.removeAllRanges(); sel.addRange(rng); }
    setTimeout(() => { $("share").textContent = t("dyn.share"); }, 2200);
  });
}

// ---------- start ----------
applyStatic();
Promise.all([loadReports(), loadContent()]).then(() => { renderLocCards(); route(); })
  .catch(() => { const el = $("v-start"); el.classList.add("on"); el.innerHTML = `<p class="wrap" style="padding-block:40px;color:var(--ink-2)">${esc(t("load.error"))}</p>`; route(); });
})();
