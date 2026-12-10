-- Private D1 binding FEEDBACK_DB only. No public read endpoint.
CREATE TABLE feedback_pending (
  id INTEGER PRIMARY KEY,
  code_hash TEXT UNIQUE,
  attachment_hash TEXT UNIQUE,
  context_json TEXT NOT NULL,
  diagnostics_json TEXT,
  expires_at INTEGER NOT NULL,
  CHECK ((code_hash IS NOT NULL) != (attachment_hash IS NOT NULL))
);
CREATE INDEX feedback_pending_expiry ON feedback_pending(expires_at);

CREATE TABLE feedback_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_number TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'note', 'idea')),
  description TEXT NOT NULL,
  contact TEXT,
  nickname TEXT,
  context_json TEXT,
  diagnostics_json TEXT,
  attachment_hash TEXT UNIQUE
);

CREATE TABLE feedback_rate_limits (
  key_hash TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX feedback_rate_expiry ON feedback_rate_limits(expires_at);

-- Owner panel: inspect this view in the private Cloudflare D1 console.
CREATE VIEW feedback_inbox AS
SELECT ticket_number, created_at, category, description, contact, nickname,
       context_json, diagnostics_json
FROM feedback_tickets ORDER BY created_at DESC, id DESC;
