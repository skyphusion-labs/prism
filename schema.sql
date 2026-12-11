-- Chat history. One row per call to /api/chat.
--
-- user_email is set from the Cf-Access-Authenticated-User-Email header
-- injected by Cloudflare Access; local dev defaults to 'anonymous'.
--
-- model_type is 'chat' | 'image' | 'tts' | 'video'. Drives output rendering
-- on the client and dispatch logic on the server.
--
-- For model_type='video', the row is created with status='pending' and a
-- job_id pointing at the upstream provider's operation. The frontend polls
-- /api/job/:id, which advances the row to 'done' (downloading the bytes
-- into R2 + recording the output_artifact) or 'failed' (recording the error
-- in job_error).
--
-- output holds text for chat models, '' for image/tts/video.
-- output_artifact is JSON { key, mime, type } pointing to an R2 object for
-- non-text outputs (generated images, generated audio, generated video).
--
-- attachments is a JSON array as documented in the worker; audio attachments
-- store only the transcript, the raw audio is dropped.

CREATE TABLE IF NOT EXISTS chats (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_email        TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  model             TEXT NOT NULL,
  model_type        TEXT NOT NULL DEFAULT 'chat',
  system_prompt     TEXT,
  user_input        TEXT NOT NULL,
  output            TEXT NOT NULL DEFAULT '',
  output_artifact   TEXT,
  attachments       TEXT,
  tokens_in         INTEGER,
  tokens_out        INTEGER,
  latency_ms        INTEGER,
  ai_gateway_log_id TEXT,
  status            TEXT NOT NULL DEFAULT 'done',
  job_id            TEXT,
  job_provider      TEXT,
  job_error         TEXT,
  job_started_at    TEXT,
  retrieved_context TEXT,
  -- Multi-turn (v0.10.0): chats with the same conversation_id form one thread.
  -- turn_index is monotonically increasing within a conversation.
  -- For backward compat, legacy rows are backfilled as conversation_id='legacy-<id>', turn_index=0.
  conversation_id   TEXT,
  turn_index        INTEGER,
  -- prism#258: estimated list-price cost of a chat turn, USD. NULL when unpriced
  -- or not a done chat row (NULL is not 0). Display only. Existing databases get
  -- it from migrations/0006_chat_cost.sql.
  cost_usd          REAL
);

CREATE INDEX IF NOT EXISTS idx_chats_conversation
  ON chats(conversation_id, turn_index);

-- Compact state for multi-turn context (v0.175.7). Full transcript stays in
-- chats; this row holds a summary of older turns so the model path does not
-- re-send them. See src/conversation-context.ts.
CREATE TABLE IF NOT EXISTS conversation_compact (
  conversation_id     TEXT NOT NULL,
  user_email          TEXT NOT NULL,
  summary             TEXT NOT NULL,
  through_turn_index  INTEGER NOT NULL,
  keep_recent         INTEGER NOT NULL DEFAULT 2,
  model               TEXT NOT NULL,
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (conversation_id, user_email)
);

CREATE INDEX IF NOT EXISTS idx_conversation_compact_user
  ON conversation_compact(user_email);

CREATE INDEX IF NOT EXISTS idx_chats_user_created
  ON chats(user_email, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chats_pending
  ON chats(status, user_email) WHERE status = 'pending';

-- ---------- RAG: documents and chunks ----------
--
-- A document is one user-uploaded file (.txt or .md). Its raw bytes live
-- in R2 under the in/ prefix; this row tracks metadata. A document is
-- chunked at upload time and each chunk gets embedded and stored in
-- Vectorize. chunk rows link D1 text to Vectorize vector IDs so we can
-- do vector -> text lookups at retrieval time.
--
-- D1 doesn't honor PRAGMA foreign_keys, so the FK relationship below is
-- documentation only; the application code handles cascade-on-delete.

CREATE TABLE IF NOT EXISTS documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_email      TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  filename        TEXT NOT NULL,
  mime            TEXT NOT NULL,
  r2_key          TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  total_chars     INTEGER NOT NULL DEFAULT 0,
  chunk_count     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_documents_user_created
  ON documents(user_email, created_at DESC);

CREATE TABLE IF NOT EXISTS chunks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id     INTEGER NOT NULL,
  user_email      TEXT NOT NULL,
  chunk_index     INTEGER NOT NULL,
  text            TEXT NOT NULL,
  vector_id       TEXT NOT NULL,
  page            INTEGER,             -- for PDFs: the source page (1-indexed)
  sheet           TEXT,                -- for XLSX/XLS: the source sheet name
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chunks_doc    ON chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_vector ON chunks(vector_id);
CREATE INDEX IF NOT EXISTS idx_chunks_user   ON chunks(user_email);

-- ---------- Projects (v0.20.0) ----------
--
-- A project groups documents (and eventually conversations, in v0.20.1)
-- under a shared system prompt and retrieval scope. Documents can belong
-- to multiple projects via the project_documents join table.
--
-- system_prompt: when set, becomes the default system prompt for chats
-- created within this project. A per-turn system_prompt on the chat
-- request overrides this entirely (no append). Empty string and NULL
-- are equivalent semantically.
--
-- slug: derived from name at create time, used as a stable identifier
-- in URLs/storage. Auto-suffixed on collision per user_email
-- (mudd, mudd-2, mudd-3, ...). Renaming the project does not change the
-- slug, so frontends can safely use slug as a URL fragment.
--
-- Per-user scoping: all projects rows have a user_email; cross-user
-- access is enforced in application code (D1 doesn't honor FKs).

CREATE TABLE IF NOT EXISTS projects (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_email      TEXT NOT NULL,
  name            TEXT NOT NULL,
  slug            TEXT NOT NULL,
  description     TEXT,
  system_prompt   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_projects_user
  ON projects(user_email, created_at DESC);

-- Slug uniqueness is per-user, not global. Two different users can both
-- have a project slugged 'mudd'.
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_slug_user
  ON projects(user_email, slug);

-- ---------- Project membership (v0.20.0) ----------
--
-- Many-to-many: a document can live in multiple projects, a project
-- contains multiple documents. (project_id, document_id) is the natural
-- primary key. Both FK relationships cascade on delete via application
-- code (D1 ignores PRAGMA foreign_keys); deleting a project or document
-- cleans up its membership rows.
--
-- user_email lives on the projects and documents rows; this table doesn't
-- duplicate it. Cross-user membership is rejected by the route handlers
-- before insert.

CREATE TABLE IF NOT EXISTS project_documents (
  project_id      INTEGER NOT NULL,
  document_id     INTEGER NOT NULL,
  added_at        TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, document_id),
  FOREIGN KEY (project_id)  REFERENCES projects(id)  ON DELETE CASCADE,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_documents_doc
  ON project_documents(document_id);

-- ---------- Conversation -> project association (v0.20.2) ----------
--
-- Adds project_id to existing chats rows so a chat turn can record which
-- project (if any) it was sent within. Nullable: pre-v0.20.2 rows and any
-- chat started without an active project carry NULL.
--
-- "Move chat to project" updates all rows in a conversation_id atomically,
-- so within one conversation the project_id is uniform. The conversation
-- list endpoint reads project_id from the conversation's earliest turn and
-- exposes it on the row so the sidebar can render a project chip.
--
-- This is an ALTER, so it's NOT idempotent like the CREATE TABLE IF NOT
-- EXISTS additions above. wrangler d1 execute is idempotent at the
-- migration-run level but ALTER would error on re-run. To make this safe
-- to re-apply, the ALTER is wrapped in a check against PRAGMA table_info.
-- Cleanest path: a fresh schema.sql apply on a database that already has
-- this column is a no-op.

-- Idempotent column add. SQLite doesn't support IF NOT EXISTS on ALTER TABLE
-- ADD COLUMN, so we use a defensive pattern: try the ALTER, catch the
-- "duplicate column" error at the app layer. For schema.sql re-runs on
-- already-migrated DBs, the ALTER will fail with "duplicate column name"
-- and `wrangler d1 execute` will treat it as a non-fatal warning per
-- statement, continuing to the next. The CREATE INDEX below is naturally
-- idempotent via IF NOT EXISTS.
ALTER TABLE chats ADD COLUMN project_id INTEGER;

CREATE INDEX IF NOT EXISTS idx_chats_project
  ON chats(project_id, created_at DESC) WHERE project_id IS NOT NULL;

-- ---------- Discord ingestion (v0.20.3) ----------
--
-- project_messages stores raw Discord messages parsed from a DCE JSON export,
-- first-class, so the corpus can be re-chunked later (e.g. with an improved
-- chunker) without re-uploading the export. Retrieval does NOT read this
-- table; it reads chunks. This table exists purely for re-processing and
-- audit.
--
-- Tied to both the project (the import target) and the document (the uploaded
-- export file). Both cascade on delete via application code, consistent with
-- the rest of the schema (D1 ignores PRAGMA foreign_keys).

CREATE TABLE IF NOT EXISTS project_messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL,
  document_id   INTEGER NOT NULL,
  user_email    TEXT NOT NULL,
  message_id    TEXT NOT NULL,        -- Discord snowflake
  channel       TEXT NOT NULL,
  author        TEXT NOT NULL,        -- display name (nickname or name)
  author_id     TEXT,
  is_bot        INTEGER NOT NULL DEFAULT 0,
  sent_at       TEXT NOT NULL,        -- ISO8601
  content       TEXT NOT NULL,
  FOREIGN KEY (project_id)  REFERENCES projects(id)  ON DELETE CASCADE,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_messages_proj
  ON project_messages(project_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_project_messages_doc
  ON project_messages(document_id);

-- Chunk metadata for conversation/Discord chunks (v0.20.3). Reuses the
-- existing chunks table, adding nullable columns analogous to page/sheet.
-- Document chunks leave these NULL; Discord chunks populate them. v0.20.4
-- retrieval filters (author/channel/date) will read these columns.
--
-- ALTER TABLE ADD COLUMN is not idempotent in SQLite; re-applying schema.sql
-- on an already-migrated DB surfaces "duplicate column name" per statement,
-- which wrangler d1 execute treats as a non-fatal warning and continues past.
ALTER TABLE chunks ADD COLUMN channel       TEXT;
ALTER TABLE chunks ADD COLUMN authors       TEXT;   -- comma-joined distinct authors
ALTER TABLE chunks ADD COLUMN sent_at_start TEXT;   -- ISO8601 earliest message
ALTER TABLE chunks ADD COLUMN sent_at_end   TEXT;   -- ISO8601 latest message

-- ---------- Per-user preferences (v0.164.0) ----------
--
-- JSON blob keyed by Cloudflare Access email. Public demo deployments store
-- each visitor's AI Gateway slug and CF API token here so the worker itself
-- needs no GATEWAY_ID / CF_AIG_TOKEN secrets.

CREATE TABLE IF NOT EXISTS user_prefs (
  user_email  TEXT PRIMARY KEY,
  prefs_json  TEXT NOT NULL DEFAULT '{}',
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- First-party auth plane (v0.167.0, issue #80) ----------
--
-- Public-deployment accounts. In public mode (AUTH_MODE=public) the ownership
-- columns above (chats.user_email, documents.user_email, projects.user_email,
-- chunks.user_email, project_messages.user_email, user_prefs.user_email) hold
-- the opaque users.id string rather than a Cloudflare Access email; the column
-- name stays legacy and no existing row is migrated. See migrate-v0.167.0.sql
-- for the standalone delta and src/auth.ts / src/session.ts / src/rate-limit.ts
-- for the code that uses these.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_lc   TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  -- prism#259: when this account first got a finished output. Per-account, so it
  -- lives on this row and account deletion removes it. Set once. Existing
  -- databases get it from migrations/0007_funnel_counters.sql.
  first_output_at TEXT,
  -- prism#280: when the signup bot check (Turnstile) passed for this account.
  -- NULL means no check ran (made before the check, or on a deployment that
  -- leaves it off). Provisioning (prism#263) runs only for a non-NULL row.
  -- Existing databases get it from migrations/0008_signup_bot_check.sql.
  bot_checked_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS auth_attempts (
  bucket_key   TEXT PRIMARY KEY,
  count        INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL DEFAULT (datetime('now'))
);

-- prism#192: src/rate-limit.ts prunes this table on write (the csp_reports
-- pattern) so "transient IP processing" in the hosted privacy notice is true of
-- the code. The prune filters window_start; index it, exactly as
-- idx_csp_reports_received does for the other prune-on-write table.
CREATE INDEX IF NOT EXISTS idx_auth_attempts_window ON auth_attempts(window_start);

-- ---------- Funnel counters (prism#259) ----------
--
-- Durable daily aggregates for the signup-to-first-output baseline. One row per
-- UTC day. NO account id, IP, user agent, model id, conversation id or text, so
-- it survives account deletion because it names no one. Counts include bots
-- until the signup bot check lands. See docs/funnel-metrics.md.
CREATE TABLE IF NOT EXISTS funnel_daily (
  day           TEXT PRIMARY KEY,
  signups       INTEGER NOT NULL DEFAULT 0,
  first_outputs INTEGER NOT NULL DEFAULT 0,
  ttfo_lt_1m    INTEGER NOT NULL DEFAULT 0,
  ttfo_1_5m     INTEGER NOT NULL DEFAULT 0,
  ttfo_5_30m    INTEGER NOT NULL DEFAULT 0,
  ttfo_30m_24h  INTEGER NOT NULL DEFAULT 0,
  ttfo_ge_24h   INTEGER NOT NULL DEFAULT 0
);
-- 0004: CSP violation collector (fleet-chezmoi#1646).
--
-- Two tables, and the split is the point. `csp_report_buckets` is a rate-limit
-- counter and could have reused `auth_attempts`, which already has exactly this
-- shape and a prefixed bucket-key namespace. It deliberately does not.
--
-- WHY: the collector's write endpoint is UNAUTHENTICATED by construction, because
-- browsers post CSP reports without credentials. Pointing an unauthenticated
-- public write path at the same table the LOGIN limiter depends on means a flood
-- against the collector contends with sign-in. One extra table is a cheap price
-- for not coupling a public write path to the auth path.
--
-- Apply to an existing database with:
--   npx wrangler d1 execute skyphusion-llm --remote --file=migrations/0004_csp_reports.sql
-- Fresh databases get this from schema.sql.

-- Collected violations. Every column is a BOUNDED projection of an
-- attacker-controlled report body; nothing is stored verbatim.
--
-- NOT STORED, deliberately: `script-sample`. It can carry fragments of inline
-- script from a page that handles a credential, and a violation is diagnosable
-- from the directive plus the blocked URI without it.
CREATE TABLE IF NOT EXISTS csp_reports (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at         TEXT NOT NULL DEFAULT (datetime('now')),
  -- document_uri is stored with query and fragment STRIPPED. The SPA puts
  -- nothing in URLs (measured), so this costs nothing today and stops the
  -- collector becoming the first place a URL-borne value is persisted.
  document_uri        TEXT,
  referrer            TEXT,
  violated_directive  TEXT,
  effective_directive TEXT,
  blocked_uri         TEXT,
  disposition         TEXT,
  status_code         INTEGER,
  source_file         TEXT,
  line_number         INTEGER,
  column_number       INTEGER
);

-- Read path is operator-only and deliberately has no HTTP endpoint: there is no
-- admin role on this product, so an authenticated read route would let any
-- signed-up user read operator diagnostics from a credential-handling page.
-- Operators query with:
--   npx wrangler d1 execute skyphusion-llm --remote \
--     --command "SELECT received_at, effective_directive, blocked_uri, document_uri
--                FROM csp_reports ORDER BY id DESC LIMIT 50;"
CREATE INDEX IF NOT EXISTS idx_csp_reports_received ON csp_reports(received_at);

-- Rate-limit buckets for the collector, isolated from auth_attempts per the note
-- above. `dropped` is what makes shedding VISIBLE: without it a rate-limited
-- estate and a quiet one produce an identical empty table.
CREATE TABLE IF NOT EXISTS csp_report_buckets (
  bucket_key   TEXT PRIMARY KEY,
  count        INTEGER NOT NULL DEFAULT 0,
  dropped      INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL DEFAULT (datetime('now'))
);

-- prism#263: plane account closes that could not be delivered at account deletion. The usr_ id
-- and a date, NOTHING else (no username, no key, no prefs): the privacy notice says so. Retried
-- a few rows at a time on signup and login (prism has no cron); a row goes on a 200 or 404 from
-- the plane. Existing databases get it from migrations/0009_plane_close_pending.sql.
CREATE TABLE IF NOT EXISTS plane_close_pending (
  user_id    TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
