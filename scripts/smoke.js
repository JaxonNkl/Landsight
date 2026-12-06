// Test dymny: otwiera każdą podstronę w PL i EN, zbiera błędy JS i robi zrzuty.
// Użycie: node scripts/smoke.js [url-bazowy] [katalog-na-zrzuty]
const { chromium } = require("playwright");
const base = process.argv[2] || "http://localhost:8000/";
const out = process.argv[3] || "";
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
(async () => {
  const b = await chromium.launch(); const errs = [];
  for (const lang of ["pl", "en"]) for (const [name, hash, w] of [["start", "#start", 1360], ["demo", "#nysa", 1360], ["faq", "#pytania", 1360], ["mobile", "#krakow", 400]]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } });
    // zewnętrzne kafelki etykiet podmieniamy na pusty PNG, żeby test nie zależał od sieci
    // obrazy z zewnętrznych serwisów (kafelki ulic, zdjęcie lotnicze) podmieniamy na pusty PNG, żeby test nie zależał od sieci
    // OpenStreetMap: przykładowa odpowiedź Workera wokół zapytanego punktu (linia 110 kV ~100 m na wschód, sklep, przystanek, Natura 2000)
    // klimat: syntetyczne 10 lat dziennych temperatur (Open-Meteo ma limit na adres IP, a test uruchamiany wielokrotnie go wyczerpuje;
    // prawdziwą usługę sprawdza codziennie scripts/health.js)
    await p.route(/archive-api\.open-meteo\.com/, r => { const u = new URL(r.request().url()), y0 = +u.searchParams.get("start_date").slice(0, 4), y1 = +u.searchParams.get("end_date").slice(0, 4), time = [], mean = [], mx = [], mn = [];
      for (let d = Date.UTC(y0, 0, 1); d <= Date.UTC(y1, 11, 31); d += 864e5) { const doy = (d - Date.UTC(new Date(d).getUTCFullYear(), 0, 1)) / 864e5, a = 8.5 - 11 * Math.cos(2 * Math.PI * (doy - 15) / 365);
        time.push(new Date(d).toISOString().slice(0, 10)); mean.push(+a.toFixed(1)); mx.push(+(a + 5).toFixed(1)); mn.push(+(a - 5).toFixed(1)); }
      r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ elevation: 100, daily: { time, temperature_2m_mean: mean, temperature_2m_max: mx, temperature_2m_min: mn } }) }); });
    // jakość powietrza (CAMS przez Open-Meteo): godzinowe stężenia z cyklem rocznym
    await p.route(/air-quality-api\.open-meteo\.com/, r => { const u = new URL(r.request().url()), y = +u.searchParams.get("start_date").slice(0, 4), time = [], a = [], b = [], c = [];
      for (let d = Date.UTC(y, 0, 1); d < Date.UTC(y + 1, 0, 1); d += 36e5) { const w = 1 + Math.cos(2 * Math.PI * (d - Date.UTC(y, 0, 15)) / 3.156e10); time.push(new Date(d).toISOString().slice(0, 16)); a.push(+(8 + 12 * w).toFixed(1)); b.push(+(12 + 16 * w).toFixed(1)); c.push(14); }
      r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ hourly: { time, pm2_5: a, pm10: b, nitrogen_dioxide: c } }) }); });
    // nasłonecznienie: płaski teren 100 m z budynkiem 15 m na południe od punktu (20–40 m), w formacie odpowiedzi WCS GUGiK
    await p.route(/\/api\/nmpt\?/, r => { const u = new URL(r.request().url()), x = +u.searchParams.get("x"), y = +u.searchParams.get("y"), rows = [];
      for (let i = 0; i < 200; i++) { const row = []; for (let j = 0; j < 200; j++) row.push(i >= 110 && i < 120 && j >= 92 && j < 108 ? 115 : 100); rows.push(" " + row.join(" ")); }
      r.fulfill({ status: 200, contentType: "text/plain", body: `--wcs\nContent-Type: image/x-aaigrid\n\nncols        200\nnrows        200\nxllcorner    ${x - 200}\nyllcorner    ${y - 200}\ncellsize     2\n${rows.join("\n")}\n--wcs--\n` }); });
    await p.route(/\/noise\/meta\.json(\?.*)?$/, r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));   // bez indeksu map hałasu: szacunek
    await p.route(/\/osm\/meta\.json(\?.*)?$/, r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));   // bez indeksu OSM: ścieżka Overpass (fikstura niżej)
    await p.route(/overpass-api\.de|\/api\/osm\?/, r => { const u = new URL(r.request().url()), m = /around:\d+,([\d.]+),([\d.]+)/.exec(decodeURIComponent((r.request().postData() || "").replace(/\+/g, " ")));
      const la = m ? +m[1] : +u.searchParams.get("lat"), lo = m ? +m[2] : +u.searchParams.get("lon"), dx = 100 / (111320 * Math.cos(la * Math.PI / 180));
      r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ t: "2026-12-01T00:00:00Z", osm3s: { timestamp_osm_base: "2026-12-01T00:00:00Z" }, elements: [
        { type: "way", id: 1, tags: { power: "line", voltage: "110000" }, geometry: [{ lat: la - 0.004, lon: lo + dx }, { lat: la + 0.004, lon: lo + dx }] },
        { type: "node", id: 2, lat: la + 0.002, lon: lo, tags: { shop: "supermarket", name: "Sklep" } },
        { type: "way", id: 9, tags: { highway: "primary", ref: "7" }, geometry: [{ lat: la + 0.0005, lon: lo - 0.01 }, { lat: la + 0.0005, lon: lo + 0.01 }] },
        { type: "node", id: 3, lat: la - 0.001, lon: lo, tags: { highway: "bus_stop", name: "Przystanek" } },
        { type: "area", id: 4, tags: { boundary: "protected_area", name: "Dolina Testowa", protection_title: "Obszar Natura 2000" } }] }) }); });
    await p.route(/basemaps\.cartocdn\.com|\/api\/(tiles|ortho|kiut)|mapy\.geoportal\.gov\.pl|integracja\.gugik\.gov\.pl/, r => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PNG1 }));
    p.on("pageerror", e => errs.push(`${lang}/${name}: ${e.message}`));
    p.on("console", m => { if (m.type() === "error") errs.push(`${lang}/${name}: ${m.text()}`); });
    await p.goto(`${base}?lang=${lang}${hash}`); await p.waitForTimeout(1800);
    if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errs.push(`${lang}/${name}: poziomy scroll`);
    if (out) await p.screenshot({ path: `${out}/${lang}-${name}.png`, fullPage: true });
    if (name === "demo" || name === "mobile") {      // widok 3D w raporcie: włącza się, nie rozpycha strony, wybór warstwy 2D go zamyka
      await p.click("#layers [data-t3d]");
      await p.waitForSelector("#t3d[data-ready]", { timeout: 60000 }).catch(() => errs.push(`${lang}/${name}: widok 3D w raporcie się nie wczytał`));
      if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errs.push(`${lang}/${name}-3d: poziomy scroll`);
      if (out) await p.screenshot({ path: `${out}/${lang}-${name}-3d.png`, fullPage: true });
      await p.click('#layers .lyr-seg [data-layer="rgb"]'); await p.waitForTimeout(300);
      if (await p.evaluate(() => document.querySelector(".map").classList.contains("is3d") || !!document.getElementById("t3d").childElementCount)) errs.push(`${lang}/${name}: widok 3D nie zamknął się po wyborze warstwy`);
    }
    await p.close();
  }
  // teren 3D (teren3d.html): bez API model z raportu; zdjęcie lotnicze podmienione, suwaki i tryby przełączane
  for (const [lang, w] of [["pl", 1360], ["en", 400]]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } }), name = `teren3d-${w}`;
    await p.route(/mapy\.geoportal\.gov\.pl/, r => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PNG1 }));
    p.on("pageerror", e => errs.push(`${lang}/${name}: ${e.message}`));
    p.on("console", m => { if (m.type() === "error") errs.push(`${lang}/${name}: ${m.text()}`); });
    await p.goto(`${base}teren3d.html?lang=${lang}&id=nysa`);
    await p.waitForSelector("body[data-ready]", { timeout: 60000 }).catch(() => errs.push(`${lang}/${name}: widok 3D się nie wczytał`));
    const res = await p.evaluate(async () => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input")); };
      set("t3-detail", 40); set("t3-exag", 4); set("t3-spacing", 1);
      const l = document.getElementById("t3-level"); set("t3-level", +l.min + (+l.max - +l.min) * 0.3);
      for (const k of [2, 1]) document.getElementById("t3-mode-" + k).click();
      await new Promise(r => setTimeout(r, 500));
      return { level: document.getElementById("t3-level-v").textContent, detail: document.getElementById("t3-detail-v").textContent, water: window.LS_T3D.water.visible };
    });
    if (!res.water || !/%/.test(res.level)) errs.push(`${lang}/${name}: poziom wody nie zalał obszaru (${res.level})`);
    // przelot: kamera rusza sama, drugi klik zatrzymuje
    const fly = await p.evaluate(async () => {
      const S = window.LS_T3D, c0 = S.camera.position.clone(); document.getElementById("t3-fly").click();
      await new Promise(r => setTimeout(r, 1500));
      const moved = S.camera.position.distanceTo(c0), on = S.flying; document.getElementById("t3-fly").click();
      return { moved, on, off: !S.flying };
    });
    if (!fly.on || !fly.off || !(fly.moved > 1)) errs.push(`${lang}/${name}: przelot nie działa (${JSON.stringify(fly)})`);
    if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errs.push(`${lang}/${name}: poziomy scroll`);
    if (out) await p.screenshot({ path: `${out}/${lang}-${name}.png` });
    await p.close();
  }
  await b.close();
  console.log(errs.length ? errs.join("\n") : "OK: brak błędów");
  process.exit(errs.length ? 1 : 0);
})();
