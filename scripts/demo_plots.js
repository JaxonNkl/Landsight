// Zdjęcia działek demo na stronę główną (site/data/<id>/plot.jpg): kadr karty „W skrócie” z obrysem ULDK.
// Użycie: zbuduj stronę, uruchom serwer na :8000 (albo BASE=…) i: node scripts/demo_plots.js wilanow nysa krakow szczyrk
const { chromium } = require('playwright'); const fs = require('fs');
(async () => { const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1360, height: 900 } });
for (const id of process.argv.slice(2)) {
  await p.goto((process.env.BASE || 'http://localhost:8000/') + '?lang=pl#' + id);
  await p.waitForFunction(() => { const i = document.querySelector('#brief .br-photo img'); return i && i.src.startsWith('blob:'); }, null, { timeout: 90000 }); await p.waitForTimeout(12000);
  const data = await p.evaluate(async () => {
    const a = document.querySelector('#brief .br-photo'), im = a.querySelector('img'), pg = a.querySelector('polygon');
    await im.decode(); const N = 480, c = document.createElement('canvas'); c.width = c.height = N; const x = c.getContext('2d');
    x.drawImage(im, 0, 0, N, N);
    if (pg) { const pts = pg.getAttribute('points').trim().split(/\s+/).map(s => s.split(',').map(v => +v * N / 100));
      x.beginPath(); pts.forEach(([u, v], i) => i ? x.lineTo(u, v) : x.moveTo(u, v)); x.closePath(); x.lineJoin = 'round';
      x.lineWidth = 5; x.strokeStyle = 'rgba(13,18,16,.55)'; x.stroke(); x.lineWidth = 2.5; x.strokeStyle = '#D9F26B'; x.stroke(); }
    return c.toDataURL('image/jpeg', 0.84).split(',')[1]; });
  fs.writeFileSync(require('path').join(__dirname, '..', 'site', 'data', id, 'plot.jpg'), Buffer.from(data, 'base64')); console.log(id, data.length * 3 / 4 | 0);
}
await b.close(); })();
