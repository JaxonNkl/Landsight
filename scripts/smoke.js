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
    await p.route(/basemaps\.cartocdn\.com|\/api\/(tiles|ortho|kiut)|mapy\.geoportal\.gov\.pl|integracja\.gugik\.gov\.pl/, r => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PNG1 }));
    p.on("pageerror", e => errs.push(`${lang}/${name}: ${e.message}`));
    p.on("console", m => { if (m.type() === "error") errs.push(`${lang}/${name}: ${m.text()}`); });
    await p.goto(`${base}?lang=${lang}${hash}`); await p.waitForTimeout(1800);
    if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errs.push(`${lang}/${name}: poziomy scroll`);
    if (out) await p.screenshot({ path: `${out}/${lang}-${name}.png`, fullPage: true });
    await p.close();
  }
  await b.close();
  console.log(errs.length ? errs.join("\n") : "OK: brak błędów");
  process.exit(errs.length ? 1 : 0);
})();
