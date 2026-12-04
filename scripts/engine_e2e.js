// Test e2e silnika w przeglądarce: liczy raporty na żądanie w Chromium (prawdziwy engine.worker.js, dane z AWS
// i pośrednika API) i wypisuje czas, pobrane MB i wybrane sceny.
// Użycie: node scripts/engine_e2e.js http://localhost:8787/ [lat,lon ...]   (strona z API: wrangler dev albo produkcja)
const { chromium } = require("playwright");
const base = process.argv[2] || "http://localhost:8787/";
const pts = (process.argv.length > 3 ? process.argv.slice(3) : ["52.2297,21.0122"]).map(s => s.split(",").map(Number));
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(base + "?lang=pl#start");
  let fail = 0;
  for (const [lat, lon] of pts) {
    const r = await page.evaluate(([lat, lon, api]) => new Promise(res => {
      const t0 = performance.now(), w = new Worker("assets/engine.worker.js");
      let mb = 0;
      w.onmessage = e => {
        const m = e.data;
        if (m.type === "progress") mb = m.mb;
        else {
          w.terminate();
          const s = (performance.now() - t0) / 1000;
          if (m.type === "error") return res({ error: m.code, s, mb });
          const rep = m.bundle.report;
          res({ s: +s.toFixed(1), mb: rep.download_mb, engine_s: rep.compute_s, dem: rep.dem_source, scenes: rep.series.map(x => x.scene),
                rgb: rep.years.map(y => y.scene), scores: rep.scores, metrics: rep.metrics });
        }
      };
      w.postMessage({ lat, lon, label: "e2e", api });
    }), [lat, lon, new URL("api/", base).href]);
    console.log(JSON.stringify({ lat, lon, ...r }, null, 1));
    if (r.error) fail++;
  }
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
