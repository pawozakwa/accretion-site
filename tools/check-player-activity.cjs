'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const PUBLIC = path.resolve(__dirname, '../public');
const API = 'https://api.accretionvr.com/v1/public/community';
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
const server = http.createServer((req, res) => {
  const route = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(PUBLIC, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
  const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8';
  res.writeHead(200, { 'Content-Type': mime, ...rules.get(route) });
  res.end(fs.readFileSync(file));
});
// Synthetic aggregate fixtures, never sent to any external API.
const NOW = Date.parse('2026-12-09T18:00:00Z');
const base = {
  schema_version: 1, as_of: new Date(NOW).toISOString(), quality: 'estimated', identity: 'installation',
  totals: {online: 5, in_menu: 2, in_rooms: 3}, regions: [{region: 'eu', observed_installs: 3}],
  source: 'anonymous_install_leases', coverage: 'partial', room_source: 'host_reported', room_quality: 'partial',
  public_rooms: 3, joinable_rooms: 2, open_seats: 5,
  by_mode: [{mode: 'wave', rooms: 1, joinable_rooms: 1, open_seats: 2, players: 2},
    {mode: 'tdm', rooms: 1, joinable_rooms: 1, open_seats: 3, players: 1},
    {mode: 'cargo', rooms: 1, joinable_rooms: 0, open_seats: 0, players: 4}],
  recorder: 'fresh', measured_at: new Date(NOW).toISOString(), peak_players: 8,
  peak_at: '2026-12-08T17:00:00.000Z', tracking_since: '2026-11-20T00:00:00.000Z',
  record_basis: 'sampled_observed_installations', best_start_utc: null, best_end_utc: null,
  launch_record: {ccu: 9, date: '2026-12-04', source: 'launch_dashboard', scope: 'all_regions', time_zone: null},
  recommendation: {status: 'insufficient_data', basis: 'observed_installation_availability', healthy_days: 13,
    lookback_days: 28, minimum_healthy_days: 14, window_minutes: 120, hour_utc: null, availability_lower_bound: null}
};
const clone = v => JSON.parse(JSON.stringify(v));
const ready = {...base, best_start_utc: '2026-12-09T19:00:00.000Z', best_end_utc: '2026-12-09T21:00:00.000Z',
  recommendation: {...base.recommendation, status: 'ready', healthy_days: 14, hour_utc: 19, availability_lower_bound: .2,
    observed_window_days: 14, positive_window_days: 8, observed_available_fraction: .6, mean_observed_installs: 2.5}};
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser, assertions = 0;
  const check = (a, b) => { assert.equal(a, b); assertions++; };
  const match = (a, b) => { assert.match(a, b); assertions++; };
  try {
    browser = await chromium.launch({executablePath: browserPath(), headless: true, args: ['--no-sandbox']});
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, timezoneId: 'Europe/Warsaw', locale: 'en-GB'});
    const page = await context.newPage();
    await page.clock.install({time: NOW});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let payload = base, failure = false, timeout = false, requests = 0;
    await context.route('**/*', async route => {
      const req = route.request();
      if (new URL(req.url()).origin === origin) return route.continue();
      check(req.url(), API); check(req.method(), 'GET');
      check(req.headers().authorization, undefined); check(req.headers().cookie, undefined);
      check(req.headers().referer, undefined);
      requests++;
      if (failure) return route.abort('failed');
      if (timeout) return;
      return route.fulfill({json: payload, headers: {'Access-Control-Allow-Origin': origin}});
    });
    const text = id => page.locator('#' + id).innerText();
    const idle = () => page.waitForFunction(() => !document.getElementById('refresh').disabled);
    async function refresh(data) {
      payload = data;
      await page.getByRole('button', {name: 'Refresh', exact: true}).click();
      await idle();
    }
    async function reject(data) {
      await refresh(base);
      await refresh(data);
      match(await text('status'), /Data delayed/);
      check((await page.locator('body').innerText()).includes('PRIVATE_SENTINEL'), false);
    }
    await page.goto(origin + '/play'); await idle();
    check(requests, 1); check(await text('online'), '5'); check(await text('menu'), '2'); check(await text('in-rooms'), '3');
    check(await text('rooms'), '3'); check(await text('joinable'), '2'); check(await text('seats'), '5');
    check(await page.locator('#modes li').count(), 3); match(await text('modes'), /Cargo Clash/);
    match(await text('status'), /partial coverage/); check(await text('peak'), '8');
    match(await text('peak-at'), /8 Dec 2026/); match(await text('tracking'), /20 Nov 2026/);
    match(await text('best'), /Learning/); match(await text('learning'), /13 healthy days/);
    check(await page.locator('input,select,form').count(), 0);
    check(await text('launch-ccu'), '9'); match(await text('launch-date'), /All regions · 4 Dec 2026/);
    const launchPanel = page.getByRole('article').filter({has: page.getByRole('heading', {name: 'Launch record', exact: true})});
    match(await launchPanel.innerText(), /Concurrent players/);
    match(await launchPanel.innerText(), /not players online now or a sampled installation count/);
    check(await page.getByRole('heading', {name: 'Sampled online record', exact: true}).count(), 1);
    const legacy = clone(base); delete legacy.launch_record;
    await refresh(legacy); check(await text('launch-ccu'), '—'); check(await text('online'), '5');
    await refresh({...base, launch_record: null}); check(await text('launch-ccu'), '—'); match(await text('launch-date'), /unavailable/);
    await refresh({...base, launch_record: {...base.launch_record, ccu: 11}});
    check(await text('launch-ccu'), '11'); check(await text('peak'), '8'); check(await text('online'), '5');
    for (const timezoneId of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
      const zoned = await browser.newContext({timezoneId, locale: 'en-GB'});
      await zoned.route(API, route => route.fulfill({json: base, headers: {'Access-Control-Allow-Origin': origin}}));
      const zonedPage = await zoned.newPage();
      await zonedPage.clock.install({time: NOW});
      await zonedPage.goto(origin + '/play');
      await zonedPage.waitForFunction(() => document.getElementById('launch-ccu').textContent === '9');
      match(await zonedPage.locator('#launch-date').innerText(), /4 Dec 2026/);
      await zoned.close();
    }
    await refresh(ready); match(await text('best'), /20:00.*22:00.*Europe\/Warsaw/);
    match(await text('learning'), /Not a forecast/);
    const noRooms = {...base, room_quality: 'unavailable', public_rooms: null, joinable_rooms: null, open_seats: null, by_mode: []};
    await refresh(noRooms); check(await text('online'), '5'); check(await text('rooms'), '—'); match(await text('room-note'), /unknown, not empty/);
    const zero = {...noRooms, quality: 'unavailable', totals: {online: 0, in_menu: 0, in_rooms: 0}, regions: [], peak_players: 0,
      peak_at: base.measured_at, tracking_since: base.measured_at};
    await refresh(zero); check(await text('online'), '—'); check(await text('peak'), '0');
    await refresh({...zero, peak_players: null, peak_at: null, tracking_since: null, measured_at: null, recorder: 'unavailable'});
    check(await text('peak'), '—'); match(await text('tracking'), /first sample/);
    check(await text('launch-ccu'), '9'); check(await text('online'), '—');
    match(await text('launch-date'), /All regions · 4 Dec 2026/);
    await refresh({...base, joinable_rooms: 0, open_seats: 0, by_mode: base.by_mode.map(r => ({...r, joinable_rooms: 0, open_seats: 0}))});
    check(await text('joinable'), '0'); check(await text('seats'), '0'); check(await text('rooms'), '3');
    await refresh({...base, recorder: 'unavailable', measured_at: new Date(NOW - 180000).toISOString()});
    check(await text('online'), '5'); match(await text('recorder'), /unavailable/);
    await refresh({...base, as_of: new Date(NOW - 121000).toISOString(), measured_at: new Date(NOW - 121000).toISOString(), peak_at: null, peak_players: null, tracking_since: null});
    match(await text('status'), /Data delayed/); check(await text('online'), '5');
    await refresh({...base, as_of: new Date(NOW - 301000).toISOString(), measured_at: new Date(NOW - 301000).toISOString()});
    check(await text('online'), '—'); match(await text('status'), /expired/); check(await text('peak'), '8');
    for (const change of [ {quality: 'complete'}, {coverage: 'complete'}, {schema_version: 2}, {as_of: 'not-a-date'},
      {as_of: new Date(NOW + 600000).toISOString()}, {player_name: 'PRIVATE_SENTINEL'}, {summary: {}},
      {totals: {...base.totals, online: 99}}, {totals: {...base.totals, online: -1}},
      {regions: [{region: 'eu', observed_installs: 2, id: 'PRIVATE_SENTINEL'}]},
      {regions: [{region: '<img src=x>', observed_installs: 2}]}, {regions: [base.regions[0], base.regions[0]]},
      {by_mode: [{...base.by_mode[0], name: 'PRIVATE_SENTINEL'}]}, {public_rooms: 10}, {open_seats: 0},
      {peak_at: null}, {tracking_since: '2026-12-09T00:00:00Z'}, {recorder: 'fresh', measured_at: null},
      {recommendation: {...base.recommendation, status: 'ready'}},
      {recommendation: {...base.recommendation, hour_utc: 19}}, {best_start_utc: ready.best_start_utc} ]) await reject({...base, ...change});
    for (const change of [{ccu: -1}, {ccu: 0}, {ccu: '9'}, {ccu: 1.5}, {date: '2026-02-30'},
      {date: '2026-12-04T00:00:00Z'}, {source: 'live'}, {scope: 'eu'}, {time_zone: 'UTC'},
      {player_name: 'PRIVATE_SENTINEL'}]) await reject({...base, launch_record: {...base.launch_record, ...change}});
    await reject({...base, launch_record: {ccu: 9}});
    await reject({...ready, recommendation: {...ready.recommendation, healthy_days: 13}});
    await reject({...ready, best_end_utc: '2026-12-09T22:00:00Z'});
    await refresh(ready); failure = true; await refresh(ready);
    match(await text('status'), /Data delayed/); check(await text('online'), '5'); match(await text('best'), /Learning/);
    failure = false; timeout = true;
    await page.getByRole('button', {name: 'Refresh', exact: true}).click();
    await page.clock.fastForward(5100); await idle(); match(await text('status'), /Data delayed/); timeout = false;
    await refresh(base); await page.clock.fastForward(131000); await idle(); match(await text('status'), /Data delayed/);
    await page.clock.fastForward(180000); await idle(); check(await text('online'), '—');
    check(await text('launch-ccu'), '9'); match(await text('launch-date'), /4 Dec 2026/);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, value: true}); document.dispatchEvent(new Event('visibilitychange')); });
    const before = requests; await page.clock.fastForward(180000); check(requests, before);
    payload = {...base, as_of: new Date(await page.evaluate(() => Date.now())).toISOString(), recorder: 'unavailable'};
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, value: false}); document.dispatchEvent(new Event('visibilitychange')); });
    await idle(); check(requests > before, true); check(await text('online'), '5');
    const beforeOnline = requests; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await idle(); check(requests > beforeOnline, true);

    // Both endpoints of the concrete UTC window use timezone rules at their own instant.
    const dst = {...ready, as_of: '2026-10-24T18:00:00Z', measured_at: '2026-10-24T18:00:00Z',
      peak_at: '2026-10-23T12:00:00Z', tracking_since: '2026-10-01T00:00:00Z',
      best_start_utc: '2026-10-25T00:00:00Z', best_end_utc: '2026-10-25T02:00:00Z',
      recommendation: {...ready.recommendation, hour_utc: 0}};
    await page.clock.setSystemTime(Date.parse(dst.as_of)); await refresh(dst);
    match(await text('best'), /02:00.*03:00.*Europe\/Warsaw/);
    await page.clock.setSystemTime(NOW); payload = base;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({width, height: 900});
      for (const route of ['/play', '/discord']) {
        const response = await page.goto(origin + route); if (route === '/play') await idle();
        check(response.status(), 200); check(await page.locator('link[rel="canonical"]').getAttribute('href'), 'https://accretionvr.com' + route);
        match(response.headers()['cache-control'], /must-revalidate/);
        check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (route === '/play' && process.env.SITE_SCREENSHOT_DIR) {
          fs.mkdirSync(process.env.SITE_SCREENSHOT_DIR, {recursive: true});
          await page.screenshot({path: path.join(process.env.SITE_SCREENSHOT_DIR, `play-${width}.png`), fullPage: true});
        }
        check(await page.locator('h1').count(), 1); await page.keyboard.press('Tab');
        check(await page.evaluate(() => document.activeElement.className), 'skip');
        if (route === '/discord') check(await page.locator('a[href="https://discord.gg/UWKXXAku5E"]').count(), 1);
      }
    }
    for (const asset of ['css', 'js']) {
      const response = await fetch(origin + `/assets/player-activity.${asset}?v=${asset === 'js' ? 4 : 3}`);
      check(response.status, 200); match(response.headers.get('cache-control'), /must-revalidate/);
    }
    const redirects = fs.readFileSync(path.join(PUBLIC, '_redirects'), 'utf8');
    match(redirects, /^\/discord https:\/\/discord.gg\/UWKXXAku5E 302$/m);
    match(redirects, /^\/discord\/ https:\/\/discord.gg\/UWKXXAku5E 302$/m);
    const client = fs.readFileSync(path.join(PUBLIC, 'assets/player-activity.js'), 'utf8');
    check(/localStorage|sessionStorage|searchParams|Authorization|\/public\/rooms/.test(client), false);
    check(await context.cookies().then(v => v.length), 0);
    const noJS = await browser.newContext({javaScriptEnabled: false, viewport: {width: 390, height: 844}});
    const fallback = await noJS.newPage(); await fallback.goto(origin + '/play');
    check(await fallback.locator('noscript').isVisible(), true); check(await fallback.locator('#online').innerText(), '—');
    check(await fallback.locator('a[href="/wishlist"]').count(), 1); await noJS.close();

    failure = true;
    await page.goto(origin + '/play'); await idle();
    check(await text('online'), '—'); check(await text('peak'), '—'); check(await text('launch-ccu'), '—');
    match(await text('launch-date'), /unavailable/);
    match(await text('status'), /unavailable/); match(await text('tracking'), /unavailable/);
    failure = false; await refresh(base);
    if (process.argv[2] === '--backend-contract') {
      const fixtures = await require('./community-backend-fixtures.cjs')(process.argv[3], NOW);
      await page.goto(origin + '/play'); await idle();
      for (const {label, data} of fixtures) {
        await refresh(data); check((await text('status')).includes('Data delayed'), false);
        check(await text('online'), data.quality === 'estimated' ? String(data.totals.online) : '—');
        check(await text('peak'), data.peak_players === null ? '—' : String(data.peak_players));
        check(await text('launch-ccu'), data.launch_record ? String(data.launch_record.ccu) : '—');
        if (data.launch_record) match(await text('launch-date'), /All regions · 4 Dec 2026/);
        if (data.recommendation.status === 'ready') match(await text('best'), /Europe\/Warsaw/);
        console.log('BACKEND_CONTRACT_PASS:', label);
      }
    }
    check(errors.length, 0);
    console.log(`PASS: ${assertions} assertions; exact live unfiltered community GET; strict flat aggregate privacy contract; online/menu/room/seat/mode/history/learning/ready; partial/zero/unknown/stale/expired; failure/timeout/recovery; polling and visibility; Warsaw DST; 1440/390/320 layouts; no-JS; redirect source and cache revalidation. Fixtures are local test data, not production coverage/CORS evidence.`);
    await context.close();
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
