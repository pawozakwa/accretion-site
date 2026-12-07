'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const API = 'https://api.accretionvr.com/v1/public/population';
const rules = new Map();
let target;
for (const line of fs.readFileSync(path.join(PUBLIC, '_headers'), 'utf8').split('\n')) {
  if (line.startsWith('/')) { target = line.trim(); rules.set(target, {}); }
  else if (/^\s+\S+:/.test(line) && target) {
    const split = line.indexOf(':');
    rules.get(target)[line.slice(0, split).trim()] = line.slice(split + 1).trim();
  }
}
function browserPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(require('node:os').homedir(), '.cache/ms-playwright');
  for (const dir of fs.readdirSync(cache).filter(x => /^chromium-/.test(x)).reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const candidate = path.join(cache, dir, sub);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error('No installed Chromium. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE; no downloads performed.');
}
// Test-only override in loopback responses, never in the checked-in page.
let enableFixture = false;
const server = http.createServer((req, res) => {
  const route = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(PUBLIC, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
  const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8';
  res.writeHead(200, { 'Content-Type': mime, ...rules.get(route) });
  let content = fs.readFileSync(file);
  if (route === '/play' && enableFixture) content = content.toString().replace('data-population-enabled="false"', 'data-population-enabled="true"');
  res.end(content);
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  let assertions = 0;
  const check = (actual, expected) => { assert.equal(actual, expected); assertions++; };
  const match = (actual, expected) => { assert.match(actual, expected); assertions++; };
  try {
    browser = await chromium.launch({ executablePath: browserPath(), headless: true, args: ['--no-sandbox'] });
    const now = Date.parse('2026-12-07T18:00:00Z');
    const base = { schema_version: 1, as_of: new Date(now).toISOString(), quality: 'complete', regions: [{ region: 'eu', pilots: 8 }, { region: 'usw', pilots: 1 }] };
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    await page.clock.install({ time: now });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let payload = base;
    let failure = false;
    let timeout = false;
    let requests = 0;
    await context.route('**/*', async route => {
      const request = route.request();
      if (new URL(request.url()).origin === origin) return route.continue();
      check(request.url(), API); // Exact URL: no query, segmentation or filters.
      check(request.method(), 'GET');
      check(request.headers().authorization, undefined);
      check(request.headers().cookie, undefined);
      requests++;
      if (failure) return route.abort('failed');
      if (timeout) return;
      return route.fulfill({ json: payload, headers: { 'Access-Control-Allow-Origin': origin } });
    });
    await page.goto(origin + '/play');
    await page.clock.fastForward(180000);
    check(requests, 0);
    check(await page.locator('#refresh').isVisible(), false);
    match(await page.locator('#status').innerText(), /not enabled/);
    check(await page.locator('.region-card').count(), 0);
    enableFixture = true;
    await page.clock.setSystemTime(now);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.region-card').length === 2);
    check(await page.getByRole('heading', { name: 'Network region EU', exact: true }).count(), 1);
    check(await page.locator('.region-card').first().innerText(), 'Network region EU\n\n8 pilots');
    match(await page.locator('#updated').innerText(), /2026-12-07T18:00:00.000Z/);
    check(await page.locator('input,select,form').count(), 0);
    async function refresh(data) {
      payload = data;
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await page.waitForFunction(() => !document.getElementById('refresh').disabled);
    }
    async function unavailable(data) {
      await refresh(data);
      check(await page.locator('.region-card').count(), 0);
      match(await page.locator('#status').innerText(), /unavailable/);
    }
    await refresh({ ...base, quality: 'partial', regions: [{ region: 'eu', pilots: 0 }] });
    match(await page.locator('#status').innerText(), /Partial coverage/);
    check(await page.locator('.region-card .number').innerText(), '0 pilots');
    check(await page.locator('.region-card').count(), 1);
    await unavailable({ ...base, regions: [] });
    await unavailable({ ...base, quality: 'unavailable' });
    await unavailable({ ...base, as_of: new Date(now - 301000).toISOString() });
    await refresh({ ...base, as_of: new Date(now - 121000).toISOString() });
    match(await page.locator('#status').innerText(), /Data delayed/);
    check(await page.locator('.region-card').count(), 0);
    // Both levels are strict allowlists; rejected payloads never become visible.
    for (const field of ['online_multiplayer', 'public_rooms', 'by_mode', 'compatibility', 'peak_players', 'best_start_utc', 'history', 'pseudonym', 'recommendation']) {
      await unavailable({ ...base, [field]: 'PRIVATE_SENTINEL' });
      check((await page.locator('body').innerText()).includes('PRIVATE_SENTINEL'), false);
    }
    for (const row of [null, { region: 'eu', pilots: null }, { region: 'eu', pilots: -1 }, { region: 'eu', pilots: 1.5 }, { region: 'eu', pilots: Number.MAX_SAFE_INTEGER + 1 }, { region: '<img src=x onerror=alert(1)>', pilots: 1 }, { region: 'eu', pilots: 1, identity: 'PRIVATE_SENTINEL' }]) {
      await unavailable({ ...base, regions: [row] });
    }
    await unavailable({ ...base, regions: [base.regions[0], base.regions[0]] });
    await unavailable({ ...base, schema_version: 2 });
    await unavailable({ ...base, as_of: 'not-a-date' });
    await unavailable({ ...base, as_of: new Date(now + 600000).toISOString() });
    await refresh(base);
    failure = true;
    await unavailable(base);
    failure = false;
    timeout = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.clock.fastForward(5100);
    await page.waitForFunction(() => !document.getElementById('refresh').disabled);
    check(await page.locator('.region-card').count(), 0);
    timeout = false;
    await refresh(base);
    await page.clock.fastForward(131000);
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Data delayed'));
    check(await page.locator('.region-card').count(), 0);
    await page.clock.fastForward(180000);
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('unavailable'));
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    const before = requests;
    await page.clock.fastForward(180000);
    check(requests, before);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => !document.getElementById('refresh').disabled);
    check(requests > before, true);
    failure = true;
    await page.reload();
    await page.waitForFunction(() => !document.getElementById('refresh').disabled);
    check(await page.locator('.region-card').count(), 0);
    failure = false;
    payload = { ...base, as_of: new Date(await page.evaluate(() => Date.now())).toISOString() };
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of ['/play', '/discord']) {
        const response = await page.goto(origin + route);
        check(response.status(), 200);
        check(response.url(), origin + route);
        check(await page.locator('link[rel="canonical"]').getAttribute('href'), 'https://accretionvr.com' + route);
        check(await page.locator('link[rel="canonical"]').count(), 1);
        check(response.headers()['content-type'], 'text/html; charset=utf-8');
        match(response.headers()['cache-control'], /must-revalidate/);
        if (route === '/play') await page.waitForFunction(() => document.querySelectorAll('.region-card').length === 2);
        check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        check(await page.locator('h1').count(), 1);
        await page.keyboard.press('Tab');
        check(await page.evaluate(() => document.activeElement.className), 'skip');
        if (route === '/discord') {
          check(await page.locator('a[href="https://discord.gg/WN5d4R5wzD"]').count(), 1);
          check(await page.locator('a[href="https://discord.com/channels/1461658726388862989/1579181209966223562"]').count(), 1);
          check(await page.locator('script').count(), 0);
        }
      }
    }
    for (const asset of ['css', 'js']) {
      const response = await fetch(origin + `/assets/player-activity.${asset}?v=2`);
      check(response.status, 200);
      match(response.headers.get('cache-control'), /must-revalidate/);
    }
    for (const route of ['/play', '/discord']) {
      const response = await fetch(origin + route, { headers: { 'If-None-Match': 'old-page' } });
      check(response.status, 200);
      match(response.headers.get('cache-control'), /must-revalidate/);
      const html = await response.text();
      match(html, /player-activity\.css\?v=2/);
      check(/id="(?:online|rooms|joinable|seats|peak|best|tracking|modes|filters|compatibility)"/.test(html), false);
    }
    const home = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
    match(home, /href="\/play"/);
    match(home, /href="\/discord"/);
    const client = fs.readFileSync(path.join(PUBLIC, 'assets/player-activity.js'), 'utf8');
    check(/online_multiplayer|public_rooms|by_mode|compatibility|peak_players|best_start|tracking_since|localStorage|searchParams|Authorization/.test(client), false);
    const noJS = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    const fallback = await noJS.newPage();
    await fallback.goto(origin + '/play');
    check(await fallback.locator('noscript').isVisible(), true);
    check(await fallback.locator('a[href="/discord"]').count() > 0, true);
    await fallback.goto(origin + '/discord');
    check(await fallback.getByRole('link', { name: 'Join the ACCRETION server' }).isVisible(), true);
    await noJS.close();
    check(errors.length, 0);
    console.log(`PASS: ${assertions} assertions; production gate off/no requests; strict regions-only schema; no filters; zero/unknown/partial/stale/unavailable; failure/timeout; freshness and visibility polling; canonical /play + /discord; desktop/mobile 1440/390/320; no-JS; revalidation. Synthetic API fixtures intercepted locally, not live data or production CORS evidence.`);
    await context.close();
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });