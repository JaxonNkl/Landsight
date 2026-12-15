// Landsight Worker: strona (statyczne pliki z _site/) + mały pośrednik dla silnika w przeglądarce.
//
// Raporty liczy przeglądarka użytkownika (site/assets/engine.worker.js). Worker robi tylko to, czego
// przeglądarka nie może sama:
//   GET  /api/health             test, czy wersja z API jest dostępna
//   GET  /api/geocode?q=&lang=   adres (OpenStreetMap Nominatim) albo działka: identyfikator lub obręb + numer (ULDK GUGiK), cache 7 dni
//   GET  /api/reverse?lat=&lon=  nazwa miejsca dla raportu otwartego z linku
//   GET  /api/mpzp?lat=&lon=     plan miejscowy w punkcie (zbiorcza usługa KIMPZP GUGiK), cache 7 dni
//   GET  /api/proxy?u=<url>      odczyt fragmentów (Range) z archiwów bez CORS: ESA WorldCover, Copernicus DEM
//   POST /api/stac               zapasowy dostęp do katalogu scen Earth Search (gdy przeglądarka nie dojdzie wprost)
//   GET  /api/ortho?bbox=&px=[&t=rok]  ortofotomapa GUGiK (t: archiwalna, stan na koniec roku) z cache na brzegu (przeglądarka bez API pobiera ją wprost z GUGiK)
//   GET  /api/nmt?bbox=&px=      model terenu LiDAR (GUGiK NMT, EPSG:2180, GeoTIFF float32) z cache na brzegu
//   POST /api/share              udostępnienie raportu (gzip) w KV na 90 dni → {id}; GET /api/share/<id> zwraca go
//   GET  /api/nmpt?x=&y=         model pokrycia terenu (GUGiK NMPT, budynki i drzewa) 400 × 400 m co 2 m, ESRI ASCII, do nasłonecznienia
//   GET  /api/osm?lat=&lon=      OpenStreetMap z Overpass: linie energetyczne, usługi i przystanki, obszary chronione; cache 30 dni
//   GET  /api/osm?kind=road&lat=&lon=&r=  drogi w promieniu r (100–600 m) do oceny dojazdu; cache 30 dni
//   GET  /api/tiles/z/x/y.png    nazwy ulic (CARTO, dane OSM); wymaga sekretu CARTO_KEY, inaczej 404 i warstwa się ukrywa

const UA = "Landsight/0.5 (open-source portfolio project; github.com/JaxonNkl/Landsight)";
// sentinel-cogs: zapasowa droga silnika w przeglądarce, gdy telefon nie łączy się z AWS wprost (bez cache brzegu: pliki pasm mają ~100 MB)
const PROXY_HOSTS = new Set(["esa-worldcover.s3.eu-central-1.amazonaws.com", "copernicus-dem-30m.s3.amazonaws.com", "sentinel-cogs.s3.us-west-2.amazonaws.com"]);
const KIUT_LAYERS = new Set(["przewod_wodociagowy", "przewod_kanalizacyjny", "przewod_gazowy", "przewod_elektroenergetyczny", "przewod_telekomunikacyjny", "przewod_cieplowniczy"]);
const TERYT = /^\d{6}_\d\.\d{4}(\.[\w/]+)*\.[\w/]+$/;
// zapytanie Overpass o okolicę punktu: to samo wysyła przeglądarka (site/assets/app.js, osmQuery), Worker jest zapasowy
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];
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
// drogi przy działce (dojazd): to samo wysyła przeglądarka (site/assets/app.js, roadQuery)
const RD_TYPES = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|road|pedestrian|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link";
const roadQuery = (lat, lon, rad) => `[out:json][timeout:20];way(around:${rad},${(+lat).toFixed(5)},${(+lon).toFixed(5)})["highway"~"^(${RD_TYPES})$"]["service"!~"^(parking_aisle|drive-through)$"];out tags geom;`;
const SHARE_MAX = 12e6;   // udostępniony raport (gzip) najwyżej 12 MB; limit wartości KV to 25 MiB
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

// ---------- miejscowe plany zagospodarowania (MPZP) ----------
// zbiorcza usługa GUGiK (KIMPZP) przekazuje zapytania do WMS-ów gmin; każda gmina odpowiada w innym formacie,
// więc czytamy tabele HTML ogólnie (wiersze nagłówek→wartości albo pary klucz–wartość) i wybieramy pola po nazwach
const KIMPZP = "https://mapy.geoportal.gov.pl/wss/ext/KrajowaIntegracjaMiejscowychPlanowZagospodarowaniaPrzestrzennego";
function htmlRecords(html) {
  // rekord = tabela par klucz–wartość (pierwsza komórka <th> albo kończy się dwukropkiem; wiersze z samym linkiem
  // dają klucz = tekst linku) albo wiersze tabeli z nagłówkiem (`_tab`, np. „Zmiany tekstowe”: to nie są plany w punkcie)
  const ent = { nbsp: " ", amp: "&", quot: '"', lt: "<", gt: ">", apos: "'" };
  const txt = t => t.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|[a-z]+);/gi, (m, e) => e[0] === "#" ? String.fromCharCode(+e.slice(1)) : (ent[e.toLowerCase()] ?? m)).replace(/\s+/g, " ").trim();
  const clean = t => txt(t.replace(/<a [^>]*href=(["'])([^"']+)\1[^>]*>[\s\S]*?<\/a>/gi, " $2 "));
  const recs = [];
  for (const tb of html.replace(/<!--[\s\S]*?-->/g, "").split(/<table/i).slice(1)) {
    const rows = [...tb.matchAll(/<tr[^>]*>([\s\S]*?)(?=<tr|<\/table|$)/gi)].map(m => [...m[1].matchAll(/<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map(c => ({ h: c[1].toLowerCase() === "th", v: clean(c[2]), raw: c[2] }))).filter(r => r.length);
    if (!rows.length) continue;
    const kv = rows.filter(r => r.length === 2 && (r[0].h || /:$/.test(r[0].v)));
    if (kv.length >= 2 && rows.every(r => r.length <= 2)) {
      const o = {};
      for (const r of rows) {
        if (r.length === 2) { o[r[0].v.replace(/:$/, "").trim()] = r[1].v; continue; }
        const a = r[0].raw.match(/<a [^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
        if (a && txt(a[3])) o[txt(a[3])] = a[2]; else if (!o._title) o._title = r[0].v;
      }
      recs.push(o); continue;
    }
    if (rows.every(r => r.length === 2 && r[0].h)) { const o = {}; for (const r of rows) o[r[0].v] = r[1].v; recs.push(o); continue; }
    const head = rows[0].map(c => c.v);
    for (const r of rows.slice(1)) if (r.length === head.length) { const o = { _tab: true }; head.forEach((k, i) => { o[k] = r[i].v; }); recs.push(o); }
  }
  return recs;
}
const pickField = (o, re, url = false) => {
  for (const [k, v] of Object.entries(o || {})) {
    if (!re.test(k.trim()) || !v || /^(null|brak|-)$/i.test(v)) continue;
    if (url) { const m = v.match(/https?:\/\/\S+/); if (m) return m[0]; continue; }
    return v.slice(0, 400);
  }
  return "";
};
const normDate = v => {                         // gminy podają daty jako 2010-03-31, 08.11.2017 albo 5/30/13, 12:00 AM
  let m = v.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  m = v.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/); if (m) return `${m[1].padStart(2, "0")}.${m[2].padStart(2, "0")}.${m[3]}`;
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (m) return `${m[2].padStart(2, "0")}.${m[1].padStart(2, "0")}.${m[3].length === 2 ? "20" + m[3] : m[3]}`;
  return v;
};
const FROM = /obowiazujeod|obowiązuje od|wazny_od|data obowiązywania|data wejścia w życie/i, ADOPT = /data uchwał|data uchwal/i;
// EPSG:2180 (PUWG 1992) z WGS84: odwzorowanie poprzeczne Merkatora na elipsoidzie GRS80 (szeregi Snydera, błąd < 1 cm w Polsce)
function to2180(lat, lon) {
  const a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9993, d = Math.PI / 180;
  const p = lat * d, sp = Math.sin(p), cp = Math.cos(p), N = a / Math.sqrt(1 - e2 * sp * sp), T = Math.tan(p) ** 2, C = ep2 * cp * cp, A = (lon - 19) * d * cp;
  const e4 = e2 * e2, e6 = e4 * e2;
  const M = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p) - (35 * e6 / 3072) * Math.sin(6 * p));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120);
  const y = k0 * (M + N * Math.tan(p) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return [500000 + x, y - 5300000];
}
// Rejestr Urbanistyczny (od 2026 r.): plany miejscowe w formacie APP. Niekompletny (gminy dopiero wgrywają plany), ale ma plany,
// których gmina nie udostępnia w KIMPZP (np. Wrocław), i plany w opracowaniu. WFS 2.0, GML 3.2, BBOX północ, wschód,
// dopasowanie po obwiedni, więc punkt sprawdzamy w wielokątach (parzysta liczba przecięć po wszystkich pierścieniach)
const RU_MPZP = "https://rejestr-urbanistyczny.gov.pl/uslugi-sieciowe/app-mpzp/wfs";
async function ruMpzp(lat, lon) {
  const [E, N] = to2180(lat, lon), r = 2;
  const q = `SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=app-mpzp:AktPlanowaniaPrzestrzennego&COUNT=30` +
    `&BBOX=${(N - r).toFixed(1)},${(E - r).toFixed(1)},${(N + r).toFixed(1)},${(E + r).toFixed(1)},urn:ogc:def:crs:EPSG::2180`;
  const res = await fetch(`${RU_MPZP}?${q}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error("ru " + res.status);
  const xml = await res.text(), out = [];
  for (const m of xml.matchAll(/<app-mpzp:AktPlanowaniaPrzestrzennego[\s\S]*?<\/app-mpzp:AktPlanowaniaPrzestrzennego>/g)) {
    const f = m[0]; let inside = false;
    for (const pl of f.matchAll(/<gml:posList[^>]*>([^<]+)</g)) {
      const v = pl[1].trim().split(/\s+/).map(Number);
      for (let i = 0, j = v.length - 2; i < v.length; j = i, i += 2) {
        const [n1, e1, n2, e2] = [v[i], v[i + 1], v[j], v[j + 1]];
        if ((n1 > N) !== (n2 > N) && E < e1 + (N - n1) * (e2 - e1) / (n2 - n1)) inside = !inside;
      }
    }
    if (!inside) continue;
    const tag = k => { const t = f.match(new RegExp(`<app-mpzp:${k}>([^<]*)<`)); return t ? t[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim() : ""; };
    const st = (f.match(/<app-mpzp:status [^>]*xlink:href="[^"]*\/(\w+)"/) || [])[1] || "";
    const u = (f.match(/<app-mpzp:dokumentUchwalajacy [^>]*xlink:href="[^"]*\/uchwala_([^"/]+)"/i) || [])[1] || "";
    out.push({ name: tag("tytul").slice(0, 400), resolution: u.replace(/_/g, "/"), on: st === "legalForce", draft: st === "elaboration" || st === "adoption" });
  }
  return out;
}
async function kimpzp(layer, x, y) {
  const r = 40, q = `SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=${layer}&QUERY_LAYERS=${layer}&STYLES=&CRS=EPSG:3857` +
    `&BBOX=${x - r},${y - r},${x + r},${y + r}&WIDTH=81&HEIGHT=81&I=40&J=40&INFO_FORMAT=text/html&FEATURE_COUNT=5&FORMAT=image/png`;
  const res = await fetch(`${KIMPZP}?${q}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
  const html = new TextDecoder("utf-8").decode(await res.arrayBuffer());
  const text = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { recs: htmlRecords(html), text, noService: /brak serwisu/i.test(text), none: /brak wyniku/i.test(text), err: /ServiceException|WMS server error/i.test(html) };
}
async function mpzp(lat, lon) {
  const x = lon * 20037508.34 / 180, y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137;
  const [z, g, ru] = await Promise.all([kimpzp("wektor-str", x, y).catch(() => null), kimpzp("plany_granice", x, y).catch(() => null), ruMpzp(lat, lon).catch(() => null)]);
  const zones = [], seen = new Set();
  for (const o of (z && z.recs) || []) {
    const symbol = pickField(o, /^(oznaczenie|symbol|oznaczenie terenu|oznaczenie_terenu|symbol_terenu|symbol terenu|przeznaczenie)$/i);
    const desc = pickField(o, /opis|nazwa przeznaczenia|funkcj|przeznaczenie terenu|kategoria/i);
    if (!symbol && !desc) continue;
    const k = symbol + "|" + desc; if (seen.has(k)) continue; seen.add(k); zones.push({ symbol, desc });
  }
  // w punkcie bywa kilka planów (np. stary plan i nowszy, który go zastąpił na części obszaru): obowiązuje najnowszy;
  // tabele „Zmiany tekstowe” (`_tab`) to historia uchwał, nie plany w tym miejscu
  const P = /^(nazwa planu|nazwa mpzp|tytul|tytuł|name|nazwa)$/i;
  const recs = [...((g && g.recs) || []), ...((z && z.recs) || [])].filter(o => pickField(o, P));
  const live = recs.filter(o => !o._tab && !pickField(o, /^(utracił moc|utracil moc|utracil_moc)$/i));
  const day = o => { const m = normDate(pickField(o, FROM) || pickField(o, ADOPT)).match(/(\d{2})\.(\d{2})\.(\d{4})/); return m ? m[3] + m[2] + m[1] : ""; };
  const pool = (live.length ? live : recs).map((o, i) => ({ o, i, d: day(o) })).sort((a, b) => b.d.localeCompare(a.d) || a.i - b.i);
  const plans = [], seen2 = new Set();
  for (const { o } of pool) {
    const p = {
      name: pickField(o, P),
      resolution: pickField(o, /^(uchwała|uchwala|uchwalenie|nr uchwały|numer uchwały|numer uchwaly)$/i).replace(/^https?:\/\/\S+$/, ""),
      date: normDate(pickField(o, ADOPT) || pickField(o, FROM)),
      from: normDate(pickField(o, FROM)),
      level: pickField(o, /poziom informatyzacji/i),
      text: pickField(o, /treść uchwały|tresc|tekst uchwał|^www$|dokumentuchwalajacy|uchwał|uchwal|dokument/i, true),
      drawing: pickField(o, /rysunek/i, true),
      legend: pickField(o, /^legenda$/i, true),
      bip: pickField(o, /strona bip|^bip$/i, true),
    };
    const k = p.name + "|" + p.resolution; if (seen2.has(k)) continue; seen2.add(k); plans.push(p);
  }
  let plan = plans[0] || null, source = "KIMPZP GUGiK";
  const reg = ru || [], on = reg.filter(p => p.on), drafts = reg.filter(p => p.draft).map(p => ({ name: p.name, resolution: p.resolution })).slice(0, 3);
  if (!plan && on.length) { plan = { name: on[0].name, resolution: on[0].resolution, date: "", from: "", source: "ru" }; source = "Rejestr Urbanistyczny"; }
  // brak w Rejestrze Urbanistycznym niczego nie dowodzi (rejestr jest niepełny), więc o „none” decyduje KIMPZP
  let status = zones.length || plan ? "ok" : [z, g].some(v => v && v.noService) ? "no_service" : [z, g].some(v => v && v.none) ? "none" : "unavailable";
  // część gmin (np. Warszawa) rysuje plany w GetMap, ale na GetFeatureInfo odpowiada „brak wyniku”: wtedy nie twierdzimy,
  // że planu nie ma. Pusty przezroczysty PNG 600 × 600 px ma ~1,5 kB, rysunek planu w oknie 300 m wyraźnie więcej
  if (status === "none") {
    const r = 150, q = `SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=raster,wektor-str&STYLES=&CRS=EPSG:3857` +
      `&BBOX=${x - r},${y - r},${x + r},${y + r}&WIDTH=600&HEIGHT=600&FORMAT=image/png&TRANSPARENT=TRUE`;
    try {
      const res = await fetch(`${KIMPZP}?${q}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
      if (res.ok && /image\/png/.test(res.headers.get("content-type") || "") && (await res.arrayBuffer()).byteLength > 2500) status = "drawn";
    } catch (e) { /* zostaje „none” */ }
  }
  return { status, plan, others: plans.slice(1, 4).map(p => ({ name: p.name, resolution: p.resolution, date: p.date })), drafts, zones: zones.slice(0, 4), source };
}


// ---------------------------------------------------------------- trwały cache wolnych i zawodnych źródeł
// Cache brzegu (caches.default) jest osobny w każdej serwerowni Cloudflare i bywa czyszczony, a GUGiK liczy nowy wycinek
// NMPT nawet ponad 90 s, serwery powiatów (KIUT) i gmin (KIMPZP) często nie odpowiadają. Druga, globalna warstwa:
// - R2 (wiązanie CACHE, kubeł „landsight-cache” z regułą usuwania po 35 dniach), gdy konto ma włączone R2: darmowy limit
//   1 mln zapisów i 10 GB miesięcznie, więc trzymamy wszystko (NMT, NMPT, KIUT, plan miejscowy);
// - inaczej KV (wiązanie REPORTS, klucze „c:…”): darmowy plan ma 1000 zapisów na dobę dla całego konta (też dla
//   udostępnień), więc tylko NMT i NMPT i najwyżej 500 zapisów cache na dobę (licznik w cache brzegu, na serwerownię).
// Wpis ma czas zapisu (t): świeży zwracamy od razu, starszy tylko wtedy, gdy źródło nie odpowie („ostatnia dobra kopia”).
const KV_CACHE_DAILY = 500, DUR_MAX = 20 * 1024 * 1024;
const durKey = key => new URL(key.url).pathname.slice(5) + new URL(key.url).search;   // „/api/nmt?…” → „nmt?…”
const KEEP = ["content-type", "cache-control", "x-kiut-host", "access-control-expose-headers"];
async function durGet(key, env, kv) {
  try {
    if (env.CACHE) {
      const o = await env.CACHE.get(durKey(key)); if (!o) return null;
      const m = o.customMetadata || {};
      return { buf: await o.arrayBuffer(), h: m.h ? JSON.parse(m.h) : {}, t: +m.t || 0 };
    }
    if (kv && env.REPORTS) {
      const v = await env.REPORTS.getWithMetadata("c:" + durKey(key), { type: "arrayBuffer" }); if (!v || !v.value) return null;
      const m = v.metadata || {};
      return { buf: v.value, h: m.h || {}, t: +m.t || 0 };
    }
  } catch (e) { /* chwilowy błąd magazynu: jak brak wpisu */ }
  return null;
}
async function durPut(key, buf, headers, env, kv, ttl) {
  if (buf.byteLength > DUR_MAX) return;
  const h = {}; for (const k of KEEP) { const v = headers.get(k); if (v) h[k] = v; }
  try {
    if (env.CACHE) { await env.CACHE.put(durKey(key), buf, { customMetadata: { h: JSON.stringify(h), t: String(Date.now()) } }); return; }
    if (!kv || !env.REPORTS) return;
    const day = new Date().toISOString().slice(0, 10), ck = new Request(`https://cache.landsight/kvw?d=${day}`);
    const seen = await caches.default.match(ck), n = seen ? +(await seen.text()) || 0 : 0;
    if (n >= KV_CACHE_DAILY) return;
    await env.REPORTS.put("c:" + durKey(key), buf, { expirationTtl: ttl, metadata: { h, t: Date.now() } });
    await caches.default.put(ck, new Response(String(n + 1), { headers: { "cache-control": "public, max-age=90000" } }));
  } catch (e) { /* limit zapisów albo chwilowy błąd: zostaje cache brzegu */ }
}
// odczyt bez sprawdzania wieku (NMT i NMPT się nie starzeją w ciągu 30 dni)
async function cacheGet(key, env, ctx) {
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const d = await durGet(key, env, true);
  if (!d) return null;
  const res = new Response(d.buf, { headers: d.h });
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}
function cachePut(key, buf, headers, env, ctx, ttl, kv = true) {
  ctx.waitUntil(caches.default.put(key, new Response(buf, { headers })));
  ctx.waitUntil(durPut(key, buf, headers, env, kv, ttl));
}
// źródła, które się zmieniają (sieci GESUT, plany miejscowe): świeże przez o.fresh s, ostatnia dobra kopia do o.keep s.
// produce() → { buf, headers } albo { error: Response }; bez dobrej kopii zwracamy błąd źródła.
async function cached(key, env, ctx, o, produce) {
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const d = await durGet(key, env, o.kv);
  if (d && Date.now() - (d.t || 0) < o.fresh * 1000) { const res = new Response(d.buf, { headers: d.h }); ctx.waitUntil(caches.default.put(key, res.clone())); return res; }
  const p = await produce();
  if (p.buf) { cachePut(key, p.buf, p.headers, env, ctx, o.keep, o.kv); return new Response(p.buf, { headers: p.headers }); }
  if (d && Date.now() - (d.t || 0) < o.keep * 1000) {
    const h = new Headers(d.h); h.set("cache-control", "no-store"); h.set("x-stale", String(Math.round((Date.now() - d.t) / 86400000)));
    h.set("access-control-expose-headers", [h.get("access-control-expose-headers"), "x-stale"].filter(Boolean).join(", "));
    return new Response(d.buf, { headers: h });
  }
  return p.error;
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

  if (p === "/api/mpzp" && req.method === "GET") {
    const lat = Number(url.searchParams.get("lat")), lon = Number(url.searchParams.get("lon"));
    if (!(lat > 48.9 && lat < 55 && lon > 14 && lon < 24.2)) return json({ error: "bad_request" }, 400);
    const key = new Request(`https://cache.landsight/api/mpzp?v=2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`);
    // serwery gmin często nie odpowiadają: świeże 7 dni, potem ostatnia dobra odpowiedź do 35 dni, gdy gmina milczy (tylko z R2)
    return cached(key, env, ctx, { fresh: 7 * 86400, keep: 35 * 86400, kv: false }, async () => {
      const out = await mpzp(lat, lon);
      if (out.status === "unavailable") return { error: json(out, 200, { "cache-control": "no-store" }) };
      return { buf: new TextEncoder().encode(JSON.stringify(out)).buffer, headers: new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=604800" }) };
    });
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
    const s2 = target.hostname.startsWith("sentinel-cogs.");
    const r = await fetch(target.toString(), s2 ? { method: req.method, headers } : { method: req.method, headers, cf: { cacheEverything: true, cacheTtl: 2592000 } });
    const out = new Headers();
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) { const v = r.headers.get(h); if (v) out.set(h, v); }
    out.set("cache-control", "public, max-age=2592000");
    return new Response(r.body, { status: r.status, headers: out });
  }

  // diagnostyka błędów silnika w przeglądarce (bez współrzędnych i adresu): rodzaj błędu, etap, przeglądarka;
  // KV z wygaśnięciem po 14 dniach, najwyżej 5 wpisów na IP i 60 na dobę (darmowe KV: 1000 zapisów dziennie na konto)
  if (p === "/api/diag" && req.method === "POST") {
    if (!env.REPORTS) return json({ ok: false }, 501);
    const day = new Date().toISOString().slice(0, 10), ip = req.headers.get("cf-connecting-ip") || "?";
    const rk = new Request(`${url.origin}/rl/diag/${encodeURIComponent(ip)}/${day}`), gk = new Request(`${url.origin}/rl/diag/all/${day}`);
    const cnt = async k => { const h = await caches.default.match(k); return h ? +(await h.text()) || 0 : 0; };
    const [n, g] = await Promise.all([cnt(rk), cnt(gk)]);
    if (n >= 5 || g >= 60) return json({ ok: false }, 429);
    let d; try { d = JSON.parse((await req.text()).slice(0, 2000)); } catch { return json({ ok: false }, 400); }
    const str = (v, m) => String(v == null ? "" : v).replace(/[<>"'`]/g, "").slice(0, m);
    const rec = { t: Date.now(), code: str(d.code, 20), detail: str(d.detail, 200), stage: str(d.stage, 12), pct: +d.pct || 0, mb: +d.mb || 0,
      via: !!d.via, fails: +d.fails || 0, retry: !!d.retry, mem: +d.mem || 0, ua: str(req.headers.get("user-agent"), 180), colo: str(req.cf && req.cf.colo, 5), cc: str(req.cf && req.cf.country, 2) };
    await env.REPORTS.put(`diag:${day}:${crypto.randomUUID().slice(0, 8)}`, "", { expirationTtl: 14 * 86400, metadata: rec });
    const hd = { headers: { "cache-control": "public, max-age=86400" } };
    ctx.waitUntil(Promise.all([caches.default.put(rk, new Response(String(n + 1), hd)), caches.default.put(gk, new Response(String(g + 1), hd))]));
    return json({ ok: true });
  }
  if (p === "/api/diag" && req.method === "GET") {
    if (!env.REPORTS) return json({ items: [] }, 501);
    const l = await env.REPORTS.list({ prefix: "diag:", limit: 200 });
    return json({ items: l.keys.map(k => k.metadata).filter(Boolean).sort((a, b) => b.t - a.t) }, 200, { "cache-control": "no-store" });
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
    const yr = url.searchParams.get("t") || "";   // archiwalna ortofotomapa: stan na koniec roku (usługa StandardResolutionTime)
    if (bbox.length !== 4 || bbox.some(v => !Number.isFinite(v)) || ![96, 256, 512, 1024, 2048, 4096].includes(px) || bbox[2] - bbox[0] > 20000 || bbox[3] - bbox[1] > 20000 || (yr && !/^(199[5-9]|20[0-4]\d)$/.test(yr))) return json({ error: "bad_request" }, 400);
    const u = `https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution${yr ? "Time" : ""}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=&CRS=EPSG:3857` +
      `&BBOX=${bbox.map(v => v.toFixed(1)).join(",")}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg` + (yr ? `&TIME=${yr}-12-31T00:00:00Z` : "");
    const key = new Request(`${url.origin}/api/ortho?bbox=${bbox.map(v => v.toFixed(1)).join(",")}&px=${px}&v=2` + (yr ? `&t=${yr}` : ""));
    const hit = await caches.default.match(key);
    if (hit) return hit;
    // GUGiK co kilka zapytań oddaje jednolity biały/czarny obraz (~0,03 B/px zamiast ~0,17; przy 96 px nagłówek JPEG to ~0,8 kB): ponawiamy, a pustego nie zapisujemy
    let buf = null;
    for (let i = 0, n = px <= 96 ? 2 : 4; i < n; i++) {   // miniatury roczników: lata bez zdjęć są naprawdę puste, więc krócej
      const r = await fetch(u, { headers: { "user-agent": UA } }).catch(() => null);
      if (!r || !r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) continue;
      buf = await r.arrayBuffer();
      if (buf.byteLength > px * px * 0.06 + 800) break;
    }
    if (!buf) return json({ error: "ortho_unavailable" }, 502);
    const ok = buf.byteLength > px * px * 0.06 + 800;
    const res = new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": ok ? "public, max-age=2592000" : "no-store" } });
    if (ok) ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  // numeryczny model terenu z LiDAR (GUGiK NMT, WCS bez CORS): fragment w EPSG:2180 jako GeoTIFF float32, cache 30 dni
  if (p === "/api/nmt" && req.method === "GET") {
    const bb = (url.searchParams.get("bbox") || "").split(",").map(Number), px = Number(url.searchParams.get("px"));
    if (bb.length !== 4 || bb.some(v => !Number.isFinite(v)) || !(px >= 100 && px <= 1300) || bb[2] - bb[0] > 10000 || bb[3] - bb[1] > 10000 || bb[2] <= bb[0] || bb[3] <= bb[1]) return json({ error: "bad_request" }, 400);
    const r4 = bb.map(v => Math.round(v));
    const key = new Request(`${url.origin}/api/nmt?bbox=${r4.join(",")}&px=${px}`);
    const get = async () => {
      const hit = await cacheGet(key, env, ctx);
      if (hit) return hit;
      const u = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModelFormatTIFF?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage" +
        `&COVERAGEID=DTM_PL-KRON86-NH_TIFF&FORMAT=image/tiff&SUBSET=x(${r4[0]},${r4[2]})&SUBSET=y(${r4[1]},${r4[3]})&SCALESIZE=x(${px}),y(${px})` +
        "&GEOTIFF:COMPRESSION=Deflate";   // TIFF skompresowany u źródła: ~2,7× mniej (1,48 → 0,54 MB dla 607 px), wartości te same co do bitu; Cloudflare nie kompresuje image/tiff
      let r = null; try { r = await fetch(u, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(90000) }); } catch (e) { r = null; }
      if (!r || !r.ok || !(r.headers.get("content-type") || "").includes("tiff")) return json({ error: "nmt_unavailable" }, 502);
      const buf = await r.arrayBuffer();
      const res = new Response(buf, { headers: { "content-type": "image/tiff", "cache-control": "public, max-age=2592000" } });
      cachePut(key, buf, res.headers, env, ctx, 30 * 86400);
      return res;
    };
    // warm=1: przeglądarka zamawia model z wyprzedzeniem (widok 3D raportu), odpowiedź od razu, pobieranie i zapis w tle
    if (url.searchParams.get("warm")) { ctx.waitUntil(get().then(x => x.body && x.body.cancel())); return new Response(null, { status: 202 }); }
    return get();
  }


  // numeryczny model pokrycia terenu (GUGiK NMPT: budynki i drzewa) do nasłonecznienia: okno 400 × 400 m co 2 m wokół punktu
  // w EPSG:2180. Wartości wysokości daje tylko format tekstowy ESRI ASCII (TIFF z tej usługi to 8-bitowy obraz), bez CORS.
  // GUGiK liczy wycinek od ~15 s do ponad 90 s (centrum Krakowa, 2026-12; mniejsze wycinki nie są wyraźnie szybsze), więc
  // odpowiedź zaczyna się od razu i co 10 s dostaje pusty wiersz (połączenie nie wygasa po drodze), a dane idą na końcu.
  // Parser (sunParse) zaczyna od „ncols”, więc puste wiersze mu nie przeszkadzają; błąd = treść bez „ncols”.
  // Do cache (30 dni) trafia tylko pełna odpowiedź zakończona znacznikiem końca części multipart.
  if (p === "/api/nmpt" && req.method === "GET") {
    const x = Math.round(Number(url.searchParams.get("x")) / 2) * 2, y = Math.round(Number(url.searchParams.get("y")) / 2) * 2;
    if (!(x > 140000 && x < 900000 && y > 120000 && y < 800000)) return json({ error: "bad_request" }, 400);
    const key = new Request(`${url.origin}/api/nmpt?x=${x}&y=${y}`);
    const hit = await cacheGet(key, env, ctx);
    if (hit) return hit;
    const u = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMPT/GRID1/WCS/DigitalSurfaceModel?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage" +
      `&COVERAGEID=DSM_PL-EVRF2007-NH&FORMAT=image/x-aaigrid&SUBSET=x(${x - 200},${x + 200})&SUBSET=y(${y - 200},${y + 200})&SCALESIZE=x(200),y(200)`;
    const { readable, writable } = new TransformStream(), w = writable.getWriter(), enc = new TextEncoder();
    const work = (async () => {
      const ka = setInterval(() => { w.write(enc.encode("\n")).catch(() => {}); }, 10000);
      const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 140000);
      let body = null, why = "";
      try {
        const r = await fetch(u, { headers: { "user-agent": UA }, signal: ac.signal });
        if (!r.ok || !(r.headers.get("content-type") || "").includes("multipart")) why = "status " + r.status;
        else { body = await r.text(); if (!body.trimEnd().endsWith("--wcs--")) { body = null; why = "truncated"; } }
      } catch (e) { why = e.name === "AbortError" ? "timeout" : "fetch"; }
      clearTimeout(tm); clearInterval(ka);
      try {
        if (body) {
          await w.write(enc.encode(body));
          const hd = new Headers({ "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=2592000" });
          await caches.default.put(key, new Response(body, { headers: hd }));
          await durPut(key, new TextEncoder().encode(body).buffer, hd, env, true, 30 * 86400);
        } else await w.write(enc.encode(`nmpt_unavailable ${why}\n`));
        await w.close();
      } catch (e) { /* klient się rozłączył; pełna odpowiedź i tak jest już w cache */ }
    })();
    ctx.waitUntil(work);
    return new Response(readable, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }

  // uzbrojenie terenu (KIUT GUGiK): GetMap jednej sieci w EPSG:2180 przy pinezce. KIUT przekierowuje do serwera powiatu,
  // który często nie ma CORS, więc idziemy za przekierowaniami tutaj. Sieci rysują się tylko w skali ≤ 1:1000, stąd mały wycinek.
  // OpenStreetMap (Overpass API): jedno zapytanie na raport, wynik w cache brzegu na 30 dni (dane okolicy zmieniają się wolno)
  if (p === "/api/osm" && req.method === "GET") {
    const lat = Number(url.searchParams.get("lat")), lon = Number(url.searchParams.get("lon")), road = url.searchParams.get("kind") === "road";
    if (!(lat >= 48.9 && lat <= 55 && lon >= 14 && lon <= 24.3)) return json({ error: "bad_request" }, 400);
    // drogi przy działce: promień 100–600 m co 50 m (zapytanie budujemy sami, nie przyjmujemy go od klienta)
    const rad = Math.min(600, Math.max(100, Math.round((Number(url.searchParams.get("r")) || 200) / 50) * 50));
    const la = road ? lat.toFixed(5) : lat.toFixed(4), lo = road ? lon.toFixed(5) : lon.toFixed(4);
    const key = new Request(road ? `${url.origin}/api/osm?kind=road&lat=${la}&lon=${lo}&r=${rad}` : `${url.origin}/api/osm?v=3&lat=${la}&lon=${lo}`);
    const hit = await caches.default.match(key);
    if (hit) return hit;
    const q = road ? roadQuery(la, lo, rad) : osmQuery(lat, lon);
    // główny serwer Overpass bywa niedostępny z sieci Cloudflare: kolejne publiczne instancje, każda z własnym limitem czasu
    let j = null, why = "";
    for (const host of OVERPASS) {
      try {
        const r = await fetch(host, { method: "POST", headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q), signal: AbortSignal.timeout(9000) });
        if (!r.ok) { why += `${new URL(host).host} ${r.status}; `; continue; }
        const x = await r.json().catch(() => null);
        if (x && Array.isArray(x.elements) && !(x.remark && /runtime error|timed out/i.test(x.remark))) { j = x; break; }
        why += `${new URL(host).host} bad; `;
      } catch (e) { why += `${new URL(host).host} ${String(e).slice(0, 30)}; `; }
    }
    if (!j) return json({ error: "osm_unavailable", reason: why }, 502);
    const res = new Response(JSON.stringify({ t: j.osm3s && j.osm3s.timestamp_osm_base, elements: j.elements }),
      { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=2592000" } });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  if (p === "/api/kiut" && req.method === "GET") {
    const bb = (url.searchParams.get("bbox") || "").split(",").map(Number), px = Number(url.searchParams.get("px")), layer = url.searchParams.get("layer");
    if (!KIUT_LAYERS.has(layer) || bb.length !== 4 || bb.some(v => !Number.isFinite(v)) || !(px >= 200 && px <= 1600) || bb[2] <= bb[0] || bb[3] <= bb[1] ||
      bb[2] - bb[0] > 500 || bb[3] - bb[1] > 500 || bb[0] < 140000 || bb[2] > 900000 || bb[1] < 120000 || bb[3] > 800000) return json({ error: "bad_request" }, 400);
    const r4 = bb.map(v => Math.round(v));
    const key = new Request(`${url.origin}/api/kiut?v=1&layer=${layer}&bbox=${r4.join(",")}&px=${px}`);
    // sieci zmieniają się rzadko: świeże 7 dni, a gdy serwer powiatu nie odpowiada, ostatnia dobra kopia do 35 dni (tylko z R2)
    return cached(key, env, ctx, { fresh: 7 * 86400, keep: 35 * 86400, kv: false }, async () => {
    const u = "https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap" +
      `&LAYERS=${layer}&STYLES=&SRS=EPSG:2180&BBOX=${r4.join(",")}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/png&TRANSPARENT=TRUE`;
    // przekierowania po kolei, żeby znać serwer powiatu (do komunikatu i diagnostyki)
    let r, at = u, host = "integracja.gugik.gov.pl";
    const t0 = Date.now();
    try {
      for (let hop = 0, retry = 1; hop < 7; hop++) {
        r = await fetch(at, { headers: { "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(Math.max(2000, 25000 - (Date.now() - t0))) });
        // serwery powiatów bywają chwilowo przeciążone (522/503 z sieci Cloudflare): jedna ponowna próba, jeśli starczy czasu
        if ([502, 503, 504, 520, 521, 522, 523, 524].includes(r.status) && retry-- > 0 && Date.now() - t0 < 12000) { await new Promise(f => setTimeout(f, 800)); continue; }
        const loc = r.status >= 300 && r.status < 400 && r.headers.get("location");
        if (!loc) break;
        at = new URL(loc, at).toString(); host = new URL(at).hostname;
        if (!at.startsWith("https://") && !at.startsWith("http://")) break;
      }
    } catch (e) { return { error: json({ error: "kiut_unavailable", host, reason: e.name === "TimeoutError" ? "timeout" : "fetch" }, 502, { "cache-control": "no-store" }) }; }
    const ct = r.headers.get("content-type") || "";
    if (!r.ok || !ct.startsWith("image/")) {
      const txt = ct.startsWith("image/") ? "" : (await r.text()).replace(/\s+/g, " ").slice(0, 200);
      return { error: json({ error: "kiut_unavailable", host, status: r.status, reason: txt }, 502, { "cache-control": "no-store" }) };
    }
    return { buf: await r.arrayBuffer(), headers: new Headers({ "content-type": ct, "cache-control": "public, max-age=604800", "x-kiut-host": host, "access-control-expose-headers": "x-kiut-host" }) };
    });
  }

  if (p === "/api/stac" && req.method === "POST") {
    const body = await req.text();
    if (body.length > 20000) return json({ error: "bad_request" }, 400);
    const r = await fetch("https://earth-search.aws.element84.com/v1/search", { method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body });
    return new Response(r.body, { status: r.status, headers: { "content-type": "application/geo+json", "cache-control": "no-store" } });
  }

  // udostępnione raporty (KV REPORTS): przeglądarka wysyła raport skompresowany gzipem, klucz = 16 bajtów SHA-256 treści (base64url),
  // więc link pokazuje dokładnie to, co policzył nadawca, i nie da się podmienić raportu pod cudzym linkiem ani pod adresem.
  // Wygasa po 90 dniach. Treść sprawdza przeglądarka odbiorcy (cleanShared w app.js); tu tylko rozmiar, nagłówek gzip i limit na IP.
  if (p === "/api/share" && req.method === "POST") {
    if (!env.REPORTS) return json({ error: "share_unavailable" }, 501);
    if (+(req.headers.get("content-length") || 0) > SHARE_MAX) return json({ error: "too_large" }, 413);
    const ip = req.headers.get("cf-connecting-ip") || "?", rk = new Request(`${url.origin}/rl/share/${encodeURIComponent(ip)}/${new Date().toISOString().slice(0, 10)}`);
    const seen = await caches.default.match(rk), n = seen ? +(await seen.text()) || 0 : 0;
    if (n >= 30) return json({ error: "rate_limited" }, 429);
    const buf = await req.arrayBuffer(), u8 = new Uint8Array(buf);
    if (buf.byteLength > SHARE_MAX) return json({ error: "too_large" }, 413);
    if (buf.byteLength < 200) return json({ error: "bad_request" }, 400);
    if (u8[0] !== 0x1f || u8[1] !== 0x8b) return json({ error: "bad_request" }, 400);
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", buf)).slice(0, 16);
    const id = btoa(String.fromCharCode(...h)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const have = await env.REPORTS.get(id, { type: "stream" });
    if (have) await have.cancel(); else await env.REPORTS.put(id, buf, { expirationTtl: 90 * 86400 });
    ctx.waitUntil(caches.default.put(rk, new Response(String(n + 1), { headers: { "cache-control": "public, max-age=86400" } })));
    return json({ id });
  }
  const sm = /^\/api\/share\/([A-Za-z0-9_-]{22})$/.exec(p);
  if (sm && req.method === "GET") {
    if (!env.REPORTS) return json({ error: "share_unavailable" }, 501);
    const key = new Request(`${url.origin}/api/share/${sm[1]}`), hit = await caches.default.match(key);
    if (hit) return hit;
    const v = await env.REPORTS.get(sm[1], { type: "arrayBuffer" });
    if (!v) return json({ error: "not_found" }, 404);
    const res = new Response(v, { headers: { "content-type": "application/octet-stream", "cache-control": "public, max-age=86400" } });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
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
