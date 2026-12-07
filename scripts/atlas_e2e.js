// Browser regression for the built site. External services and the analysis worker use local fixtures.
// Run after scripts/build_pages.sh with Playwright and Chromium available.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');

const origin='http://127.0.0.1:8765';
const currentAssets=path.resolve('_site');
const enter=async page => {
  await page.locator('#living-atlas').scrollIntoViewIfNeeded();
  await page.locator('#atlas-clock').waitFor({timeout:15000});
};
const picture=page=>page.locator('#atlas-canvas').evaluate(el=>el.toDataURL());
const waitDraw=(page,before)=>page.waitForFunction(value=>document.querySelector('#atlas-canvas').toDataURL()!==value,before);
async function hook(page,options={}){
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (url.origin!==origin) return route.abort();
    if (options.api && url.pathname==='/assets/config.js') {
      return route.fulfill({contentType:'application/javascript',body:'window.LS_CONFIG={api:true,print:true};'});
    }
    if (options.demoWorker && url.pathname==='/assets/engine.worker.js') {
      return route.fulfill({contentType:'application/javascript',body:
        'onmessage = () => { postMessage({type:"progress",pct:.25}); setTimeout(() => postMessage({type:"done",bundle:' + JSON.stringify(options.demoWorker) + '}),1200); };'});
    }
    if (options.api && url.pathname==='/api/geocode') return route.fulfill({json:[{label:'Działka testowa',lat:49.718,lon:19.03}]});
    if (options.api && url.pathname==='/api/mpzp') return route.fulfill({json:{zones:[{symbol:'MN',desc:'Zabudowa jednorodzinna'}]}});
    if (options.denied?.some(file=>url.pathname.endsWith(file))) return route.fulfill({status:503,body:'Offline'});
    const name=url.pathname==='/'?'/index.html':url.pathname;
    const local=path.resolve(currentAssets,'.'+name);
    try {await fs.access(local);return route.fulfill({path:local});}
    catch{return route.fulfill({status:404,body:'Fixture unavailable'});}
  });
}
async function demo(browser,width,colorScheme){
  const page=await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce',colorScheme,hasTouch:width<=390,isMobile:width<=390});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await hook(page);
  await page.goto(origin+'/?lang=pl');
  await page.getByRole('link',{name:'Otwórz Żywy atlas w Szczyrku'}).click();
  await enter(page);
  assert.match(await page.locator('#atlas-location').textContent(),/Szczyrk/i);
  assert.equal(await page.locator('#atlas-sound').getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:'Światło',exact:true}).click();
  const before=await picture(page);
  await page.locator('#atlas-date').fill('2026-06-21');
  await page.locator('#atlas-time').press('Home');
  await page.getByText('Słońce poniżej horyzontu',{exact:true}).waitFor();
  await waitDraw(page,before);
  await page.locator('#atlas-time').fill('720');
  await page.getByText(/Słońce \d+° nad horyzontem/).waitFor();
  await page.getByRole('button',{name:'EN',exact:true}).click();
  await page.locator('#atlas-note-title').getByText('Follow the path of the sun').waitFor();
  assert.equal(await page.locator('#atlas-date').inputValue(),'2026-06-21');
  assert.equal(await page.locator('#atlas-time').inputValue(),'720');
  await page.getByRole('button',{name:'Water',exact:true}).click();
  await page.locator('#atlas-water-legend').waitFor();
  await page.getByRole('button',{name:'See details in the report',exact:true}).click();
  assert.equal(await page.locator('#layers [data-layer=isok]').getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'History',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#atlas-note-text').textContent.includes('Loading'));
  const latest=await picture(page);
  await page.locator('#atlas-year').press('Home');
  assert.equal(await page.locator('#atlas-year-out').textContent(),'2017');
  await waitDraw(page,latest);
  await page.waitForFunction(()=>!document.querySelector('#atlas-note-text').textContent.includes('Loading'));
  await page.getByRole('button',{name:'See details in the report',exact:true}).click();
  assert.equal(await page.locator('#year').inputValue(),'0');
  await page.getByRole('button',{name:'Planning',exact:true}).click();
  await page.getByText('Planning data is unavailable in this report.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
  if(width===1440){
    await page.locator('#atlas-sound').click();
    await page.getByRole('button',{name:'Turn sound off'}).waitFor();
    await page.getByRole('button',{name:'Turn sound off'}).click();
    await page.getByRole('button',{name:'Turn sound on'}).waitFor();
  }
  await page.evaluate(()=>location.hash='#nysa');
  await enter(page);
  assert.match(await page.locator('#atlas-location').textContent(),/Nysa/i);
  assert.equal(await page.locator('#atlas-sound').getAttribute('aria-pressed'),'false');
  assert.ok(await page.locator('#verdict .vd-list li').count()>0);
  await page.emulateMedia({media:'print'});
  assert.equal(await page.locator('.atlas-wrap').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('demo',width,colorScheme,'OK');
  await page.close();
}
async function generatedReport(browser){
  const page=await browser.newPage({viewport:{width:390,height:850},reducedMotion:'reduce'});
  const report=JSON.parse(await fs.readFile('_site/data/szczyrk/report.json','utf8'));
  Object.assign(report,{id:'r-497180-190300',name:'Działka testowa',addr:'Działka testowa',dynamic:true});
  const files=await fs.readdir('_site/data/szczyrk');
  const layers=Object.fromEntries(files.filter(file=>/\.(jpg|png)$/.test(file)).map(file=>[file,'data/szczyrk/'+file]));
  await hook(page,{api:true,demoWorker:{report,layers}});
  await page.goto(origin+'/?lang=pl#szczyrk');
  await enter(page);
  await page.locator('#q').fill('Działka testowa');
  await page.locator('#sugg [data-geo]').waitFor();
  await page.locator('#q').press('Enter');
  await page.locator('#v-demo.gen').waitFor();
  assert.equal(await page.locator('.atlas-wrap').isVisible(),false);
  await enter(page);
  await page.locator('#atlas-location').getByText('Działka testowa',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Zabudowa',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#atlas-note-text').textContent.includes('MN:'));
  await page.getByRole('button',{name:'Zobacz szczegóły w raporcie',exact:true}).click();
  await page.locator('#mpzp').waitFor();
  await page.reload();
  await enter(page);
  await page.locator('#atlas-location').getByText('Działka testowa',{exact:true}).waitFor();
  console.log('API search, progress, zoning source and cache reopen OK (fixtures)');
  await page.close();
}
async function failures(browser){
  let page=await browser.newPage({reducedMotion:'reduce'});
  await hook(page,{denied:['/szczyrk/isok_hist.png','/szczyrk/rgb_2017.jpg']});
  await page.goto(origin+'/?lang=en#szczyrk');
  await enter(page);
  await page.getByRole('button',{name:'Water',exact:true}).click();
  await page.getByText('Only part of the flood mapping is available.',{exact:false}).waitFor();
  await page.getByRole('button',{name:'History',exact:true}).click();
  await page.locator('#atlas-year').press('Home');
  await page.getByText('The image for this year is temporarily unavailable.',{exact:true}).waitFor();
  await page.close();

  page=await browser.newPage({reducedMotion:'reduce'});
  await hook(page,{denied:['/szczyrk/dem.png']});
  await page.goto(origin+'/?lang=en#szczyrk');
  await page.locator('#living-atlas').scrollIntoViewIfNeeded();
  await page.getByText('Terrain is temporarily unavailable. Open the 2D map.',{exact:true}).waitFor();
  await page.getByRole('link',{name:'2D map',exact:true}).click();
  await page.locator('#v-demo-map').waitFor();
  console.log('Missing terrain, flood data and historical image fallbacks OK');
  await page.close();
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.LANDSIGHT_TEST_BROWSER || undefined,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
   for(const [width,theme] of [[320,'dark'],[390,'light'],[768,'dark'],[1440,'light']]) await demo(browser,width,theme);
   await generatedReport(browser);
   await failures(browser);
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
