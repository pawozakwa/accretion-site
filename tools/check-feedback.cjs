const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const wrangler = process.env.WRANGLER || path.join(root, 'node_modules/.bin/wrangler');
const tmp = mkdtempSync(path.join(tmpdir(), 'accretion-feedback-'));
const config = path.join(tmp, 'wrangler.toml');
const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
writeFileSync(config, `name = "feedback-test"\ncompatibility_date = "2025-01-01"\n[[d1_databases]]\nbinding = "FEEDBACK_DB"\ndatabase_name = "feedback-test"\ndatabase_id = "feedback-test"\n`);
function sql(flag, value) {
  return JSON.parse(execFileSync(wrangler, ['d1','execute','FEEDBACK_DB','--local','--persist-to',tmp,'--config',config,'--json',flag,value], { cwd: root, env, encoding:'utf8' }))[0].results;
}
const sample = {schema_version:1,nickname:'Pilot One',game_version:'0.3.8',build_number:216,
  protocol_version:9,quest_model:'Quest 3',language:'pl-PL',utc:'2026-12-10T09:00:00Z',region:'eu',
  screen:'cockpit',mode:'tdm',session_role:'host',ping_ms:42,error_code:'TIMEOUT',account_id:'private-other-player',
  diagnostics:{id:'ca65dc19-2251-4bdf-b39e-f1eebc3dedec',events:[{type:'connection_lost',ago_ms:30,token:'private-token'}, {type:'private-event',ago_ms:50}],full_log:'private-log'}};

async function run() {
  sql('--file', path.join(root, 'migrations/0001_feedback.sql'));
  const listener = createServer().listen(0,'127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  const server = spawn(wrangler, ['pages','dev','public','--ip','127.0.0.1','--port',String(port),'--d1','FEEDBACK_DB=feedback-test','--persist-to',tmp], { cwd: root, env });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { logs += data; });
  let browser;
  try {
    for (let i=0;;i++) {
      if (server.exitCode !== null || i === 100) throw Error(`Pages dev failed: ${logs}`);
      if (await fetch(`${base}/support`).then(r => r.ok, ()=>false)) break;
      await sleep(200);
    }
    let nextIp = 100;
    async function post(route, value, status, extra = {}) {
      const response = await fetch(`${base}/api/feedback${route}`, {method:'POST',headers:{'content-type':'application/json',connection:'close','CF-Connecting-IP':`192.0.2.${nextIp++}`,...extra},body:JSON.stringify(value)});
      assert.equal(response.status,status,`${route}: expected ${status}, got ${response.status}`);
      assert.match(response.headers.get('cache-control'), /no-store/);
      return response.json();
    }
    const issue = async (value = sample) => {
      const issued = await post('/context',value,201);
      assert.equal(issued.expires_in,900);
      assert.match(issued.code,/^[a-f0-9]{64}$/);
      return issued.code;
    };
    const form = (data={}) => ({category:'bug',description:'Synthetic E2E report',request_id:randomUUID(),...data});
    const code = await issue();
    const concurrent = await Promise.all([0,1].map(() => fetch(`${base}/api/feedback/context/exchange`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})})));
    assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,404]);
    const attached = await concurrent.find(r=>r.ok).json();
    assert.deepEqual(attached.diagnostics,sample.diagnostics && {id:sample.diagnostics.id,events:[{type:'connection_lost',ago_ms:30}]});
    for (const k of Object.keys(sample).filter(k=>!['schema_version','account_id','diagnostics'].includes(k))) assert.equal(String(attached.context[k]),String(sample[k]),k);
    assert.ok(!JSON.stringify(attached).includes('private-'));
    const submitted = form({attachment_token:attached.attachment_token,include_diagnostics:true,nickname:'Edited Pilot',contact:'qa@example.invalid'});
    const ticket = await post('',submitted,201);
    assert.match(ticket.ticket_number,/^ACC-/);
    assert.deepEqual(await post('',submitted,201),ticket);
    assert.equal((await post('',form({attachment_token:attached.attachment_token}),409)).error,'attachment_unavailable');

    const old = await issue({schema_version:99,nickname:'Legacy',build_number:'42',ping_ms:'invalid',region:null,extra:'old payload'});
    const partial = await post('/context/exchange',{code:old},200);
    assert.equal(partial.context.nickname,'Legacy');
    assert.equal(partial.context.ping_ms,undefined);
    assert.equal(partial.diagnostics,null);
    const expiredCode = await issue({nickname:'Expired Pilot'});
    const codeHash = createHash('sha256').update(expiredCode).digest('hex');
    sql('--command',`UPDATE feedback_pending SET expires_at=0 WHERE code_hash='${codeHash}'`);
    await post('/context/exchange',{code:expiredCode},404);
    const keepMetadata = await post('/context/exchange',{code:await issue()},200);
    const noDiagnostics = await post('',form({attachment_token:keepMetadata.attachment_token,nickname:''}),201);
    const manual = await post('',form({category:'idea'}),201);
    for (const bad of [form({category:'other'}),form({description:'  '}),form({description:'a'.repeat(4001)}),form({contact:'a'.repeat(161)}),form({request_id:'invalid'})]) await post('',bad,400);
    const invalid = await fetch(`${base}/api/feedback`,{method:'POST',headers:{'content-type':'application/json'},body:'{'});
    assert.equal(invalid.status,400);
    const oversized = await fetch(`${base}/api/feedback`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({unused:'a'.repeat(65536)})});
    assert.equal(oversized.status,413);
    await post('',form(),403,{Origin:'https://example.invalid'});
    for (const url of ['/api/feedback','/api/feedback/context','/api/feedback/context/exchange','/api/feedback/inbox']) {
      const response = await fetch(base+url);
      assert.ok([404,405].includes(response.status),url);
      assert.ok(!(await response.text()).includes(ticket.ticket_number));
    }
    let limited;
    for (let i=0;i<80;i++) {
      const response = await fetch(`${base}/api/feedback/context`,{method:'POST',headers:{'content-type':'application/json','CF-Connecting-IP':'192.0.2.254'},body:'{}'});
      if (response.status===429) { limited=response;break; }
      assert.equal(response.status,201);
      await response.text();
    }
    assert.ok(limited?.headers.get('Retry-After'));

    browser = await chromium.launch(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {});
    const page = await browser.newPage({locale:'pl-PL',viewport:{width:360,height:720},extraHTTPHeaders:{'CF-Connecting-IP':'192.0.2.90'}});
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`${base}/support`);
    await page.locator('a[href="/feedback"]').first().click();
    await page.waitForURL(`${base}/feedback`);
    assert.equal(await page.locator('html').getAttribute('lang'),'pl');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    const send = async (category, text) => {
      await page.locator('select').selectOption(category);
      await page.locator('textarea').fill(text);
      await page.locator('button[type="submit"]').click();
    };
    const ticketVisible = async () => {
      const status = page.locator('#feedback-status');
      await status.filter({hasText:/ACC-[A-F0-9]+/}).waitFor({timeout:5000}).catch(async () => {
        assert.fail(await status.textContent());
      });
    };
    await send('note','Browser manual E2E');
    await ticketVisible();
    const browserCode = await issue();
    await page.goto(`${base}/feedback?test=context#ctx=${browserCode}`);
    await page.waitForURL(`${base}/feedback?test=context`);
    await page.waitForFunction(()=>[...document.querySelectorAll('input')].some(input=>input.value==='Pilot One'));
    assert.ok(await page.getByText('Quest 3',{exact:true}).isVisible());
    assert.equal(await page.locator('#feedback-nickname').getAttribute('maxlength'),'64');
    await page.getByText(/Gra już przekazała dane/).waitFor();
    assert.match(await page.locator('#feedback-diagnostics-preview').textContent(),/connection_lost/);
    await page.locator('#feedback-nickname').fill('Browser Pilot');
    assert.ok(!(await page.locator('#feedback-include-diagnostics').isChecked()));
    await page.locator('#feedback-include-diagnostics').check();
    await send('idea','Browser diagnostic E2E');
    await ticketVisible();
    const replay = page.waitForResponse(r=>r.url().endsWith('/context/exchange')&&r.status()===404);
    await page.goto(`${base}/feedback?test=replay#ctx=${browserCode}`);
    await page.waitForURL(`${base}/feedback?test=replay`);
    await replay;
    await send('bug','Browser replay fallback');
    await ticketVisible();
    await page.route('**/api/feedback/context/exchange',route=>route.abort());
    await page.goto(`${base}/feedback?test=offline#ctx=${await issue()}`);
    await page.waitForURL(`${base}/feedback?test=offline`);
    await send('bug','Browser network fallback');
    await ticketVisible();
    await page.unroute('**/api/feedback/context/exchange');

    await page.setExtraHTTPHeaders({'CF-Connecting-IP':'192.0.2.91'});
    const retries = [];
    const lostResponse = async route => {
      retries.push(route.request().postDataJSON());
      const actual = await route.fetch();
      assert.equal(actual.status(),201);
      if (retries.length === 1) await route.abort();
      else await route.fulfill({response:actual});
    };
    await page.route('**/api/feedback',lostResponse);
    await page.goto(`${base}/feedback?test=retry`);
    await send('note','Browser lost response retry');
    await page.getByRole('button',{name:'Ponów wysyłanie'}).click();
    await ticketVisible();
    assert.equal(retries.length,2);
    assert.deepEqual(retries[0],retries[1]);
    await page.unroute('**/api/feedback',lostResponse);

    const exchange = page.waitForResponse(r=>r.url().endsWith('/context/exchange')&&r.status()===200);
    await page.goto(`${base}/feedback?test=expired-attachment#ctx=${await issue()}`);
    const {attachment_token:expiredToken} = await (await exchange).json();
    await page.locator('#feedback-include-diagnostics').check();
    const hash = createHash('sha256').update(expiredToken).digest('hex');
    sql('--command',`UPDATE feedback_pending SET expires_at=0 WHERE attachment_hash='${hash}'`);
    const resends = [];
    await page.route('**/api/feedback',route=>{ resends.push(route.request().postDataJSON()); return route.continue(); });
    await send('bug','Browser expired attachment resend');
    await page.getByRole('button',{name:'Wyślij bez danych gry'}).click();
    await ticketVisible();
    assert.equal(resends.length,2);
    assert.equal(resends[0].request_id,resends[1].request_id);
    assert.ok(resends[0].include_diagnostics);
    assert.ok(!('attachment_token' in resends[1] || 'nickname' in resends[1] || 'include_diagnostics' in resends[1]));
    assert.deepEqual(errors,[]);

    const rows = sql('--command','SELECT * FROM feedback_inbox');
    const row = rows.find(row=>Object.values(row).includes(ticket.ticket_number));
    assert.ok(row, 'ticket is in private inbox');
    const detail = JSON.stringify(row);
    for (const value of ['Edited Pilot', sample.diagnostics.id,'connection_lost','qa@example.invalid']) assert.ok(detail.includes(value),value);
    for (const value of ['private-token','private-log','private-other-player','private-event',code,attached.attachment_token]) assert.ok(!detail.includes(value),value);
    for (const ticket of [noDiagnostics,manual]) assert.ok(!JSON.stringify(rows.find(row=>Object.values(row).includes(ticket.ticket_number))).includes(sample.diagnostics.id));
    const browserRow = rows.find(row=>Object.values(row).includes('Browser diagnostic E2E'));
    assert.ok(JSON.stringify(browserRow).includes('Browser Pilot'));
    assert.ok(JSON.stringify(browserRow).includes(sample.diagnostics.id));
    assert.equal(rows.filter(row=>row.description==='Browser lost response retry').length,1);
    const resent = rows.filter(row=>row.description==='Browser expired attachment resend');
    assert.equal(resent.length,1);
    assert.equal(resent[0].nickname,null);
    assert.equal(resent[0].context_json,null);
    assert.equal(resent[0].diagnostics_json,null);
    for (const value of [code,browserCode,attached.attachment_token,submitted.description,submitted.contact]) assert.ok(!logs.includes(value),'private value not written to access log');
    console.log('PASS: real Pages + D1 + Chromium feedback E2E');
  } finally {
    await browser?.close();
    if (server.exitCode === null) { server.kill(); await once(server,'exit'); }
  }
}
run().catch(error=>{ console.error(error); process.exitCode=1; }).finally(()=>rmSync(tmp,{recursive:true,force:true}));
