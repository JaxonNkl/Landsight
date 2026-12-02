// Landsight Worker: strona (statyczne pliki z _site/) + API przed serwerem obliczeniowym.
//
//   GET  /api/health              stan serwera obliczeniowego
//   GET  /api/geocode?q=&lang=    wyszukiwanie adresu / działki (cache 7 dni)
//   POST /api/report {lat,lon,label}  zwraca gotowy raport z R2 albo zleca obliczenie (limit dzienny na IP)
//   GET  /api/job/:id?key=        postęp obliczenia; po zakończeniu zapisuje raport w R2
//   GET  /api/report/:key         gotowy raport (JSON z warstwami)
//
// Zmienne: SPACE_URL, DAILY_LIMIT; sekret: API_KEY; R2: REPORTS.

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
const KEY_RE = /^\d{5,6}_\d{5,6}$/;
const keyOf = (lat, lon) => `${Math.round(lat * 1e4)}_${Math.round(lon * 1e4)}`;
const inPoland = (lat, lon) => lat >= 49.0 && lat <= 54.9 && lon >= 14.1 && lon <= 24.2;

async function space(env, path, init = {}) {
  const headers = { "content-type": "application/json", ...(init.headers || {}) };
  if (env.API_KEY) headers["x-landsight-key"] = env.API_KEY;
  return fetch(env.SPACE_URL.replace(/\/$/, "") + path, { ...init, headers });
}

async function storeBundle(env, jobId, key) {
  const b = await space(env, `/jobs/${jobId}/bundle`);
  if (!b.ok) return false;
  await env.REPORTS.put(`reports/${key}.json`, await b.arrayBuffer(), { httpMetadata: { contentType: "application/json" } });
  return true;
}

async function ipBucket(req) {
  const ip = req.headers.get("cf-connecting-ip") || "0.0.0.0";
  const day = new Date().toISOString().slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}|${ip}`));
  const h = [...new Uint8Array(digest)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
  return `ratelimit/${day}/${h}`;                       // przechowujemy tylko skrót IP, nie sam adres
}

async function handleApi(req, env, url) {
  const p = url.pathname;

  if (p === "/api/health") {
    try { const r = await space(env, "/health"); return json({ ok: true, compute: r.ok ? await r.json() : null }); }
    catch { return json({ ok: true, compute: null }); }
  }

  if (p === "/api/geocode" && req.method === "GET") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 200), lang = url.searchParams.get("lang") === "en" ? "en" : "pl";
    if (q.length < 3) return json([]);
    const cacheKey = new Request(`https://cache.landsight/geocode?lang=${lang}&q=${encodeURIComponent(q.toLowerCase())}`);
    const hit = await caches.default.match(cacheKey);
    if (hit) return hit;
    const r = await space(env, `/geocode?lang=${lang}&q=${encodeURIComponent(q)}`);
    if (!r.ok) return json({ error: "geocoder_unavailable" }, 502);
    const res = json(await r.json(), 200, { "cache-control": "public, max-age=604800" });
    await caches.default.put(cacheKey, res.clone());
    return res;
  }

  if (p === "/api/report" && req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
    const lat = Number(body.lat), lon = Number(body.lon), label = String(body.label || "").slice(0, 160);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: "bad_request" }, 400);
    if (!inPoland(lat, lon)) return json({ error: "outside_poland" }, 422);
    const key = keyOf(lat, lon);
    if (await env.REPORTS.head(`reports/${key}.json`)) return json({ status: "done", key });

    const bucket = await ipBucket(req), limit = Number(env.DAILY_LIMIT || 5);
    const used = Number((await (await env.REPORTS.get(bucket))?.text()) || 0);
    if (used >= limit) return json({ error: "rate_limited", limit }, 429);

    let r;
    try { r = await space(env, "/jobs", { method: "POST", body: JSON.stringify({ lat, lon, label }) }); }
    catch { return json({ error: "waking" }, 503); }        // serwer nieosiągalny: traktujemy jak uśpiony
    const isJson = (r.headers.get("content-type") || "").includes("json");
    if (!isJson) return json({ error: "waking" }, 503);        // Space uśpiony lub w trakcie startu (strona HTML z HF)
    if (r.status === 503) return json({ error: "queue_full" }, 503);
    if (!r.ok) return json({ error: "compute_unavailable" }, 502);
    const job = await r.json();
    if (job.status === "done") {                       // serwer ma ten raport w pamięci: zapisujemy go od razu
      if (await storeBundle(env, job.id, key)) return json({ status: "done", key });
      return json({ error: "compute_unavailable" }, 502);
    }
    await env.REPORTS.put(bucket, String(used + 1));
    return json({ status: job.status, job: job.id, key, position: job.position, stage: job.stage, pct: job.pct });
  }

  let m = p.match(/^\/api\/job\/([a-f0-9]{12})$/);
  if (m && req.method === "GET") {
    const key = url.searchParams.get("key") || "";
    if (!KEY_RE.test(key)) return json({ error: "bad_request" }, 400);
    if (await env.REPORTS.head(`reports/${key}.json`)) return json({ status: "done", key });
    const r = await space(env, `/jobs/${m[1]}`);
    if (r.status === 404) return json({ error: "job_lost" }, 404);   // serwer obliczeniowy zrestartował się
    if (!r.ok) return json({ error: "compute_unavailable" }, 502);
    const job = await r.json();
    if (job.key !== key) return json({ error: "bad_request" }, 400);
    if (job.status === "done") {
      if (!(await storeBundle(env, m[1], key))) return json({ error: "compute_unavailable" }, 502);
      return json({ status: "done", key });
    }
    return json({ status: job.status, key, stage: job.stage, pct: job.pct, position: job.position, error: job.error });
  }

  m = p.match(/^\/api\/report\/(\d{5,6}_\d{5,6})$/);
  if (m && req.method === "GET") {
    const obj = await env.REPORTS.get(`reports/${m[1]}.json`);
    if (!obj) return json({ error: "not_found" }, 404);
    return new Response(obj.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=86400", etag: obj.httpEtag } });
  }

  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(req, env, url); }
      catch (e) { console.error(e); return json({ error: "internal" }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
};
