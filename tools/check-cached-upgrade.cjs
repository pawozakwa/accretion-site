// Regression: returning visitor has the pre-launch script cached for four hours.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
(async () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  for (const asset of ['script.js', 'style.css']) {
    const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(root, 'public/assets', asset))).digest('hex').slice(0,12);
    assert(html.includes(`/assets/${asset}?v=${hash}`), `Update the content version for ${asset}`);
  }
  const old = name => execFileSync('git', ['show', `d1cad15:public/${name}`], {cwd:root});
  let legacy = true;
  let scriptRequests = 0;
  const server = http.createServer((req,res) => {
    const url = new URL(req.url,'http://localhost');
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (name === 'assets/script.js') scriptRequests++;
    res.setHeader('Cache-Control', name === 'index.html' ? 'no-store' : 'public, max-age=14400');
    res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.webp') ? 'image/webp' : 'text/html');
    try { res.end(legacy && ['index.html','assets/script.js','assets/style.css'].includes(name) ? old(name) : fs.readFileSync(path.join(root,'public',name))); }
    catch (_) {res.writeHead(404);res.end();}
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox']});
    const page = await browser.newPage();
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(base,{waitUntil:'domcontentloaded'});
    assert((await page.locator('#ytContainer iframe').getAttribute('src')).includes('/i3XFzZuGcOE?'));
    legacy = false;
    // Ordinary navigation, not a hard reload: retain the old asset cache.
    await page.goto('about:blank');
    await page.goto(base,{waitUntil:'domcontentloaded'});
    const frame = page.locator('#ytContainer iframe');
    assert((await frame.getAttribute('src')).includes('/2TJsBX6XDV4?'), `Cached upgrade kept the old video; script requests=${scriptRequests}`);
    await page.getByRole('button',{name:'Original trailer',exact:true}).click();
    assert((await frame.getAttribute('src')).includes('/i3XFzZuGcOE?'));
    await page.getByRole('button',{name:'Launch trailer',exact:true}).click();
    assert((await frame.getAttribute('src')).includes('/2TJsBX6XDV4?'));
    assert.equal(scriptRequests,2);
    console.log('PASS warm-cache upgrade: new default and both buttons, without hard refresh');
  } finally {if(browser) await browser.close(); await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});