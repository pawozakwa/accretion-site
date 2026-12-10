const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[0-9a-f]{64}$/;
const EVENTS = new Set(['app_start', 'screen_changed', 'session_started', 'session_ended',
  'connection_lost', 'connection_restored', 'error_shown']);
const LIMITS = { context: [6, 30], exchange: [20, 60], submit: [5, 10] };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (status, error) => { throw { status, error }; };
const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', ...(status === 429 ? { 'Retry-After': '3600' } : {}) }
});
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),
  byte => byte.toString(16).padStart(2, '0')).join('');
async function hash(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
}
function text(value, max, pattern) {
  return typeof value === 'string' && value.length <= max &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) &&
    (!pattern || pattern.test(value)) ? value.trim() : undefined;
}
function sanitize(input) {
  const context = {};
  // Stable code formats preserve compatibility without accepting arbitrary prose.
  const code = /^[A-Za-z0-9][A-Za-z0-9_.:+/-]*$/;
  const fields = { nickname: [64], game_version: [40, code],
    quest_model: [40, /^[A-Za-z0-9][A-Za-z0-9_.+ -]*$/], language: [35, /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/],
    region: [24, code], screen: [48, code], mode: [32, code],
    session_role: [24, code], error_code: [64, code] };
  for (const [key, [max, pattern]] of Object.entries(fields)) {
    const value = text(input[key], max, pattern);
    if (value !== undefined && value !== '') context[key] = value;
  }
  for (const key of ['schema_version', 'build_number', 'protocol_version', 'ping_ms']) {
    const value = input[key];
    if (Number.isSafeInteger(value) && value >= 0 && value <= (key === 'ping_ms' ? 60000 : 2147483647)) {
      context[key] = value;
    }
  }
  if (typeof input.utc === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(input.utc) &&
      Number.isFinite(Date.parse(input.utc)) &&
      new Date(input.utc).toISOString().slice(0, 19) === input.utc.slice(0, 19)) context.utc = input.utc;
  let diagnostics = null;
  if (object(input.diagnostics) && Array.isArray(input.diagnostics.events)) {
    const events = input.diagnostics.events.slice(0, 12).filter(event => object(event) &&
      EVENTS.has(event.type) && Number.isInteger(event.ago_ms) &&
      event.ago_ms >= 0 && event.ago_ms <= 300000)
      .map(({ type, ago_ms }) => ({ type, ago_ms }));
    if (events.length) diagnostics = {
      id: typeof input.diagnostics.id === 'string' && UUID.test(input.diagnostics.id)
        ? input.diagnostics.id.toLowerCase() : crypto.randomUUID(), events
    };
  }
  return { context, diagnostics };
}
async function body(request, max) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) fail(415, 'json_required');
  if (Number(request.headers.get('Content-Length')) > max) fail(413, 'body_too_large');
  if (!request.body) fail(400, 'invalid_request');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); fail(413, 'body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!object(value)) fail(400, 'invalid_request');
    return value;
  } catch { fail(400, 'invalid_request'); }
}
async function rateLimit(db, request, url, route, now) {
  // Never trust forwarded headers as an IP substitute. Shared fallback is local-only.
  const ip = request.headers.get('CF-Connecting-IP') ||
    (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'local' : null);
  if (!ip) fail(503, 'service_unavailable');
  const statements = [];
  for (const [index, seconds] of [60, 3600].entries()) {
    const bucket = Math.floor(now / seconds);
    const key = await hash(`${route}:${seconds}:${bucket}:${ip}`);
    statements.push(db.prepare(`INSERT INTO feedback_rate_limits(key_hash, hits, expires_at)
      VALUES (?, 1, ?) ON CONFLICT(key_hash) DO UPDATE SET hits = hits + 1
      WHERE hits < ? RETURNING hits`).bind(key, (bucket + 1) * seconds, LIMITS[route][index]));
  }
  const results = await db.batch(statements);
  if (results.some(result => !result.results?.length)) fail(429, 'rate_limited');
}

export async function onRequest({ request, env }) {
  try {
    const url = new URL(request.url);
    const route = { '/api/feedback': 'submit', '/api/feedback/context': 'context',
      '/api/feedback/context/exchange': 'exchange' }[url.pathname];
    if (!route) fail(404, 'not_found');
    if (request.method !== 'POST') fail(405, 'method_not_allowed');
    if (request.url.includes('?')) fail(400, 'query_not_allowed');
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin) fail(403, 'origin_not_allowed');
    const db = env.FEEDBACK_DB;
    if (!db) fail(503, 'service_unavailable');
    const now = Math.floor(Date.now() / 1000);
    await rateLimit(db, request, url, route, now);
    // Pending payloads disappear on the next API request, even after an idle period.
    await db.batch([
      db.prepare('DELETE FROM feedback_pending WHERE expires_at <= ?').bind(now),
      db.prepare('DELETE FROM feedback_rate_limits WHERE expires_at <= ?').bind(now)
    ]);
    const input = await body(request, route === 'submit' ? 24576 : 16384);
    if (route === 'context') {
      const { context, diagnostics } = sanitize(input);
      const code = randomToken();
      await db.prepare(`INSERT INTO feedback_pending(code_hash, context_json, diagnostics_json, expires_at)
        VALUES (?, ?, ?, ?)`).bind(await hash(code), JSON.stringify(context),
        diagnostics ? JSON.stringify(diagnostics) : null, now + 900).run();
      return reply(201, { code, expires_in: 900 });
    }
    if (route === 'exchange') {
      if (typeof input.code !== 'string' || !TOKEN.test(input.code)) fail(404, 'context_unavailable');
      const token = randomToken();
      const record = await db.prepare(`UPDATE feedback_pending SET code_hash = NULL,
        attachment_hash = ?, expires_at = ? WHERE code_hash = ? AND expires_at > ?
        RETURNING context_json, diagnostics_json`).bind(await hash(token), now + 7200,
        await hash(input.code), now).first();
      if (!record) fail(404, 'context_unavailable');
      return reply(200, { context: JSON.parse(record.context_json),
        diagnostics: record.diagnostics_json ? JSON.parse(record.diagnostics_json) : null,
        attachment_token: token });
    }
    if (!['bug', 'note', 'idea'].includes(input.category) ||
        typeof input.description !== 'string' || !input.description.trim() ||
        input.description.length > 4000 || /[\u0000\u000b\u000c]/.test(input.description) ||
        typeof input.request_id !== 'string' || !UUID.test(input.request_id)) fail(400, 'invalid_request');
    const contact = input.contact === undefined ? null : text(input.contact, 160);
    const nickname = input.nickname === undefined ? null : text(input.nickname, 64);
    if (contact === undefined) fail(400, 'invalid_contact');
    if (nickname === undefined) fail(400, 'invalid_nickname');
    const requestId = input.request_id.toLowerCase();
    const previous = await db.prepare('SELECT ticket_number FROM feedback_tickets WHERE request_id = ?')
      .bind(requestId).first();
    if (previous) return reply(201, previous);
    const attached = input.attachment_token !== undefined;
    if (attached && (typeof input.attachment_token !== 'string' || !TOKEN.test(input.attachment_token))) {
      fail(409, 'attachment_unavailable');
    }
    const attachmentHash = attached ? await hash(input.attachment_token) : null;
    const ticket = `ACC-${crypto.randomUUID().toUpperCase()}`;
    const prefix = `INSERT INTO feedback_tickets(ticket_number, request_id, created_at,
      category, description, contact, nickname, context_json, diagnostics_json, attachment_hash)`;
    const values = [ticket, requestId, now, input.category, input.description.trim(), contact];
    const insert = attached
      ? db.prepare(`${prefix} SELECT ?, ?, ?, ?, ?, ?,
          CASE WHEN ? THEN ? ELSE json_extract(context_json, '$.nickname') END,
          json_remove(context_json, '$.nickname'), CASE WHEN ? THEN diagnostics_json ELSE NULL END,
          attachment_hash FROM feedback_pending WHERE attachment_hash = ? AND expires_at > ?
          ON CONFLICT DO NOTHING`).bind(...values, input.nickname !== undefined ? 1 : 0,
          nickname, input.include_diagnostics === true ? 1 : 0, attachmentHash, now)
      : db.prepare(`${prefix} VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
          ON CONFLICT DO NOTHING`).bind(...values, nickname);
    // D1 batch is one transaction: insert first, consume only for its winning ticket.
    const results = await db.batch([insert,
      db.prepare(`DELETE FROM feedback_pending WHERE attachment_hash = ? AND EXISTS
        (SELECT 1 FROM feedback_tickets WHERE request_id = ? AND attachment_hash = ?)`)
        .bind(attachmentHash, requestId, attachmentHash),
      db.prepare('SELECT ticket_number FROM feedback_tickets WHERE request_id = ?').bind(requestId)
    ]);
    const saved = results[2].results?.[0];
    if (!saved) fail(attached ? 409 : 503, attached ? 'attachment_unavailable' : 'service_unavailable');
    return reply(201, saved);
  } catch (error) {
    // No request payloads, tokens, contact details, IPs, or database errors in logs/responses.
    return reply(error?.status || 503, { error: error?.error || 'service_unavailable' });
  }
}
