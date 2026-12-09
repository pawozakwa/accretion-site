'use strict';
// Optional read-only source integration: all SQL writes target :memory:, never production.
module.exports = async function backendFixtures(repo, now) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const {pathToFileURL} = require('node:url');
  const {DatabaseSync} = require('node:sqlite');
  assert.ok(repo && path.isAbsolute(repo), 'Supply an absolute backend repository path');
  const service = path.join(repo, 'services/player-activity');
  const {default: worker, publicCommunity, recordMinute} = await import(pathToFileURL(path.join(service, 'src/index.mjs')));
  const sqlite = new DatabaseSync(':memory:');
  const migrations = path.join(service, 'migrations');
  for (const file of fs.readdirSync(migrations).filter(f => /^\d{4}_.+\.sql$/.test(f)).sort()) sqlite.exec(fs.readFileSync(path.join(migrations, file), 'utf8'));
  const DB = {prepare(sql) {
    const bound = (args = []) => ({bind: (...values) => bound(values),
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return {results: sqlite.prepare(sql).all(...args)}; },
      async run() { return {meta: {changes: Number(sqlite.prepare(sql).run(...args).changes)}}; },
      async execute() { const s = sqlite.prepare(sql); return s.columns().length ? {results: s.all(...args)} : s.run(...args); }});
    return bound();
  }, async batch(statements) {
    sqlite.exec('BEGIN');
    try { const result = []; for (const s of statements) result.push(await s.execute()); sqlite.exec('COMMIT'); return result; }
    catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  }};
  const env = {DB, ENVIRONMENT: 'test', IDENTITY_HMAC_KEY: 'site-contract-test-only-not-a-secret-32',
    ANONYMOUS_PRESENCE_ENABLED: 'true', PUBLIC_READ_ENABLED: 'true'};
  const fixtures = [];
  const capture = async label => fixtures.push({label, data: await publicCommunity(env, now)});
  const realNow = Date.now;
  try {
    Date.now = () => now;
    await capture('cold start');
    await recordMinute(env, now - 60000); await capture('genuine empty minute, no global zero');
    const put = async (endpoint, body) => {
      const response = await worker.fetch(new Request('https://local.invalid/v1/anonymous/' + endpoint, {
        method: 'PUT', headers: {'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1'}, body: JSON.stringify(body)
      }), env);
      assert.equal(response.status, 200, await response.text());
    };
    for (let i = 0; i < 3; i++) {
      const install_id = String(i + 1).repeat(32);
      await put('install-presence', {install_id, run_id: 'test-run', sequence: 1, state: i ? 'room' : 'menu', ...(i ? {region: 'eu'} : {})});
      await put('public-rooms', {install_id, run_id: 'test-run', sequence: 1, owner_token: 'a'.repeat(64), region: 'eu',
        compatibility: 'test-release', session_name: `Ikaros_HOST_TDM_${String(i + 1).repeat(32)}`,
        mode: ['WAVE', 'TDM', 'Cargo'][i], players: i + 1, capacity: 4, open: i !== 2, public: true, multiplayer: true});
    }
    // Record the next minute after the genuine empty sample.
    sqlite.prepare("DELETE FROM population_recommendations WHERE scope='anonymous-installations'").run();
    await recordMinute(env, now); await capture('menu, room and all three mode aggregates');
    // Isolated historical samples exercise the actual recommendation algorithm, not a copied projection.
    const scope = 'anonymous-installations';
    const insert = sqlite.prepare('INSERT INTO population_minutes(scope,minute,quality,online_multiplayer,public_rooms,joinable_rooms,open_seats,by_mode) VALUES (?,?,?,?,?,?,?,?)');
    const day = Math.floor(now / 86400000) * 86400000;
    sqlite.exec('BEGIN');
    for (let d = 14; d > 0; d--) for (let m = 0; m < 1440; m++) {
      const active = m >= 19 * 60 && m < 21 * 60;
      insert.run(scope, day - d * 86400000 + m * 60000, 'estimated', active ? 3 : 0, null, null, null, '[]');
    }
    sqlite.exec('COMMIT');
    sqlite.prepare('DELETE FROM population_recommendations WHERE scope=?').run(scope);
    await recordMinute(env, now);
    const historical = await publicCommunity(env, now);
    assert.equal(historical.recommendation.status, 'ready');
    assert.equal(historical.recommendation.healthy_days, 14);
    fixtures.push({label: 'actual 14-day evidence-gated recommendation', data: historical});
    sqlite.prepare('UPDATE anonymous_install_leases SET expires_at=0').run();
    sqlite.prepare('UPDATE anonymous_public_rooms SET expires_at=0').run();
    await capture('expired live leases, preserved sampled record');
    return fixtures;
  } finally { Date.now = realNow; sqlite.close(); }
};
