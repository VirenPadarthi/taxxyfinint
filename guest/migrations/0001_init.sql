-- TAXXY guest backend schema (Cloudflare D1 / SQLite).
-- Everything here is temporary, session-scoped state. There are no accounts.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                     -- random 128-bit id, never sent to the browser
  token_hash TEXT UNIQUE,                  -- SHA-256 of the bearer credential; NULLed on revoke
  mode TEXT NOT NULL CHECK (mode IN ('demo', 'real')),
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired', 'deleting', 'deleted')),
  provider TEXT NOT NULL,                  -- document provider fixed for this session
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  idle_expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  cleanup_attempts INTEGER NOT NULL DEFAULT 0,
  cleanup_next_at INTEGER,
  purge_after INTEGER                      -- tombstone removal time (final storage re-sweep)
);
CREATE INDEX IF NOT EXISTS sessions_status_idle ON sessions (status, idle_expires_at);
CREATE INDEX IF NOT EXISTS sessions_status_abs ON sessions (status, absolute_expires_at);
CREATE INDEX IF NOT EXISTS sessions_cleanup ON sessions (status, cleanup_next_at);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pdf', 'image', 'text', 'csv', 'xlsx')),
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('upload', 'sample')),
  sample_id TEXT,
  ref_prefix TEXT NOT NULL,                -- A, B, C... used in citation refs (A1, A2)
  status TEXT NOT NULL CHECK (status IN ('queued', 'parsing', 'analyzing', 'ready', 'failed', 'cancelled')),
  error_code TEXT,
  page_count INTEGER,
  sheet_count INTEGER,
  doc_type TEXT,
  summary TEXT,
  result_source TEXT CHECK (result_source IN ('live', 'precomputed')),
  provider TEXT,
  model TEXT,
  text_source TEXT,                        -- 'parsed' | 'model_transcription' | 'none'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_session ON documents (session_id, created_at);

-- Source segments used for citations (pages, sheet row ranges, CSV row ranges).
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,                       -- S1, S2, ... unique within the session
  label TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('parsed', 'model_transcription')),
  text TEXT NOT NULL,
  UNIQUE (session_id, ref)
);
CREATE INDEX IF NOT EXISTS sources_doc ON sources (document_id);

CREATE TABLE IF NOT EXISTS fields (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('document', 'calculated', 'interpretation')),
  confidence REAL NOT NULL,
  source_ref TEXT,
  quote TEXT,
  verification TEXT NOT NULL,              -- see core/verify.ts
  formula TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS fields_doc ON fields (document_id, ord);

CREATE TABLE IF NOT EXISTS gaps (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  lease_owner TEXT,
  lease_until INTEGER,
  not_before INTEGER NOT NULL,
  outcome_uncertain INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_pick ON jobs (status, not_before);
CREATE INDEX IF NOT EXISTS jobs_session ON jobs (session_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  citations TEXT NOT NULL DEFAULT '[]',
  result_source TEXT NOT NULL CHECK (result_source IN ('live', 'precomputed')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_session ON chat_messages (session_id, created_at);

CREATE TABLE IF NOT EXISTS web_results (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('web', 'news')),
  provider TEXT NOT NULL,
  results TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Usage counters for quotas and the spending cap. Keys hold no document content;
-- per-client keys are HMACs of the client address with a daily-rotating input.
CREATE TABLE IF NOT EXISTS usage_counters (
  bucket TEXT NOT NULL,
  key TEXT NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, key)
);

-- Operator switches (set with `wrangler d1 execute`). Most restrictive of env and table wins.
CREATE TABLE IF NOT EXISTS operator_flags (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
