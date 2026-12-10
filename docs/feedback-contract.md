# ACCRETION feedback — game integration

The game needs only the public context endpoint and the browser link. No login, account identifier, authentication token or game secret is used. Treat responses and the context URL as sensitive; do not print them, send them to analytics, or save them for later.

## Cockpit → browser

1. Show the player what the game is about to send, allow nickname editing, and ask for confirmation. The diagnostics option starts **off**. If declined, omit `diagnostics` entirely. Build it from a small, purpose-built event buffer; never send raw logs, messages, room/session IDs, account IDs, or information about other players.
2. `POST https://accretionvr.com/api/feedback/context` with `Content-Type: application/json`. Suggested v1 payload (all fields optional):

```json
{
  "schema_version": 1,
  "nickname": "Pilot One",
  "game_version": "0.3.8",
  "build_number": 216,
  "protocol_version": 9,
  "quest_model": "Quest 3",
  "language": "pl-PL",
  "utc": "2026-12-10T09:00:00Z",
  "region": "eu",
  "screen": "cockpit",
  "mode": "tdm",
  "session_role": "host",
  "ping_ms": 42,
  "error_code": "TIMEOUT",
  "diagnostics": {
    "id": "ca65dc19-2251-4bdf-b39e-f1eebc3dedec",
    "events": [{"type": "connection_lost", "ago_ms": 30}]
  }
}
```

3. On HTTP `201`, expect `{ "code": "<64 lowercase hex characters>", "expires_in": 900 }`. Open `https://accretionvr.com/feedback#ctx=KOD` in the system browser immediately. Do not put the code in a query or a path. If offline, timeout, non-201 or malformed response, offer/open the plain `https://accretionvr.com/feedback`; do not block access to the manual form. Do not POST after the player cancels.

### Compatibility and event rules

Send the known fields only; omit unknown values rather than placeholders. `schema_version` describes the feedback wire format; `protocol_version` describes the game protocol. Neither game version nor build nor game protocol gates feedback. The server drops unrecognized or invalid fields while using the known ones. Use UTC ISO 8601 with `Z`; use integer milliseconds for `ping_ms` and `ago_ms`. Send stable short codes for game state, not display labels containing names or user-supplied values. Optional diagnostics ID must be a fresh random UUIDv4 per capture (never use an installation/account/device ID); the server can generate it if omitted. Use up to 12 recent events from the last 300 seconds, with type `app_start`, `screen_changed`, `session_started`, `session_ended`, `connection_lost`, `connection_restored`, or `error_shown`. Events contain `type` and `ago_ms` only; no free text or nested metadata.

## Browser → private inbox

The web page removes the fragment before using `POST /api/feedback/context/exchange` with `{ "code": "…" }`. The code is single-use, expires after 15 minutes, and is not required for a manual submission. The response includes filtered `context`, optional `diagnostics` and a temporary `attachment_token` (valid for two hours after exchange). The browser previews data the game already transferred, lets players edit the nickname (max 64 characters) and remove the attachment, and requires a separate checkbox to save the event list with the ticket. No game code needs to call exchange or submit. Unsubmitted data becomes unusable at expiry; deletion from the live database occurs on the next admitted feedback API request, not on a timer.

The page sends `POST /api/feedback` with `category` (`bug`, `note`, `idea`), `description`, optional `contact`, a random `request_id`, and optional attachment fields. Success is `201` with `ticket_number`. A missing, expired or rejected attachment does not prevent manual submission. A retried unchanged submission with the same request ID returns the same ticket number. The page never puts a code or form contents in a request URL.

### Operator

Use the authenticated Cloudflare D1 console for `accretion-feedback-production`, view `feedback_inbox`; there is no public retrieval API. Limit console access to authorized operators. Do not enable body logging, session replay, or third-party analytics on these routes. The submitted description/contact are private support data. The migration is `migrations/0001_feedback.sql`; `node tools/check-feedback.cjs` uses disposable local D1 and Chromium (installed Wrangler and Playwright required). A game build and headset acceptance are a separate step: test cancel, offline/manual fallback, successful transfer, optional diagnostics, expired link, and an older build with only a subset of fields.
