/* Landsight: teren 3D. mount(host, raport, opcje) rysuje blok terenu 4 × 4 km raportu w podanym elemencie: widok „3D”
 * mapy raportu (app.js, import() przy pierwszym włączeniu) i osobna strona teren3d.html (page()).
 *
 * Model terenu: LiDAR GUGiK (NMT) przez Workera /api/nmt (wartości float32, ~4 m), bez API: dem.png z raportu
 * (8 bitów między min a max, więc wygładzony, żeby nie było tarasów). Zdjęcie lotnicze GUGiK i NMT są w EPSG:2180,
 * siatka raportu w UTM: każdy wierzchołek dostaje współrzędne 2180 z dwuliniowej interpolacji narożników obszaru
 * (na 4 km odchyłka poniżej centymetra), więc ani zdjęcia, ani modelu nie trzeba przeliczać.
 * Wysokość w geometrii jest prawdziwa (m nad poziomem morza minus podstawa), przesadzenie pionowe to skala grupy,
 * więc warstwice w shaderze liczą się z prawdziwych wysokości.
 */
/* global proj4, GeoTIFF */
// three.js wczytywany przy pierwszym widoku; adres względem strony, bo app.js (i ten plik po buildzie) leży w assets/v/<hash>/
let THREE, OrbitControls;
const M = 512;                       // komórek siatki na bok (513 × 513 wierzchołków)
const V = M + 1, VV = V * V;
const SPACINGS = [0.25, 0.5, 1, 2, 5, 10, 25, 50];
const PLOT = 512;                    // bok zbliżenia działki w metrach: 512 komórek po 1 m (LiDAR GUGiK ma siatkę 1 m)
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const PL1992 = "EPSG:2180";
const DEMOS = ["wilanow", "nysa", "krakow", "szczyrk"];
const $ = id => document.getElementById(id);   // jeden widok 3D naraz, więc identyfikatory są jednoznaczne
// tłumaczenia, liczby i adresy warstw podaje strona (app.js ma własne t/fmt i warstwy raportów z IndexedDB)
let t = k => k, fmt = v => String(v), asset = (r, n) => `data/${r.id}/${n}`;


// ---------------------------------------------------------------- dane
async function loadImage(src) {
  const img = new Image(); img.crossOrigin = "anonymous"; img.src = src; await img.decode(); return img;
}
function pixels(img, w = img.naturalWidth, h = img.naturalHeight) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}
// próbkowanie dwuliniowe rastra (wiersz 0 = góra) we współrzędnych pikseli
function bilinear(arr, w, h, fx, fy) {
  fx = Math.min(w - 1, Math.max(0, fx)); fy = Math.min(h - 1, Math.max(0, fy));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
  return (arr[y0 * w + x0] * (1 - ax) + arr[y0 * w + x1] * ax) * (1 - ay) + (arr[y1 * w + x0] * (1 - ax) + arr[y1 * w + x1] * ax) * ay;
}
// dziury w rastrze (NaN) wypełniane średnią sąsiadów, warstwa po warstwie od brzegu dziury; zwraca udział dziur
function fillHoles(a, w, h) {
  let holes = []; for (let k = 0; k < w * h; k++) if (Number.isNaN(a[k])) holes.push(k);
  const share = holes.length / (w * h);
  for (let pass = 0; holes.length && pass < 400; pass++) {
    const set = [], rest = [];
    for (const k of holes) {
      const x = k % w, y = (k - x) / w; let s = 0, n = 0;
      for (const q of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1]) if (q >= 0 && !Number.isNaN(a[q])) { s += a[q]; n++; }
      if (n) set.push([k, s / n]); else rest.push(k);
    }
    for (const [k, v] of set) a[k] = v;
    holes = rest;
  }
  return share;
}
function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
}

// geometria obszaru: narożniki w UTM i w EPSG:2180, współrzędne 2180 dowolnego punktu siatki (u, v ∈ [0, 1], v = 0 u góry)
// scope "area": cały raport 4 × 4 km; "plot": okno PLOT × PLOT m wokół pinezki (zbliżenie działki). ru/rv: ułamek obszaru → ułamek raportu
function makeAoi(r, scope) {
  const utm = `+proj=utm +zone=${r.epsg % 100} +datum=WGS84 +units=m +no_defs`;
  const [B0, B1, B2, B3] = r.bounds;
  let [x0, y0, x1, y1] = r.bounds;
  if (scope === "plot") {
    const px = B0 + (r.pin ? r.pin[0] : 0.5) * (B2 - B0), py = B3 - (r.pin ? r.pin[1] : 0.5) * (B3 - B1);
    [x0, y0, x1, y1] = [px - PLOT / 2, py - PLOT / 2, px + PLOT / 2, py + PLOT / 2];
  }
  const ru = u => (x0 + u * (x1 - x0) - B0) / (B2 - B0), rv = v => (B3 - (y1 - v * (y1 - y0))) / (B3 - B1);
  const tl = proj4(utm, PL1992, [x0, y1]), tr = proj4(utm, PL1992, [x1, y1]), bl = proj4(utm, PL1992, [x0, y0]), br = proj4(utm, PL1992, [x1, y0]);
  const pl = (u, v) => [0, 1].map(k => (tl[k] * (1 - u) + tr[k] * u) * (1 - v) + (bl[k] * (1 - u) + br[k] * u) * v);
  const xs = [tl, tr, bl, br].map(p => p[0]), ys = [tl, tr, bl, br].map(p => p[1]);
  const bb = [Math.floor(Math.min(...xs)) - 40, Math.floor(Math.min(...ys)) - 40, Math.ceil(Math.max(...xs)) + 40, Math.ceil(Math.max(...ys)) + 40];
  return { w: x1 - x0, h: y1 - y0, pl, bb, x0, y1, ru, rv, scope };
}

const nmtPx = a => a.scope === "plot" ? Math.min(1300, Math.max(100, Math.round(a.bb[2] - a.bb[0]))) : 1024;
// LiDAR GUGiK przez Workera: obszar 1024 px na ~4,1 km (≈ 4 m), zbliżenie ~1 px na 1 m (natywna siatka NMT), wartości float32
async function elevLidar(a) {
  if (!window.GeoTIFF) await loadScript("assets/vendor/geotiff-2.1.3.js");
  const res = await fetch(`api/nmt?bbox=${a.bb.join(",")}&px=${nmtPx(a)}`);
  if (!res.ok) throw new Error("nmt " + res.status);
  const img = await (await GeoTIFF.fromArrayBuffer(await res.arrayBuffer())).getImage();
  const [raw] = await img.readRasters(), w = img.getWidth(), h = img.getHeight(), [bx0, by0, bx1, by1] = img.getBoundingBox();
  // GUGiK oznacza braki danych (np. lustro wody bez odbić lasera) wartością 0 bez znacznika nodata
  const ras = new Float32Array(w * h); for (let k = 0; k < w * h; k++) { const v = raw[k]; ras[k] = v !== 0 && v > -100 && v < 3000 ? v : NaN; }
  if (fillHoles(ras, w, h) > 0.05) throw new Error("nmt coverage");
  const E = new Float32Array(VV);
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const [x, y] = a.pl(i / M, j / M);
    E[j * V + i] = bilinear(ras, w, h, (x - bx0) / (bx1 - bx0) * w - 0.5, (by1 - y) / (by1 - by0) * h - 0.5);
  }
  return { E, src: "lidar", floor: 0 };
}
// model z raportu: 256 poziomów szarości między dem.min a dem.max (siatka 400 × 400, 10 m)
async function elevReport(r, a) {
  const img = await loadImage(asset(r, "dem.png")), n = img.naturalWidth, px = pixels(img);
  const g = new Float32Array(n * n); for (let k = 0; k < n * n; k++) g[k] = r.dem.min + px[k * 4] / 255 * (r.dem.max - r.dem.min);
  // braki danych LiDAR (0 m) rozmyte przy przeliczaniu na siatkę raportu zostawiły w dem.png pojedyncze „studnie” na różnych
  // wysokościach i ściągnęły dem.min w dół: wszystko poniżej 0,5. percentyla o więcej niż 10% rozpiętości to dziury, nie teren
  const sorted = Float32Array.from(g).sort(), lo = sorted[Math.floor(n * n * 0.005)], hi = sorted[Math.floor(n * n * 0.995)];
  const cut = lo - 0.1 * (hi - lo);
  for (let k = 0; k < n * n; k++) if (g[k] < cut) g[k] = NaN;
  fillHoles(g, n, n);
  const E = new Float32Array(VV);
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) E[j * V + i] = bilinear(g, n, n, a.ru(i / M) * n - 0.5, a.rv(j / M) * n - 0.5);
  return { E, src: "report", floor: 1.6 };     // najmniejsze wygładzenie (komórki), które chowa tarasy 8-bitowego zapisu
}
// maska wód z raportu (JRC/WorldCover): źródła wody do wypełnienia
async function waterMask(r, a) {
  try {
    const img = await loadImage(asset(r, "water.png")), n = img.naturalWidth, px = pixels(img), m = new Uint8Array(VV);
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const x = Math.floor(a.ru(i / M) * n), y = Math.floor(a.rv(j / M) * n);
      m[j * V + i] = x >= 0 && y >= 0 && x < n && y < n && px[(y * n + x) * 4] > 0 ? 1 : 0;
    }
    return m;
  } catch (e) { return new Uint8Array(VV); }
}

// ---------------------------------------------------------------- obliczenia na siatce
function boxBlur(src, r) {           // jedno przejście filtra pudełkowego (osobno wiersze i kolumny), brzegi powielone
  if (r < 1) return src.slice();
  const tmp = new Float32Array(VV), out = new Float32Array(VV), n = 2 * r + 1;
  for (let j = 0; j < V; j++) {
    let s = 0; for (let k = -r; k <= r; k++) s += src[j * V + Math.min(V - 1, Math.max(0, k))];
    for (let i = 0; i < V; i++) { tmp[j * V + i] = s / n; s += src[j * V + Math.min(V - 1, i + r + 1)] - src[j * V + Math.max(0, i - r)]; }
  }
  for (let i = 0; i < V; i++) {
    let s = 0; for (let k = -r; k <= r; k++) s += tmp[Math.min(V - 1, Math.max(0, k)) * V + i];
    for (let j = 0; j < V; j++) { out[j * V + i] = s / n; s += tmp[Math.min(V - 1, j + r + 1) * V + i] - tmp[Math.max(0, j - r) * V + i]; }
  }
  return out;
}
function smooth(E, sigma) {          // trzy przejścia filtra pudełkowego ≈ rozmycie Gaussa
  const r = Math.max(1, Math.round(Math.sqrt(sigma * sigma + 0.25) - 0.5));   // 3 przejścia promienia r: wariancja r(r + 1)
  let o = E; for (let p = 0; p < 3; p++) o = boxBlur(o, r); return o;
}
// woda „połączona”: rozlewa się od rzek i jezior z raportu oraz od najniższego punktu brzegu obszaru (woda wpływa z zewnątrz),
// tylko po komórkach poniżej poziomu; zagłębienia bez połączenia zostają suche (w odróżnieniu od płaskiej „wanny”)
function floodFill(H, level, seedsMask, mask) {
  mask.fill(0);
  const q = new Int32Array(VV); let qh = 0, qt = 0;
  const push = k => { if (!mask[k] && H[k] <= level) { mask[k] = 255; q[qt++] = k; } };
  for (let k = 0; k < VV; k++) if (seedsMask[k]) push(k);
  let edge = -1;
  for (let i = 0; i < V; i++) for (const k of [i, (V - 1) * V + i, i * V, i * V + V - 1]) if (edge < 0 || H[k] < H[edge]) edge = k;
  push(edge);
  while (qh < qt) {
    const k = q[qh++], i = k % V, j = (k - i) / V;
    if (i > 0) push(k - 1); if (i < V - 1) push(k + 1); if (j > 0) push(k - V); if (j < V - 1) push(k + V);
  }
  return qt / VV;
}

// ---------------------------------------------------------------- shadery
const HYPSO = ["#3E6B4F", "#6E8F55", "#A8A66A", "#C7A979", "#B9927A", "#E8E3DA"];
const terrainVert = /* glsl */`
  attribute vec2 uvPl; attribute float elevC;
  uniform float uBase, uExag;
  varying float vElev, vElevC; varying vec3 vN; varying vec2 vUv; varying vec2 vUvPl;
  void main() {
    vElev = position.y + uBase; vElevC = elevC + uBase;
    vN = normalize(vec3(normal.x, normal.y / uExag, normal.z));     // normalna po przeskalowaniu osi pionowej
    vUv = uv; vUvPl = uvPl;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
// warstwice: odległość do najbliższej linii w pikselach (fwidth), co piąta pogrubiona; puls to fala jasności idąca od
// najniższego do najwyższego punktu; teren pod wodą lekko przyciemniony (sama woda to osobna płaszczyzna)
const contourGlsl = /* glsl */`
  uniform float uSpacing, uPulseOn, uTime, uMin, uMax, uLevel;
  uniform vec3 uLine, uPulse;
  vec4 contours(float elev) {
    float f = elev / uSpacing, df = max(fwidth(f), 1e-5);
    float k = floor(f + 0.5), major = step(abs(k - 5.0 * floor(k / 5.0 + 0.5)), 0.5);
    float d = abs(fract(f + 0.5) - 0.5) / df;
    float w = mix(0.3, 0.85, major);
    float a = 1.0 - smoothstep(w, w + 1.0, d);
    a *= mix(1.0 - smoothstep(0.18, 0.4, df), 1.0, major * (1.0 - smoothstep(0.6, 1.2, df)));   // gęste linie znikają zamiast mory
    float relief = max(uMax - uMin, 1.0);
    float front = uMin - 0.1 * relief + fract(uTime / 7.0) * 1.2 * relief;
    float p = uPulseOn * exp(-pow((elev - front) / (0.045 * relief), 2.0));
    float glow = uPulseOn * 0.5 * exp(-pow((elev - front) / (0.12 * relief), 2.0)) * step(elev, front);
    return vec4(mix(uLine, uPulse, clamp(p + glow, 0.0, 1.0)), clamp(a * (0.42 + 0.4 * major + 0.9 * p + glow), 0.0, 1.0));
  }`;
const terrainFrag = /* glsl */`
  uniform sampler2D uPhoto, uSat, uMask, uParcel; uniform float uMode; uniform vec2 uHave; uniform vec3 uH[6]; uniform vec4 uSatXf;
  varying float vElev, vElevC; varying vec3 vN; varying vec2 vUv; varying vec2 vUvPl;
  ${contourGlsl}
  vec3 hypso(float x) {
    x = clamp(x, 0.0, 1.0) * 5.0; float i = floor(x), f = x - i; vec3 c = uH[0];
    for (int k = 0; k < 5; k++) if (float(k) == i) c = mix(uH[k], uH[k + 1], f);
    return x >= 5.0 ? uH[5] : c;
  }
  void main() {
    vec3 n = normalize(vN), L = normalize(vec3(-0.8, 1.1, -0.9));
    float shade = 0.42 + 0.68 * max(dot(n, L), 0.0);
    vec3 base;
    // zdjęcie lotnicze GUGiK przychodzi po kilku sekundach: do tego czasu satelita z raportu, a bez niej kolory wysokości
    float m = uMode < 0.5 && uHave.x < 0.5 ? (uHave.y > 0.5 ? 1.0 : 2.0) : (uMode > 0.5 && uMode < 1.5 && uHave.y < 0.5 ? 2.0 : uMode);
    if (m < 0.5) base = texture2D(uPhoto, vUvPl).rgb * mix(1.0, shade, 0.55);
    else if (m < 1.5) base = texture2D(uSat, uSatXf.xy + vUv * uSatXf.zw).rgb * mix(1.0, shade, 0.55);
    else base = hypso((vElev - uMin) / max(uMax - uMin, 1.0)) * shade;
    base *= mix(1.0, 0.72, step(0.5, texture2D(uMask, vec2(vUv.x, 1.0 - vUv.y)).r));   // tylko woda połączona
    vec4 c = contours(vElevC);
    vec4 pc = texture2D(uParcel, vUv);           // obrys działki z ewidencji (ULDK), narysowany na płótnie siatki
    gl_FragColor = vec4(mix(mix(base, c.rgb, c.a), pc.rgb, pc.a), 1.0);
    #include <colorspace_fragment>
  }`;
// ścianki bloku: warstwy jak w przekroju geologicznym, z tymi samymi warstwicami
const wallVert = /* glsl */`
  uniform float uBase; varying float vElev; varying float vShade;
  void main() { vElev = position.y + uBase; vShade = 0.6 + 0.4 * abs(normal.x); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const wallFrag = /* glsl */`
  uniform vec3 uWall; varying float vElev; varying float vShade;
  ${contourGlsl}
  void main() { vec4 c = contours(vElev); gl_FragColor = vec4(mix(uWall * vShade, c.rgb, c.a * 0.35), 1.0);
    #include <colorspace_fragment>
  }`;
const waterVert = /* glsl */`
  varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const waterFrag = /* glsl */`
  uniform sampler2D uMask; uniform vec3 uWater; uniform float uTime; varying vec2 vUv;
  void main() {
    float m = texture2D(uMask, vec2(vUv.x, 1.0 - vUv.y)).r;     // wiersz 0 maski = północ
    if (m < 0.35) discard;
    float edge = 1.0 - smoothstep(0.35, 0.75, m);
    float ripple = 0.04 * sin((vUv.x * 300.0 + vUv.y * 170.0) + uTime * 1.3) * sin(vUv.y * 260.0 - uTime * 0.9);
    gl_FragColor = vec4(mix(uWater * (1.0 + ripple), vec3(0.92, 0.96, 1.0), edge * 0.8), 0.78 - 0.25 * edge);
    #include <colorspace_fragment>
  }`;

// obrys działki (ULDK, pierścień w pikselach raportu) na płótnie 1024 px rozpiętym na siatce obszaru; bez działki puste płótno
// punkt w wielokącie (promień parzysto-nieparzysty) i odległość dwóch odcinków na płaszczyźnie (0, gdy się przecinają)
function inPoly([x, y], P) {
  let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; }
  return c;
}
function ptSeg(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, u = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy); }
function segDist(a, b, c, d) {
  const cr = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (cr(a, b, c) * cr(a, b, d) < 0 && cr(c, d, a) * cr(c, d, b) < 0) return 0;
  return Math.min(ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
}
// otoczka wypukła (łańcuch monotoniczny), punkty [x, z]
function convexHull(P) {
  const p = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (hi.length > 1 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}
// położenie Słońca (wysokość h i azymut od północy az, radiany) w dniu „MMDD” o godzinie czasu polskiego (CET, latem CEST);
// przybliżenie NOAA z równaniem czasu, dokładność ~0,5°, wystarczy do szkicu cienia
function sunAt(lat, lon, mmdd, hour) {
  const mo = +mmdd.slice(0, 2), dd = +mmdd.slice(2), n = Math.round((Date.UTC(2026, mo - 1, dd) - Date.UTC(2026, 0, 0)) / 864e5);
  const off = mo > 3 && mo < 10 ? 2 : 1, R = Math.PI / 180, B = 360 / 365 * (n - 81) * R;
  const dec = 23.44 * R * Math.sin(360 / 365 * (284 + n) * R), eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
  const ha = ((hour - off) + lon / 15 + eot / 60 - 12) * 15 * R, la = lat * R;
  const h = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la)) + Math.PI;
  return { h, az };
}
function parcelTexture(r, a) {
  const n = 1024, cv = document.createElement("canvas"); cv.width = cv.height = n;
  const ring = r.parcel && r.parcel.ring;
  if (ring && ring.length > 2) {
    const g = cv.getContext("2d"), [B0, B1, B2, B3] = r.bounds, N = r.px || 400;
    const P = ring.map(([x, y]) => [(B0 + x * (B2 - B0) / N - a.x0) / a.w * n, (a.y1 - (B3 - y * (B3 - B1) / N)) / a.h * n]);
    g.beginPath(); P.forEach(([x, y], k) => (k ? g.lineTo : g.moveTo).call(g, x, y)); g.closePath();
    const lw = Math.max(3, n / a.w * 1.2);          // ~1,2 m w zbliżeniu, 3 px na całym obszarze
    g.fillStyle = "rgba(255,214,10,.14)"; g.fill();
    g.lineJoin = "round"; g.lineWidth = lw * 2.2; g.strokeStyle = "rgba(0,0,0,.5)"; g.stroke();
    g.lineWidth = lw; g.strokeStyle = "#FFD60A"; g.stroke();     // ten sam kolor co obrys działki na mapie 2D (drawParcel)
  }
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 4; return tx;
}

// ---------------------------------------------------------------- znaczniki widoku
function markup(embed, api) {
  return `<div class="t3-stage">
    <canvas id="t3-cv" data-i18n-attr="aria-label:t3d.canvas"></canvas>
    <p id="t3-status" class="t3-status" role="status"></p>
    <p id="t3-hint" class="t3-hint" hidden></p>
    <p id="t3-hover" class="t3-hover mono" aria-live="off"></p>
    <p class="t3-help" data-i18n="${embed ? "t3d.helpEmbed" : "t3d.help"}"></p>
  </div>
  <div class="t3-panel" role="group" data-i18n-attr="aria-label:t3d.controls">
    ${api ? `<div class="t3-row t3-wide">
      <span class="t3-lbl" data-i18n="t3d.scope"></span>
      <div class="t3-seg" role="group">${["area", "plot"].map(k => `<button type="button" id="t3-scope-${k}" data-i18n="t3d.scope.${k}"></button>`).join("")}</div>
    </div>` : ""}
    <div class="t3-row t3-wide">
      <span class="t3-lbl" data-i18n="t3d.surface"></span>
      <div class="t3-seg" role="group">${[0, 1, 2].map(k => `<button type="button" id="t3-mode-${k}" data-i18n="t3d.mode${k}"></button>`).join("")}</div>
    </div>
    ${[["detail", 0, 100, 1], ["exag", 1, 10, 0.5], ["spacing", 0, 5, 1], ["level", 0, 1, 0.1]].map(([k, a, b, st]) =>
      `<label class="t3-row"><span class="t3-lbl"><span data-i18n="t3d.${k}"></span><output id="t3-${k}-v" class="mono"></output></span><input id="t3-${k}" type="range" min="${a}" max="${b}" step="${st}"></label>`).join("")}
    <p class="t3-note t3-wide" data-i18n="t3d.levelNote"></p>
    <div class="t3-row t3-toggles t3-wide">
      <label><input id="t3-pulse" type="checkbox"> <span data-i18n="t3d.pulse"></span></label>
      <label><input id="t3-rotate" type="checkbox"> <span data-i18n="t3d.rotate"></span></label>
      <button type="button" id="t3-fly" class="btn btn-ghost t3-btn" aria-pressed="false" data-i18n="t3d.fly"></button>
      <button type="button" id="t3-reset" class="btn btn-ghost t3-btn" data-i18n="t3d.reset"></button>
    </div>
    ${api ? `<fieldset class="t3-house t3-wide" id="t3-house" hidden>
      <legend class="t3-lbl"><label><input id="t3-h-on" type="checkbox"> <span data-i18n="t3d.house"></span></label></legend>
      <div class="t3-hgrid" id="t3-h-ctl" hidden>
        ${[["hw", 6, 30, 0.5], ["hd", 6, 30, 0.5], ["hh", 3, 15, 0.5], ["hr", 0, 179, 1]].map(([k, a, b, st]) =>
          `<label class="t3-row"><span class="t3-lbl"><span data-i18n="t3d.${k}"></span><output id="t3-${k}-v" class="mono"></output></span><input id="t3-${k}" type="range" min="${a}" max="${b}" step="${st}"></label>`).join("")}
        <p class="t3-note t3-wide" data-i18n="t3d.house.hint"></p>
        <label class="t3-wide t3-chk"><input id="t3-h-sh" type="checkbox"> <span data-i18n="t3d.hsh"></span></label>
        <div class="t3-hgrid t3-wide" id="t3-h-shc" hidden>
          <div class="t3-seg t3-wide" role="group" data-i18n-attr="aria-label:t3d.hday">${["0321", "0621", "1221"].map(k => `<button type="button" data-hday="${k}" data-i18n="t3d.hday.${k}"></button>`).join("")}</div>
          <label class="t3-row t3-wide"><span class="t3-lbl"><span data-i18n="t3d.hs"></span><output id="t3-hs-v" class="mono"></output></span><input id="t3-hs" type="range" min="5" max="21" step="0.25"></label>
        </div>
      </div>
      <p id="t3-h-v" class="t3-note t3-hv" aria-live="polite"></p>
    </fieldset>` : ""}
    <p id="t3-src" class="t3-note t3-wide"></p>
  </div>`;
}
function translate(root) {
  for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll("[data-i18n-attr]")) for (const pair of el.dataset.i18nAttr.split(";")) { const [k, v] = pair.split(":"); el.setAttribute(k, t(v)); }
}

// ---------------------------------------------------------------- widok
// opcje: t, fmt (z app.js albo page()), asset(r, nazwa) (warstwy raportu), api (czy jest Worker /api/), embed (w raporcie:
// gesty „kooperacyjne” jak mapa 2D: kółko przybliża z Ctrl, jeden palec przewija stronę, dwa obracają i przybliżają)
export function mount(host, r, o = {}) {
  if (o.t) t = o.t; if (o.fmt) fmt = o.fmt; if (o.asset) asset = o.asset;
  host.classList.toggle("t3-embed", !!o.embed);
  let off = [];
  const teardown = () => {
    const S = ctl.S; if (!S) return;
    S.dead = true; clearTimeout(S.idle); clearTimeout(S.hintT);
    for (const f of off) try { f(); } catch (e) { /* już zwolnione */ }
    off = [];
  };
  // przełączenie okolica ↔ działka buduje scenę od nowa (inna siatka, inne źródła), ustawienia powierzchni i pulsu zostają
  const run = (scope, keep) => {
    teardown();
    host.innerHTML = markup(!!o.embed, !!o.api); delete host.dataset.ready; delete host.dataset.lidar;
    translate(host);
    const S = ctl.S = { dead: false, visible: true, scope, keep: keep || {}, photo: "wait", lidar: o.api ? "wait" : "none" };
    S.rescope = sc => { if (sc !== S.scope) run(sc, { mode: S.mode, pulse: S.pulseOn, rotate: S.rotateOn, house: S.house || S.keep.house }); };
    ctl.ready = start(host, r, o, S, off).catch(e => {
      if (S.dead) return; console.error(e);
      const st = host.querySelector(".t3-status"); if (st) { st.textContent = t("t3d.error"); st.hidden = false; st.classList.add("err"); }
    });
  };
  const ctl = {
    S: null, ready: null,
    destroy() { teardown(); host.innerHTML = ""; delete host.dataset.ready; delete host.dataset.lidar; },
    // obraz do PDF: czeka (do opt.wait ms) na zdjęcie lotnicze i LiDAR, rysuje klatkę w podanym rozmiarze bez pulsu
    async snapshot(w, h, opt = {}) {
      await ctl.ready;
      const end = performance.now() + (opt.wait || 0);
      while (ctl.S && !ctl.S.dead && (ctl.S.photo === "wait" || ctl.S.lidar === "wait") && performance.now() < end) await new Promise(f => setTimeout(f, 200));
      await ctl.ready;           // gdyby w międzyczasie przełączono zakres
      const S = ctl.S; return S && !S.dead && S.snap ? S.snap(w, h, !!opt.reset) : null;
    },
  };
  run(o.scope === "plot" && o.api ? "plot" : "area");
  return ctl;
}

async function start(host, r, o, S, off) {
  // identyfikatory w obrębie własnego kontenera: przy PDF może naraz istnieć niewidoczny drugi widok
  const $ = id => host.querySelector("#" + id);
  const status = (msg, err) => { const s = $("t3-status"); if (!s) return; s.textContent = msg || ""; s.hidden = !msg; s.classList.toggle("err", !!err); };
  const canvas = $("t3-cv");
  // osobne płótno do sprawdzenia: kontekst na właściwym tworzy three.js (z antyaliasingiem)
  if (!document.createElement("canvas").getContext("webgl2")) { status(t("t3d.noWebgl"), true); return; }
  status(t("t3d.loading"));
  if (!THREE) { THREE = await import(new URL("assets/vendor/three-0.187.0.min.js", document.baseURI).href); OrbitControls = THREE.OrbitControls; }
  if (!proj4.defs(PL1992)) proj4.defs(PL1992, "+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
  if (S.dead) return;
  const a = makeAoi(r, S.scope), plot = S.scope === "plot";
  // najpierw model z raportu (od razu), LiDAR z Workera dochodzi w tle: nowy obszar GUGiK liczy ~10 s (potem cache 30 dni)
  const el = await elevReport(r, a);
  const seeds = await waterMask(r, a);
  if (S.dead) return;
  S.r = r; S.a = a; S.E = el.E; S.src = el.src; S.floor = el.floor; S.seeds = seeds;
  let mn = Infinity, mx = -Infinity; for (const v of S.E) { if (v < mn) mn = v; if (v > mx) mx = v; }
  S.min = mn; S.max = mx; S.base = Math.floor(mn) - 1;
  const relief = mx - mn;

  // renderer, kamera, sterowanie
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  off.push(() => { renderer.setAnimationLoop(null); S.scene && S.scene.traverse(m => { if (m.geometry) m.geometry.dispose(); if (m.material) { for (const v of Object.values(m.material.uniforms || {})) if (v.value && v.value.isTexture) v.value.dispose(); m.material.dispose(); } }); renderer.dispose(); renderer.forceContextLoss(); });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(new THREE.Color((getComputedStyle(document.documentElement).getPropertyValue("--frame") || "#070A10").trim()));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, a.w * 0.0012, a.w * 15);
  let controls = null;
  if (o.embed) {     // przed OrbitControls, więc ten nasłuch rozstrzyga pierwszy
    const wheel = e => {
      const z = e.ctrlKey || e.metaKey; controls.enableZoom = z;
      if (!z) { const h = $("t3-hint"); h.textContent = t("t3d.wheelHint"); h.hidden = false; clearTimeout(S.hintT); S.hintT = setTimeout(() => { h.hidden = true; }, 1400); }
    };
    canvas.addEventListener("wheel", wheel, { capture: true });
  }
  controls = new OrbitControls(camera, canvas);
  if (o.embed) controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  off.push(() => controls.dispose());
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.07, maxPolarAngle: Math.PI * 0.47, minDistance: a.w * 0.06, maxDistance: a.w * 3.2, screenSpacePanning: false, autoRotateSpeed: 0.55, zoomToCursor: true });
  S.renderer = renderer; S.scene = scene; S.camera = camera; S.controls = controls;

  // geometria terenu (x na wschód, z na południe, y w górę; 1 jednostka = 1 m)
  // uv: ułamki siatki (maska wody, obrys działki); satelita z raportu przez uSatXf (w zbliżeniu to wycinek raportu)
  const pos = new Float32Array(VV * 3), uv = new Float32Array(VV * 2), uvPl = new Float32Array(VV * 2), nrm = new Float32Array(VV * 3);
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const k = j * V + i; pos[k * 3] = (i / M - 0.5) * a.w; pos[k * 3 + 2] = (j / M - 0.5) * a.h;
    uv[k * 2] = i / M; uv[k * 2 + 1] = 1 - j / M;
    const [x, y] = a.pl(i / M, j / M); uvPl[k * 2] = (x - a.bb[0]) / (a.bb[2] - a.bb[0]); uvPl[k * 2 + 1] = (y - a.bb[1]) / (a.bb[3] - a.bb[1]);
  }
  const idx = new Uint32Array(M * M * 6); let p = 0;
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) { const k = j * V + i; idx.set([k, k + V, k + 1, k + 1, k + V, k + V + 1], p); p += 6; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2)); geo.setAttribute("uvPl", new THREE.BufferAttribute(uvPl, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  // warstwice z lekko uogólnionej powierzchni (~2 komórki, ~16 m), jak na mapach topograficznych: szum LiDAR w płaskim
  // terenie (krawężniki, nasypy) nie rozbija ich na plamki; bryła i odczyt wysokości zostają z pełnych danych
  const elevC = new Float32Array(VV); geo.setAttribute("elevC", new THREE.BufferAttribute(elevC, 1));

  const css = getComputedStyle(document.documentElement);
  const col = (v, f) => new THREE.Color((css.getPropertyValue(v) || f).trim());
  const blank = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); blank.needsUpdate = true;
  const common = {
    uBase: { value: S.base }, uExag: { value: 1 }, uSpacing: { value: 10 }, uPulseOn: { value: REDUCED ? 0 : 1 }, uTime: { value: 0 },
    uMin: { value: mn }, uMax: { value: mx }, uLevel: { value: -1e4 }, uLine: { value: new THREE.Color(1, 1, 1) }, uPulse: { value: new THREE.Color("#D9F26B") },   // --accent ciemnego motywu (ramka 3D jest zawsze ciemna)
  };
  const tmat = new THREE.ShaderMaterial({
    uniforms: { ...common, uPhoto: { value: blank }, uSat: { value: blank }, uMask: { value: null }, uParcel: { value: parcelTexture(r, a) },
      uSatXf: { value: new THREE.Vector4(a.ru(0), 1 - a.rv(1), a.ru(1) - a.ru(0), a.rv(1) - a.rv(0)) }, uMode: { value: 0 }, uHave: { value: new THREE.Vector2(0, 0) }, uH: { value: HYPSO.map(c => new THREE.Color(c)) } },
    vertexShader: terrainVert, fragmentShader: terrainFrag,
  });
  S.terrain = new THREE.Mesh(geo, tmat);

  // ścianki bloku (4 boki od powierzchni do podstawy)
  const depth = Math.max(a.w * 0.005, relief * 0.12);
  const wpos = [], wn = [], widx = [];
  const sides = [[i => [i, 0], [0, 0, -1]], [i => [M, i], [1, 0, 0]], [i => [M - i, M], [0, 0, 1]], [i => [0, M - i], [-1, 0, 0]]];
  S.wallTop = [];
  for (const [f, n] of sides) {
    const start = wpos.length / 3;
    for (let s = 0; s <= M; s++) {
      const [i, j] = f(s), x = (i / M - 0.5) * a.w, z = (j / M - 0.5) * a.h;
      S.wallTop.push([wpos.length / 3, j * V + i]);
      wpos.push(x, 0, z, x, -depth, z); wn.push(...n, ...n);
    }
    for (let s = 0; s < M; s++) { const k = start + s * 2; widx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); }
  }
  const wgeo = new THREE.BufferGeometry();
  wgeo.setAttribute("position", new THREE.Float32BufferAttribute(wpos, 3)); wgeo.setAttribute("normal", new THREE.Float32BufferAttribute(wn, 3)); wgeo.setIndex(widx);
  S.walls = new THREE.Mesh(wgeo, new THREE.ShaderMaterial({ uniforms: { ...common, uWall: { value: col("--frame-line", "#1E2533").lerp(new THREE.Color("#5B6B84"), 0.35) } }, vertexShader: wallVert, fragmentShader: wallFrag, side: THREE.DoubleSide }));
  S.walls.material.uniforms.uBase = common.uBase;

  // woda: płaszczyzna na poziomie, widoczna tam, gdzie maska wypełnienia
  S.mask = new Uint8Array(VV);
  S.maskTex = new THREE.DataTexture(S.mask, V, V, THREE.RedFormat, THREE.UnsignedByteType);
  S.maskTex.unpackAlignment = 1;    // wiersz ma 513 bajtów
  S.maskTex.magFilter = S.maskTex.minFilter = THREE.LinearFilter; S.maskTex.needsUpdate = true;
  tmat.uniforms.uMask.value = S.maskTex;
  S.water = new THREE.Mesh(new THREE.PlaneGeometry(a.w, a.h).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({ uniforms: { uMask: { value: S.maskTex }, uWater: { value: new THREE.Color("#2F6FB3") }, uTime: common.uTime }, vertexShader: waterVert, fragmentShader: waterFrag, transparent: true, depthWrite: false }));
  S.water.visible = false;

  S.group = new THREE.Group(); S.group.add(S.terrain, S.walls, S.water); scene.add(S.group);

  // pinezka działki (poza grupą, żeby nie rozciągało jej przesadzenie)
  const pinMat = new THREE.MeshBasicMaterial({ color: col("--bad", "#C0342B") });
  S.pin = new THREE.Group();
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(a.w * 0.0018, a.w * 0.0018, 1, 8), pinMat); stem.position.y = 0.5;
  const head = new THREE.Mesh(new THREE.SphereGeometry(a.w * 0.0075, 20, 14), pinMat);
  S.pin.add(stem, head); S.pinStem = stem; S.pinHead = head; scene.add(S.pin);
  S.pinOff = !!(r.parcel && r.parcel.ring && r.parcel.ring.length > 2);   // działkę zaznacza obrys na terenie: pinezka zasłaniałaby widok
  S.pin.visible = !S.pinOff;
  S.pinIJ = [M / 2, M / 2];
  if (r.pin && !plot) S.pinIJ = [r.pin[0] * M, r.pin[1] * M];     // w zbliżeniu pinezka jest w środku okna

  // tekstury: zdjęcie lotnicze GUGiK (2180, CORS), zapasowo satelita z raportu
  const texLoader = new THREE.TextureLoader(); texLoader.setCrossOrigin("anonymous");
  const prep = tx => { tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = renderer.capabilities.getMaxAnisotropy(); return tx; };
  const satYear = (r.years && r.years.length ? r.years[r.years.length - 1].year : r.last);
  texLoader.load(asset(r, `rgb_${satYear}.jpg`), tx => { if (S.dead) return tx.dispose(); tmat.uniforms.uSat.value = prep(tx); tmat.uniforms.uHave.value.y = 1; S.dirty = true; });
  const ortho = `https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=Raster&STYLES=&SRS=EPSG:2180&BBOX=${a.bb.join(",")}&WIDTH=2048&HEIGHT=2048&FORMAT=image/jpeg`;
  // GUGiK co kilka zapytań oddaje jednolity biały/czarny obraz: sprawdzamy i ponawiamy raz
  const blankImg = img => { const d = pixels(img, 16, 16); let lo = 255, hi = 0; for (let k = 0; k < d.length; k += 4) { const v = d[k] + d[k + 1] + d[k + 2]; lo = Math.min(lo, v); hi = Math.max(hi, v); } return hi - lo < 12; };
  const photoFail = () => { if (S.dead) return; S.photo = "fail"; if (S.mode === 0) setMode(1); $("t3-mode-0").disabled = true; };
  const loadPhoto = tries => texLoader.load(ortho + (tries ? "&r=" + tries : ""), tx => {
    if (S.dead) return tx.dispose();
    if (blankImg(tx.image)) { tx.dispose(); return tries < 1 ? loadPhoto(tries + 1) : photoFail(); }
    tmat.uniforms.uPhoto.value = prep(tx); tmat.uniforms.uHave.value.x = 1; S.photo = "ok"; S.dirty = true;
  }, undefined, photoFail);
  loadPhoto(0);

  // ---------------------------------------------------------------- sterowanie
  const detail = $("t3-detail"), exag = $("t3-exag"), spacing = $("t3-spacing"), level = $("t3-level"), pulse = $("t3-pulse"), rot = $("t3-rotate");
  // domyślne: pełna szczegółowość, przesadzenie tak, by rzeźba miała ~200 m na 4 km, ~25 warstwic na całej wysokości
  detail.value = 100;
  exag.value = Math.min(10, Math.max(1, Math.round(a.w * 0.05 / Math.max(relief, a.w * 0.005) * 2) / 2));   // obszar 4 km: ~200 m rzeźby
  const si = SPACINGS.findIndex(s => s >= relief / (plot ? 15 : 25));   // w zbliżeniu rzadziej: płaskie miasto daje szum co 25 cm
  spacing.value = si < 0 ? SPACINGS.length - 1 : si;
  level.min = (mn - 0.5).toFixed(1); level.max = mx.toFixed(1); level.step = Math.max(0.1, relief / 600).toFixed(1); level.value = level.min;
  pulse.checked = S.keep.pulse ?? !REDUCED;

  const setMode = m => {
    if (m === 0 && S.photo === "fail") m = 1;
    S.mode = m; tmat.uniforms.uMode.value = m;
    common.uLine.value.set(m === 2 ? "#1E2533" : "#FFFFFF");   // na kolorach wysokości ciemne linie (także zastępczo, zanim dojdą zdjęcia: białe też widać)
    for (let k = 0; k < 3; k++) $(`t3-mode-${k}`).setAttribute("aria-pressed", String(k === m));
    S.dirty = true;
  };
  for (let k = 0; k < 3; k++) $(`t3-mode-${k}`).onclick = () => setMode(k);
  setMode(S.keep.mode ?? 0);
  if (o.api) {
    for (const k of ["area", "plot"]) { const b = $(`t3-scope-${k}`); b.setAttribute("aria-pressed", String(k === S.scope)); b.onclick = () => S.rescope(k); }
  }

  const applyDetail = () => {
    const d = +detail.value, sigma = Math.max(S.floor, (100 - d) / 100 * 14);
    S.H = sigma > 0.3 ? smooth(S.E, sigma) : S.E;
    const H = S.H, cell = a.w / M;
    for (let k = 0; k < VV; k++) pos[k * 3 + 1] = H[k] - S.base;
    const C = smooth(H, 2); for (let k = 0; k < VV; k++) elevC[k] = C[k] - S.base;
    geo.attributes.elevC.needsUpdate = true;
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const k = j * V + i;
      const dx = (H[j * V + Math.min(M, i + 1)] - H[j * V + Math.max(0, i - 1)]) / (cell * (i > 0 && i < M ? 2 : 1));
      const dz = (H[Math.min(M, j + 1) * V + i] - H[Math.max(0, j - 1) * V + i]) / (cell * (j > 0 && j < M ? 2 : 1));
      const l = Math.hypot(dx, 1, dz); nrm[k * 3] = -dx / l; nrm[k * 3 + 1] = 1 / l; nrm[k * 3 + 2] = -dz / l;
    }
    geo.attributes.position.needsUpdate = true; geo.attributes.normal.needsUpdate = true; geo.computeBoundingSphere();
    const wp = wgeo.attributes.position.array; for (const [v, k] of S.wallTop) wp[v * 3 + 1] = H[k] - S.base;
    wgeo.attributes.position.needsUpdate = true;
    $("t3-detail-v").textContent = sigma <= S.floor + 0.01 && d >= 99 ? (S.src === "lidar" ? t("t3d.detailFull") : t("t3d.detailReport")) : t("t3d.detailSmooth", { m: fmt(sigma * cell) });
    applyLevel(); placePin();
  };
  const applyExag = () => {
    S.group.scale.y = +exag.value; common.uExag.value = +exag.value;
    $("t3-exag-v").textContent = `×${fmt(+exag.value, +exag.value % 1 ? 1 : 0)}`;
    placePin(); S.dirty = true;
  };
  const applySpacing = () => {
    const s = SPACINGS[+spacing.value]; common.uSpacing.value = s;
    const dg = v => v % 1 ? (v * 2 % 1 ? 2 : 1) : 0;
    $("t3-spacing-v").textContent = t("t3d.spacingV", { s: fmt(s, dg(s)), m: fmt(s * 5, dg(s * 5)) });
    S.dirty = true;
  };
  let levelQueued = false;
  const applyLevel = () => {
    if (levelQueued) return; levelQueued = true;
    requestAnimationFrame(() => {
      levelQueued = false;
      const L = +level.value, on = L >= S.min;
      const share = on ? floodFill(S.H, L, S.seeds, S.mask) : 0;
      S.maskTex.needsUpdate = true;
      S.water.visible = on && share > 0; S.water.position.y = L - S.base + 0.05;
      common.uLevel.value = on ? L : -1e4;
      // przyciemnienie terenu tylko tam, gdzie faktycznie stoi woda (połączona), nie w suchych zagłębieniach
      $("t3-level-v").textContent = on ? t("t3d.levelV", { h: fmt(L, 1), p: fmt(share * 100, 1) }) : t("t3d.levelOff");
      S.dirty = true;
    });
  };
  const placePin = () => {
    const [fi, fj] = S.pinIJ, h = bilinear(S.H, V, V, fi, fj), e = +exag.value;
    const top = (h - S.base) * e, len = a.w * 0.045;
    S.pin.position.set((fi / M - 0.5) * a.w, top, (fj / M - 0.5) * a.h);
    S.pinStem.scale.y = len; S.pinStem.position.y = len / 2; S.pinHead.position.y = len;
    S.pinElev = h; S.dirty = true;
    if (S.houseUpdate) S.houseUpdate();
  };
  detail.oninput = applyDetail; exag.oninput = applyExag; spacing.oninput = applySpacing; level.oninput = applyLevel;
  pulse.onchange = () => { S.pulseOn = pulse.checked; common.uPulseOn.value = pulse.checked ? 1 : 0; S.dirty = true; };
  S.pulseOn = pulse.checked; common.uPulseOn.value = pulse.checked ? 1 : 0;

  // kamera: z południowego zachodu, ~35° nad horyzontem; obrót sam, gdy nikt nie dotyka (bez przy ograniczonym ruchu)
  const homePose = (k = 1) => {
    // odległość tak, by cały blok mieścił się w kadrze także na wąskim ekranie
    const tn = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // w kwadracie (mapa raportu) i na wąskim ekranie kamera wyżej, żeby płaski blok nie zostawiał pustego nieba i tła
    const el = Math.min(0.95, Math.max(0.6, 0.6 + (1.3 - camera.aspect) * 0.6));
    const d = k * Math.max(a.w * 0.6 / tn, a.w * 0.76 / (tn * camera.aspect));
    return { el, d, az: -0.75, ty: (S.pinElev - S.base) * +exag.value * 0.4 };
  };
  const orbitPos = (tg, az, el, d) => new THREE.Vector3(tg.x + Math.sin(az) * Math.cos(el) * d, tg.y + Math.sin(el) * d, tg.z + Math.cos(az) * Math.cos(el) * d);
  const resetView = (k = 1) => {
    flyStop();
    const P = homePose(k);
    controls.target.set(0, P.ty, 0); camera.position.copy(orbitPos(controls.target, P.az, P.el, P.d));
    controls.update(); S.dirty = true;
  };
  $("t3-reset").onclick = () => resetView();
  rot.checked = S.keep.rotate ?? !REDUCED; controls.autoRotate = rot.checked; S.rotateOn = rot.checked;
  rot.onchange = () => { S.rotateOn = rot.checked; controls.autoRotate = rot.checked && !F; };
  controls.addEventListener("start", () => { controls.autoRotate = false; clearTimeout(S.idle); });
  controls.addEventListener("end", () => { clearTimeout(S.idle); if (rot.checked) S.idle = setTimeout(() => { controls.autoRotate = rot.checked; }, 8000); });
  controls.addEventListener("change", () => {
    const tg = controls.target, hw = a.w / 2, hh = a.h / 2;       // środek obrotu nie wyjeżdża poza obszar
    tg.x = Math.min(hw, Math.max(-hw, tg.x)); tg.z = Math.min(hh, Math.max(-hh, tg.z));
    S.dirty = true;
  });
  // wysokość terenu (m n.p.m.) w punkcie sceny x, z; poza obszarem null
  const hAt = (x, z) => { const i = (x / a.w + 0.5) * M, j = (z / a.h + 0.5) * M; return i < 0 || j < 0 || i > M || j > M ? null : bilinear(S.H, V, V, i, j); };

  // przelot: pełne okrążenie z widoku ogólnego, zniżenie nad działkę i powrót (~26 s); każdy dotyk lub kółko go przerywa
  const flyBtn = $("t3-fly");
  let F = null;
  const ss = (e0, e1, x) => { x = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return x * x * (3 - 2 * x); };
  function flyStop() {
    if (!F) return; F = null; S.flying = false;
    controls.enabled = true; controls.update();
    flyBtn.setAttribute("aria-pressed", "false"); flyBtn.textContent = t("t3d.fly");
    clearTimeout(S.idle); if (rot.checked) S.idle = setTimeout(() => { controls.autoRotate = rot.checked; }, 8000);
  }
  const flyStart = () => {
    controls.autoRotate = false; clearTimeout(S.idle);
    F = { t: 0, dur: 26, fromP: camera.position.clone(), fromT: controls.target.clone(), home: homePose() };
    S.flying = true; controls.enabled = false;
    flyBtn.setAttribute("aria-pressed", "true"); flyBtn.textContent = t("t3d.flyStop");
  };
  flyBtn.onclick = () => (F ? flyStop() : flyStart());
  for (const ev of ["pointerdown", "wheel"]) canvas.addEventListener(ev, () => { if (F) flyStop(); }, { capture: true, passive: true });
  host.addEventListener("keydown", e => { if (e.key === "Escape" && F) flyStop(); });
  off.push(() => { F = null; });
  const flyStep = dt => {
    F.t += dt; const p = Math.min(1, F.t / F.dur), H = F.home;
    const near = ss(0.05, 0.4, p) * (1 - ss(0.72, 0.97, p));       // 0 = widok ogólny, 1 = nad działką
    const pin = S.pin.position, tg = new THREE.Vector3(pin.x * near, H.ty + (pin.y - H.ty) * near, pin.z * near);
    const pos = orbitPos(tg, H.az + 2 * Math.PI * ss(0, 1, p), H.el + (0.38 - H.el) * near, H.d * (1 - 0.72 * near));
    const g = hAt(pos.x, pos.z), floor = ((g == null ? S.min : g) - S.base) * +exag.value + a.w * 0.03;
    if (pos.y < floor) pos.y = floor;                                 // kamera nie wchodzi pod teren
    const w = ss(0, 0.08, p);                                          // płynne wejście z bieżącego widoku
    camera.position.copy(F.fromP).lerp(pos, w); controls.target.copy(F.fromT).lerp(tg, w); camera.lookAt(controls.target);
    if (p >= 1) flyStop();
  };

  // obraz do PDF: klatka w zadanym rozmiarze, bez pulsu (fala w losowej fazie wyglądałaby jak błąd), potem powrót do płótna
  S.snap = (w, h, reset) => {
    const pr = renderer.getPixelRatio(), cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!reset && cw && ch) h = Math.round(w * ch / cw);      // widok ustawiony przez użytkownika: ten sam kadr co na ekranie
    renderer.setPixelRatio(1); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (reset) resetView(0.74);          // w PDF kadr ciaśniej: bez sterowania nikt go nie przybliży
    const pu = common.uPulseOn.value; common.uPulseOn.value = 0;
    renderer.render(scene, camera);
    const url = canvas.toDataURL("image/jpeg", 0.88);
    common.uPulseOn.value = pu; renderer.setPixelRatio(pr);
    if (cw && ch) { renderer.setSize(cw, ch, false); camera.aspect = cw / ch; camera.updateProjectionMatrix(); }
    S.dirty = true;
    const sp = SPACINGS[+spacing.value];
    return { url, w, h, cap: t("t3d.cap", {
      area: plot ? `${PLOT} × ${PLOT} m` : "4 × 4 km",
      src: S.src === "lidar" ? t("t3d.capLidar", { m: fmt(a.w / M, 0) }) : t("t3d.capReport"),
      img: t(`t3d.mode${S.mode}`).toLowerCase(), e: fmt(+exag.value, +exag.value % 1 ? 1 : 0), s: fmt(sp, sp % 1 ? 2 : 0),
    }) + (S.house && S.house.on ? " " + t("t3d.house.cap", { w: fmt(S.house.w, S.house.w % 1 ? 1 : 0), d: fmt(S.house.d, S.house.d % 1 ? 1 : 0), h: fmt(S.house.h, S.house.h % 1 ? 1 : 0) }) : "") };
  };

  // wysokość pod kursorem: marsz promienia nad siatką wysokości (w układzie grupy, bez przesadzenia)
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let hoverQueued = null;
  canvas.addEventListener("pointermove", e => {
    hoverQueued = e;
  });
  canvas.addEventListener("pointerleave", () => { hoverQueued = null; $("t3-hover").textContent = ""; });
  const pickAt = e => {      // punkt terenu pod kursorem: { x, z, h } albo null
    const rc = canvas.getBoundingClientRect(); ndc.set((e.clientX - rc.left) / rc.width * 2 - 1, -(e.clientY - rc.top) / rc.height * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin.clone(), d = ray.ray.direction.clone(), ex = +exag.value;
    o.y = o.y / ex + S.base; d.y /= ex; d.normalize();
    const step = a.w / M;
    for (let s = 0; s < 6000; s++) {
      const x = o.x + d.x * s * step, y = o.y + d.y * s * step, z = o.z + d.z * s * step, h = hAt(x, z);
      if (h != null && y <= h) return { x, z, h };
      if (y < S.min - 50) break;
    }
    return null;
  };
  const hover = e => { const p = pickAt(e); $("t3-hover").textContent = p ? t("t3d.hover", { h: fmt(p.h, 1) }) : ""; };

  // ---------------------------------------------------------------- bryła domu (tylko zbliżenie działki)
  // prostopadłościan z dachem dwuspadowym w prawdziwych metrach; stoi na najwyższym punkcie terenu pod obrysem, pod spodem
  // cokół do najniższego (przy przesadzeniu pionowym cokół rośnie razem z terenem). Kliknięcie terenu przestawia bryłę.
  function house(pickAt) {
    $("t3-house").hidden = false;
    const [B0, B1, B2, B3] = r.bounds, N = r.px || 400, ring = r.parcel && r.parcel.ring && r.parcel.ring.length > 2
      ? r.parcel.ring.map(([x, y]) => [B0 + x * (B2 - B0) / N - a.x0 - a.w / 2, a.y1 - (B3 - y * (B3 - B1) / N) - a.h / 2]) : null;
    // domyślny obrót wzdłuż najdłuższego boku działki, środek w pinezce (albo w środku działki, gdy pinezka leży poza nią)
    let rot0 = 0, c0 = [S.pin.position.x, S.pin.position.z];
    if (ring) {
      let best = 0; for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l > best) { best = l; rot0 = Math.atan2(-(q[1] - p[1]), q[0] - p[0]); } }
      rot0 = ((rot0 * 180 / Math.PI) % 180 + 180) % 180;
      // środek ciężkości wielokąta (pinezka często leży na skraju działki albo na drodze obok)
      let A = 0, cx = 0, cz = 0;
      for (let k = 0; k < ring.length; k++) { const [x0, z0] = ring[k], [x1, z1] = ring[(k + 1) % ring.length], f = x0 * z1 - x1 * z0; A += f; cx += (x0 + x1) * f; cz += (z0 + z1) * f; }
      if (Math.abs(A) > 1e-6 && inPoly([cx / (3 * A), cz / (3 * A)], ring)) c0 = [cx / (3 * A), cz / (3 * A)];
    }
    const H = S.house = Object.assign({ on: false, w: 12, d: 10, h: 8.5, rot: Math.round(rot0), c: c0, sh: false, day: "0321", hr: 12 }, S.keep.house || {});
    const on = $("t3-h-on"), ctl = $("t3-h-ctl"), info = $("t3-h-v"), sl = { hw: "w", hd: "d", hh: "h", hr: "rot" };
    for (const [id, k] of Object.entries(sl)) $("t3-" + id).value = H[k];
    on.checked = H.on;
    const light = new THREE.DirectionalLight(0xffffff, 2.2); light.position.set(-0.6, 1, 0.35);
    scene.add(light, new THREE.AmbientLight(0xffffff, 1.1));
    const g = new THREE.Group(); g.visible = false; scene.add(g);
    const sg = new THREE.Group(); scene.add(sg);        // cień bryły (poza grupą domu: nie obraca się z nim)
    const mShade = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    off.push(() => { sg.traverse(m => m.geometry && m.geometry.dispose()); mShade.dispose(); });
    // kolory papieru i atramentu z palety strony (ramka 3D jest ciemna, więc jasne ściany)
    const mWall = new THREE.MeshLambertMaterial({ color: col("--bg", "#EDE9DF") }), mRoof = new THREE.MeshLambertMaterial({ color: new THREE.Color("#8C4A33") }),
      mBase = new THREE.MeshLambertMaterial({ color: new THREE.Color("#6B665C") }), mEdge = new THREE.LineBasicMaterial({ color: col("--frame-base", "#0D1210") });
    off.push(() => { g.traverse(m => m.geometry && m.geometry.dispose()); [mWall, mRoof, mBase, mEdge].forEach(m => m.dispose()); });
    const corners = () => { const f = H.rot * Math.PI / 180, cs = Math.cos(f), sn = Math.sin(f);
      return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const lx = u * H.w / 2, lz = v * H.d / 2; return [H.c[0] + lx * cs + lz * sn, H.c[1] - lx * sn + lz * cs]; }); };
    const update = () => {
      for (const [id, k] of Object.entries(sl)) $("t3-" + id + "-v").textContent = k === "rot" ? `${fmt(H.rot)}°` : `${fmt(H[k], H[k] % 1 ? 1 : 0)} m`;
      ctl.hidden = !H.on; g.visible = H.on; S.pin.visible = !H.on && !S.pinOff;
      g.traverse(m => m.geometry && m.geometry.dispose()); g.clear();
      sg.traverse(m => m.geometry && m.geometry.dispose()); sg.clear();
      $("t3-h-shc").hidden = !H.sh; $("t3-h-sh").checked = H.sh;
      $("t3-hs-v").textContent = `${Math.floor(H.hr)}:${String(Math.round(H.hr % 1 * 60)).padStart(2, "0")}`;
      for (const b of $("t3-h-shc").querySelectorAll("[data-hday]")) b.setAttribute("aria-pressed", String(b.dataset.hday === H.day));
      if (!H.on) { info.textContent = ""; S.dirty = true; return; }
      // teren pod obrysem: siatka 9 × 9 punktów
      const C = corners(); let lo = Infinity, hi = -Infinity;
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
        const u = i / 8, v = j / 8, x = (C[0][0] * (1 - u) + C[1][0] * u) * (1 - v) + (C[3][0] * (1 - u) + C[2][0] * u) * v, z = (C[0][1] * (1 - u) + C[1][1] * u) * (1 - v) + (C[3][1] * (1 - u) + C[2][1] * u) * v;
        const h = hAt(x, z); if (h != null) { lo = Math.min(lo, h); hi = Math.max(hi, h); } }
      if (lo === Infinity) lo = hi = S.pinElev;
      const e = +exag.value, y0 = (lo - S.base) * e, y1 = (hi - S.base) * e + 0.3;     // cokół 30 cm nad najwyższym punktem
      const eave = Math.min(H.h - 1, Math.max(2.8, H.h * 0.58)), ridgeX = H.w >= H.d;   // kalenica wzdłuż dłuższego boku
      const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); g.add(m, new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), mEdge)); return m; };
      add(new THREE.BoxGeometry(H.w + 0.2, y1 - y0, H.d + 0.2).translate(0, (y0 + y1) / 2, 0), mBase);
      add(new THREE.BoxGeometry(H.w, eave, H.d).translate(0, y1 + eave / 2, 0), mWall);
      const L = (ridgeX ? H.w : H.d) / 2 + 0.4, Wd = (ridgeX ? H.d : H.w) / 2 + 0.5, top = y1 + H.h, bot = y1 + eave - 0.15;
      // pryzmat dachu: oś kalenicy wzdłuż lokalnego x, potem obrót o 90°, gdy dłuższy jest bok d
      const P = [[-L, bot, -Wd], [L, bot, -Wd], [L, top, 0], [-L, top, 0], [-L, bot, Wd], [L, bot, Wd]];
      const T = [[0, 1, 2], [0, 2, 3], [4, 3, 2], [4, 2, 5], [0, 3, 4], [1, 5, 2], [0, 4, 5], [0, 5, 1]];
      const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.Float32BufferAttribute(T.flat().flatMap(i => P[i]), 3)); rg.computeVertexNormals();
      if (!ridgeX) rg.rotateY(Math.PI / 2);
      add(rg, mRoof).material.side = THREE.DoubleSide;
      g.position.set(H.c[0], 0, H.c[1]); g.rotation.y = H.rot * Math.PI / 180;
      // opis: powierzchnia zabudowy, wysokość, różnica terenu i odległość od granicy działki (§ 12 warunków technicznych)
      const parts = [t("t3d.house.v", { a: fmt(H.w * H.d), h: fmt(H.h, H.h % 1 ? 1 : 0), dh: fmt(hi - lo, 1) })];
      let cls = "";
      if (!ring) parts.push(t("t3d.house.noParcel"));
      else {
        const outside = C.some(p => !inPoly(p, ring)) || ring.some(p => inPoly(p, C));
        let dmin = Infinity;
        for (let k = 0; k < 4; k++) for (let m = 0; m < ring.length; m++) dmin = Math.min(dmin, segDist(C[k], C[(k + 1) % 4], ring[m], ring[(m + 1) % ring.length]));
        if (outside) { parts.push(t("t3d.house.out")); cls = "bad"; }
        else { const k = dmin >= 4 ? "ok4" : dmin >= 3 ? "ok3" : "near"; cls = dmin >= 4 ? "good" : dmin >= 3 ? "warn" : "bad"; parts.push(t("t3d.house." + k, { d: fmt(dmin, 1) })); }
        H.dist = outside ? 0 : dmin; H.out = outside;
      }
      H.area = H.w * H.d; H.dh = hi - lo;
      // cień bryły w wybranym dniu i godzinie (czas polski): rzut wierzchołków wzdłuż promieni Słońca na płaszczyznę podłogi,
      // otoczka wypukła, potem siatka co ~0,4 m „położona” na terenie. Na stoku to przybliżenie (bez wydłużenia w dół stoku).
      H.shLen = null; light.position.set(-0.6, 1, 0.35);
      if (H.sh) {
        const sun = sunAt(r.lat, r.lon, H.day, H.hr);
        if (sun.h < Math.PI / 180) { parts.push(t("t3d.hsh.night")); }
        else {
          const f = H.rot * Math.PI / 180, cs = Math.cos(f), sn = Math.sin(f), w2 = (x, z) => [H.c[0] + x * cs + z * sn, H.c[1] - x * sn + z * cs];
          const sx = Math.sin(sun.az), sz = -Math.cos(sun.az), k = 1 / Math.tan(sun.h);     // kierunek do Słońca w płaszczyźnie (x wschód, z południe)
          light.position.set(sx * Math.cos(sun.h), Math.sin(sun.h), sz * Math.cos(sun.h));
          const pts = C.slice(), up = [];
          C.forEach(p => up.push([p, eave]));
          (ridgeX ? [[-H.w / 2, 0], [H.w / 2, 0]] : [[0, -H.d / 2], [0, H.d / 2]]).forEach(([x, z]) => up.push([w2(x, z), H.h]));
          for (const [p, z] of up) pts.push([p[0] - sx * z * k, p[1] - sz * z * k]);
          const hull = convexHull(pts);
          // wachlarz trójkątów od środka otoczki, każdy podzielony na drobne trójkąty (krawędź cienia dokładna, wnętrze leży na terenie)
          let cx = 0, cz = 0; hull.forEach(([x, z]) => { cx += x; cz += z; }); cx /= hull.length; cz /= hull.length;
          const vp = [], vi = [], put = (x, z) => { const hh = hAt(x, z); vp.push(x, ((hh == null ? lo : hh) - S.base) * e + 0.12, z); return vp.length / 3 - 1; };
          for (let q = 0; q < hull.length; q++) {
            const [ax, az] = hull[q], [bx, bz] = hull[(q + 1) % hull.length];
            const n = Math.min(60, Math.max(1, Math.ceil(Math.max(Math.hypot(ax - cx, az - cz), Math.hypot(bx - cx, bz - cz), Math.hypot(bx - ax, bz - az)) / 0.6)));
            const row = [];       // row[i][j]: punkt c + (i·(a − c) + j·(b − c)) / n, i + j ≤ n
            for (let i = 0; i <= n; i++) { row.push([]); for (let j = 0; j <= n - i; j++) row[i].push(put(cx + (i * (ax - cx) + j * (bx - cx)) / n, cz + (i * (az - cz) + j * (bz - cz)) / n)); }
            for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
              vi.push(row[i][j], row[i + 1][j], row[i][j + 1]);
              if (j < n - i - 1) vi.push(row[i + 1][j], row[i + 1][j + 1], row[i][j + 1]);
            }
          }
          if (vi.length) { const sgeo = new THREE.BufferGeometry(); sgeo.setAttribute("position", new THREE.Float32BufferAttribute(vp, 3)); sgeo.setIndex(vi); sg.add(new THREE.Mesh(sgeo, mShade)); }
          H.shLen = H.h * k;
          parts.push(t("t3d.hsh.v", { d: t("t3d.hday." + H.day), t: $("t3-hs-v").textContent, h: fmt(sun.h * 180 / Math.PI), l: fmt(H.shLen, H.shLen < 10 ? 1 : 0) }));
        }
      }
      info.textContent = parts.join(" "); info.dataset.st = cls;
      S.dirty = true;
    };
    S.houseUpdate = update;
    // po włączeniu kamera podjeżdża do bryły (w kadrze 512 m dom 12 m to kilkanaście pikseli)
    const frame = () => {
      flyStop(); controls.autoRotate = false; clearTimeout(S.idle);
      const tg = new THREE.Vector3(H.c[0], g.children.length ? new THREE.Box3().setFromObject(g).getCenter(new THREE.Vector3()).y : S.pin.position.y, H.c[1]);
      const dir = camera.position.clone().sub(controls.target).normalize(), dist = Math.max(55, Math.max(H.w, H.d, H.h) * 4.5);
      controls.target.copy(tg); camera.position.copy(tg).addScaledVector(dir, dist); controls.update(); S.dirty = true;
    };
    S.houseFrame = frame;
    on.onchange = () => { H.on = on.checked; update(); if (H.on) frame(); };
    for (const [id, k] of Object.entries(sl)) $("t3-" + id).oninput = e => { H[k] = +e.target.value; update(); };
    $("t3-hs").value = H.hr;
    $("t3-h-sh").onchange = e => { H.sh = e.target.checked; update(); };
    $("t3-hs").oninput = e => { H.hr = +e.target.value; update(); };
    $("t3-h-shc").addEventListener("click", e => { const b = e.target.closest("[data-hday]"); if (b) { H.day = b.dataset.hday; update(); } });
    // kliknięcie terenu (bez przeciągania) przestawia bryłę
    let down = null;
    canvas.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY, performance.now()]; });
    canvas.addEventListener("pointerup", e => {
      if (!H.on || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || performance.now() - down[2] > 500) return;
      const p = pickAt(e); if (!p) return;
      const lim = Math.max(H.w, H.d) / 2; H.c = [Math.min(a.w / 2 - lim, Math.max(-a.w / 2 + lim, p.x)), Math.min(a.h / 2 - lim, Math.max(-a.h / 2 + lim, p.z))]; update();
    });
    update();
  }

  // rozmiar i pętla (rysujemy klatkę tylko, gdy coś się zmienia albo trwa animacja; karta w tle nie rysuje)
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); S.dirty = true;
  };
  const ro = new ResizeObserver(resize); ro.observe(canvas); off.push(() => ro.disconnect());
  // poza ekranem (przewinięty raport) nie rysujemy wcale
  const io = new IntersectionObserver(es => { S.visible = es[es.length - 1].isIntersecting; S.dirty = true; }); io.observe(canvas); off.push(() => io.disconnect());
  let last = performance.now();
  renderer.setAnimationLoop(now => {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!S.visible) return;
    const animating = common.uPulseOn.value > 0 || (S.water.visible && !REDUCED);
    if (animating) { common.uTime.value += dt; S.dirty = true; }
    if (F) { flyStep(dt); S.dirty = true; } else if (controls.update(dt)) S.dirty = true;
    if (hoverQueued) { hover(hoverQueued); hoverQueued = null; }
    if (S.dirty) { renderer.render(scene, camera); S.dirty = false; }
  });

  // podpisy źródeł i legenda
  const srcNote = () => { $("t3-src").textContent = t(S.src === "lidar" ? (plot ? "t3d.srcLidarPlot" : "t3d.srcLidar") : S.lidar === "wait" ? (plot ? "t3d.srcLoadingPlot" : "t3d.srcLoading") : plot ? "t3d.srcPlotFail" : "t3d.srcReport"); };
  srcNote();
  applyDetail(); applyExag(); applySpacing(); resize(); resetView();
  if (plot && o.api) house(pickAt);
  status("");
  host.dataset.ready = "1";
  if (o.api) elevLidar(a).then(l => {
    if (S.dead) return;
    const waterOn = +level.value >= S.min;      // stan sprzed podmiany (wyłączona woda = suwak poniżej minimum terenu)
    S.E = l.E; S.src = "lidar"; S.floor = l.floor;
    let lo = Infinity, hi = -Infinity; for (const v of S.E) { if (v < lo) lo = v; if (v > hi) hi = v; }
    S.min = lo; S.max = hi; common.uMin.value = lo; common.uMax.value = hi;   // podstawa bloku i domyślne suwaki zostają
    level.min = (lo - 0.5).toFixed(1); level.max = hi.toFixed(1); if (!waterOn) level.value = level.min;
    S.lidar = "ok"; applyDetail(); srcNote(); host.dataset.lidar = "1";
  }, e => { if (!S.dead) { console.warn("LiDAR:", e.message); S.lidar = "fail"; S.src = "report"; srcNote(); } });
  window.LS_T3D = S;   // do testów
}

// ---------------------------------------------------------------- zamówienie z wyprzedzeniem
// Worker pobiera LiDAR obu zakresów widoku 3D (okolica i zbliżenie działki) do cache, zanim ktoś kliknie „3D”:
// nowy obszar GUGiK liczy ~5–15 s. Te same bbox i px co w elevLidar, więc klucze cache się zgadzają. Tylko z API.
// surowy NMT zbliżenia działki (to samo okno i ten sam klucz cache co widok 3D i warmTerrain): dla analizy spadków w app.js
export async function plotDem(r) {
  if (!window.proj4 || !r || !r.bounds || !r.epsg) throw new Error("no proj4");
  if (!proj4.defs(PL1992)) proj4.defs(PL1992, "+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
  if (!window.GeoTIFF) await loadScript("assets/vendor/geotiff-2.1.3.js");
  const a = makeAoi(r, "plot"), res = await fetch(`api/nmt?bbox=${a.bb.join(",")}&px=${nmtPx(a)}`);
  if (!res.ok) throw new Error("nmt " + res.status);
  const img = await (await GeoTIFF.fromArrayBuffer(await res.arrayBuffer())).getImage();
  const [raw] = await img.readRasters(), w = img.getWidth(), h = img.getHeight(), bb = img.getBoundingBox();
  const z = new Float32Array(w * h); for (let k = 0; k < w * h; k++) { const v = raw[k]; z[k] = v !== 0 && v > -100 && v < 3000 ? v : NaN; }   // 0 = brak danych GUGiK
  return { z, w, h, bb };
}

export function warmTerrain(r) {
  if (!window.proj4 || !r || !r.bounds || !r.epsg) return;
  if (!proj4.defs(PL1992)) proj4.defs(PL1992, "+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
  for (const scope of ["area"]) {   // zbliżenie działki pobiera już analiza spadków w raporcie (plotDem), z tym samym kluczem cache
    const a = makeAoi(r, scope);
    fetch(`api/nmt?bbox=${a.bb.join(",")}&px=${nmtPx(a)}&warm=1`).catch(() => {});
  }
}

// ---------------------------------------------------------------- osobna strona teren3d.html?id=<demo>
export async function page() {
  const DICT = window.LS_I18N;
  const LANG = (() => {
    const q = new URLSearchParams(location.search).get("lang"); if (q && DICT[q]) { try { localStorage.setItem("landsight.lang", q); } catch (e) { /* tryb prywatny */ } return q; }
    try { const v = localStorage.getItem("landsight.lang"); if (v && DICT[v]) return v; } catch (e) { /* tryb prywatny */ }
    return (navigator.language || "pl").toLowerCase().startsWith("pl") ? "pl" : "en";
  })();
  const tt = (key, vars) => { const v = DICT[LANG][key] ?? DICT.pl[key] ?? key; return typeof v === "function" ? v(vars || {}) : String(v).replace(/\{(\w+)\}/g, (_, k) => vars && vars[k] != null ? vars[k] : ""); };
  const ff = (v, d = 0) => Number(v).toLocaleString(tt("meta.locale"), { minimumFractionDigits: d, maximumFractionDigits: d });
  t = tt; fmt = ff;
  document.documentElement.lang = LANG; translate(document);
  const id = new URLSearchParams(location.search).get("id") || "szczyrk", host = $("t3-host");
  if (!DEMOS.includes(id)) { host.innerHTML = `<p class="t3-status err">${tt("t3d.badId")}</p>`; return; }
  const sel = $("t3-loc");
  for (const d of DEMOS) sel.add(new Option(tt(`loc.${d}.name`), d, false, d === id));
  sel.onchange = () => { const u = new URL(location.href); u.searchParams.set("id", sel.value); location.href = u.href; };
  $("t3-back").href = `./?lang=${LANG}#${id}`;
  for (const a of document.querySelectorAll("#t3-lang [data-lang]")) {
    const u = new URL(location.href); u.searchParams.set("lang", a.dataset.lang); a.href = u.href;
    a.setAttribute("aria-current", String(a.dataset.lang === LANG));
    a.onclick = () => { try { localStorage.setItem("landsight.lang", a.dataset.lang); } catch (e) {} };
  }
  $("t3-title").textContent = tt(`loc.${id}.name`);
  const r = await (await fetch(`data/${id}/report.json`)).json(); r.id = id;
  const ctl = mount(host, r, { t: tt, fmt: ff, api: !!(window.LS_CONFIG || {}).api });
  await ctl.ready; if (host.dataset.ready) document.body.dataset.ready = "1";
}
