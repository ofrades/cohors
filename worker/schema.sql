-- D1 schema for the Cohors feedback inbox.
-- The public tables are the previous cohors-inbox schema, unchanged: live Tesouro
-- and Mohshoo apps keep the same message shapes and retention. The two collector
-- tables are an additive migration for the signed private protocol (PLAN §6).

-- Originals and answers are deleted after RETENTION_DAYS (default 90 days)
-- by the daily scheduled trigger (and lazily hidden on read once expired).
-- Answering extends expires_at to at least ANSWER_RETENTION_DAYS (default 30)
-- days after answered_at.

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 32),
  device_code_hash TEXT NOT NULL,
  text TEXT NOT NULL,
  page TEXT NOT NULL,
  app_version TEXT NOT NULL,
  language TEXT NOT NULL,
  reply_email TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'collected', 'answered')),
  created_at TEXT NOT NULL,
  collected_at TEXT,
  task_key TEXT,
  answer_text TEXT,
  answered_at TEXT,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_device
  ON messages (device_code_hash, expires_at, created_at);

CREATE INDEX IF NOT EXISTS idx_messages_status
  ON messages (status, expires_at, created_at);

CREATE INDEX IF NOT EXISTS idx_messages_expires
  ON messages (expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 0),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires
  ON rate_limits (expires_at);

-- Replay protection: every private request inserts (key_id, nonce) as the first
-- statement of its batch, so a duplicate aborts the batch. Rows expire after the
-- validity window plus a margin and are purged on schedule.
CREATE TABLE IF NOT EXISTS collector_nonces (
  key_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (key_id, nonce)
);

CREATE INDEX IF NOT EXISTS idx_collector_nonces_expires
  ON collector_nonces (expires_at);

-- Lost replies: a retry with a fresh nonce but the same operation ID returns the
-- stored result without a second mutation, as long as the request digest matches.
-- Receipts live exactly as long as the message they belong to.
CREATE TABLE IF NOT EXISTS collector_receipts (
  operation_id TEXT PRIMARY KEY,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collector_receipts_expires
  ON collector_receipts (expires_at);
