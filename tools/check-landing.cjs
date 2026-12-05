// Run: node tools/check-landing.cjs [https://accretionvr.com]
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
(async () => {
  const root = path.resolve(__dirname, '../public');
  const server = process.argv[2] ? null : http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.join(root, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(root + '/') || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.webp') ? 'image/webp' : 'text/html');
    res.end(fs.readFileSync(file));
  });
  if (server) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = process.argv[2] || `http://127.0.0.1:${server.address().port}`;
  let browser;
  try { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] }); }
  catch (error) { if (server) server.close(); throw error; }
  try {
    for (const [width, height] of [[1440,900], [390,844], [360,640], [844,390]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ytContainer iframe');
      const frame = page.locator('#ytContainer iframe');
      assert((await frame.getAttribute('src')).includes('/2TJsBX6XDV4?'));
      assert.equal((await page.locator('#wishlistBtn').textContent()).trim(), 'Buy on Meta Quest');
      assert.equal(new URL(await page.locator('#wishlistBtn').evaluate(el => el.href)).pathname, '/wishlist');
      await page.getByRole('button', {name:'Original trailer', exact:true}).click();
      assert((await frame.getAttribute('src')).includes('/i3XFzZuGcOE?'));
      assert.equal(await frame.count(), 1);
      assert.equal(await page.getByRole('button', {name:'Original trailer', exact:true}).getAttribute('aria-pressed'), 'true');
      await page.getByRole('button', {name:'Launch trailer', exact:true}).focus();
      await page.keyboard.press('Enter');
      assert((await frame.getAttribute('src')).includes('/2TJsBX6XDV4?'));
      await page.waitForTimeout(700);
      const layout = await page.evaluate(() => {
        const box = s => { const r = document.querySelector(s).getBoundingClientRect(); return {top:r.top,bottom:r.bottom,left:r.left,right:r.right}; };
        return { selector:box('.trailer-selector'), cta:box('.cta-section'), footer:box('.site-footer'), overflow:document.documentElement.scrollWidth > innerWidth, height:innerHeight };
      });
      assert(!layout.overflow, JSON.stringify(layout));
      assert(layout.selector.left >= 0 && layout.selector.right <= width, JSON.stringify(layout));
      assert(layout.cta.left >= 0 && layout.cta.right <= width, JSON.stringify(layout));
      await page.locator('.site-footer').scrollIntoViewIfNeeded();
      assert(await page.locator('.site-footer').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1), JSON.stringify(layout));
      assert(layout.selector.bottom <= layout.cta.top, JSON.stringify(layout));
      assert.deepEqual(errors, []);
      if (process.env.SITE_QA_OUT) {
        fs.mkdirSync(process.env.SITE_QA_OUT, { recursive:true });
        await page.screenshot({path:path.join(process.env.SITE_QA_OUT, `landing-${width}x${height}.png`), fullPage:true});
      }
      console.log(`PASS ${base} ${width}x${height}: default, switch, keyboard, one player, CTA, layout, JS`);
      await page.close();
    }
  } finally { await browser.close(); if (server) await new Promise(resolve => server.close(resolve)); }
})().catch(e => { console.error(e); process.exitCode = 1; });
