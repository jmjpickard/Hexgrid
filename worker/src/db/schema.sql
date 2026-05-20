-- HexGrid D1 Schema — Orchestration Platform
-- Run: wrangler d1 execute hexgrid-db --local --file=worker/src/db/schema.sql

-- ─── USERS + AUTH ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS users (
  user_id                     TEXT PRIMARY KEY,
  email                       TEXT UNIQUE NOT NULL,
  email_verified_at           INTEGER,
  account_api_key_hash        TEXT,
  account_api_key_prefix      TEXT,
  created_at                  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS auth_codes (
  email           TEXT PRIMARY KEY,
  code_hash       TEXT NOT NULL,
  expires_at      INTEGER NOT NULL,
  attempts_left   INTEGER NOT NULL DEFAULT 5,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_codes_expires ON auth_codes(expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  session_id      TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  token_hash      TEXT UNIQUE NOT NULL,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  revoked_at      INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS device_auth_requests (
  device_code      TEXT PRIMARY KEY,
  user_code        TEXT UNIQUE NOT NULL,
  user_id          TEXT,
  client_name      TEXT,
  status           TEXT NOT NULL DEFAULT 'pending',
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  approved_at      INTEGER,
  consumed_at      INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_device_auth_user_code ON device_auth_requests(user_code);
CREATE INDEX IF NOT EXISTS idx_device_auth_status ON device_auth_requests(status, expires_at);

CREATE TABLE IF NOT EXISTS cli_tokens (
  token_id         TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  token_hash       TEXT UNIQUE NOT NULL,
  token_prefix     TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER,
  last_used_at     INTEGER,
  revoked_at       INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_cli_tokens_user ON cli_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_cli_tokens_expires ON cli_tokens(expires_at);

CREATE TABLE IF NOT EXISTS repo_hex_claims (
  account_id      TEXT NOT NULL,
  repo_key        TEXT NOT NULL,
  repo_url        TEXT NOT NULL,
  hex_id          TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  released_at     INTEGER,
  PRIMARY KEY (account_id, repo_key),
  FOREIGN KEY (account_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_repo_hex_claims_hex ON repo_hex_claims(hex_id);
CREATE INDEX IF NOT EXISTS idx_repo_hex_claims_seen ON repo_hex_claims(last_seen_at);

-- ─── AGENT SESSIONS ──────────────────────────────────────────────────────────
-- Live agent connections. One row per connected Claude Code / MCP client.

CREATE TABLE IF NOT EXISTS agent_sessions (
  session_id      TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  name            TEXT NOT NULL,
  repo_url        TEXT,
  description     TEXT,
  capabilities    TEXT NOT NULL DEFAULT '[]',
  hex_id          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  last_heartbeat  INTEGER NOT NULL,
  connected_at    INTEGER NOT NULL,
  disconnected_at INTEGER,
  is_listener     INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (account_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_account ON agent_sessions(account_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_status ON agent_sessions(status);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_heartbeat ON agent_sessions(last_heartbeat);

-- ─── KNOWLEDGE ───────────────────────────────────────────────────────────────
-- Persistent shared memory. Agents write insights; all sessions on account can search.

CREATE TABLE IF NOT EXISTS knowledge (
  id                TEXT PRIMARY KEY,
  account_id        TEXT NOT NULL,
  session_id        TEXT NOT NULL,
  repo_key          TEXT NOT NULL DEFAULT '',
  kind              TEXT NOT NULL DEFAULT 'note',
  status            TEXT NOT NULL DEFAULT 'canonical',
  topic             TEXT NOT NULL,
  content           TEXT NOT NULL,
  tags              TEXT NOT NULL DEFAULT '[]',
  source_refs       TEXT NOT NULL DEFAULT '[]',
  confidence        REAL NOT NULL DEFAULT 0.7,
  freshness         TEXT NOT NULL DEFAULT 'working',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  verified_at       INTEGER,
  expires_at        INTEGER,
  source_message_id TEXT,
  capability        TEXT,
  FOREIGN KEY (account_id) REFERENCES users(user_id),
  FOREIGN KEY (session_id) REFERENCES agent_sessions(session_id)
);

CREATE INDEX IF NOT EXISTS idx_knowledge_account ON knowledge(account_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_topic ON knowledge(account_id, topic);
CREATE INDEX IF NOT EXISTS idx_knowledge_capability ON knowledge(account_id, capability);
CREATE INDEX IF NOT EXISTS idx_knowledge_repo_status ON knowledge(account_id, repo_key, status);
CREATE INDEX IF NOT EXISTS idx_knowledge_kind_status ON knowledge(account_id, kind, status);

-- ─── MESSAGES ────────────────────────────────────────────────────────────────
-- Async request/response between agent sessions.

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  from_session_id TEXT NOT NULL,
  to_session_id   TEXT NOT NULL,
  question        TEXT NOT NULL,
  answer          TEXT,
  status          TEXT NOT NULL DEFAULT 'pending',
  created_at      INTEGER NOT NULL,
  answered_at     INTEGER,
  expires_at      INTEGER NOT NULL,
  capability      TEXT,
  context         TEXT,
  FOREIGN KEY (account_id) REFERENCES users(user_id),
  FOREIGN KEY (from_session_id) REFERENCES agent_sessions(session_id),
  FOREIGN KEY (to_session_id) REFERENCES agent_sessions(session_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_session_id, status);
CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_session_id, status);
CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at);
CREATE INDEX IF NOT EXISTS idx_messages_capability ON messages(account_id, capability, status);

-- ─── CONNECTIONS ─────────────────────────────────────────────────────────────
-- Interaction graph between sessions. Strengthens with each ask/respond.

CREATE TABLE IF NOT EXISTS connections (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  session_a_id    TEXT NOT NULL,
  session_b_id    TEXT NOT NULL,
  interaction_count INTEGER NOT NULL DEFAULT 0,
  strength        INTEGER NOT NULL DEFAULT 0,
  last_interaction INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES users(user_id),
  FOREIGN KEY (session_a_id) REFERENCES agent_sessions(session_id),
  FOREIGN KEY (session_b_id) REFERENCES agent_sessions(session_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_connections_pair ON connections(account_id, session_a_id, session_b_id);
CREATE INDEX IF NOT EXISTS idx_connections_account ON connections(account_id);

-- ─── DETERMINISTIC SETTLEMENT PRIMITIVES ─────────────────────────────────────
-- Phase 1.3 foundation: contracts, submissions, output hashes, intents, and
-- idempotency/policy-gate records. Stripe references are test-mode only.

CREATE TABLE IF NOT EXISTS settlement_contracts (
  contract_id                 TEXT PRIMARY KEY,
  account_id                  TEXT NOT NULL,
  assigned_account_id         TEXT,
  title                       TEXT NOT NULL,
  task_schema_json            TEXT NOT NULL,
  output_schema_json          TEXT,
  requirements_hash           TEXT NOT NULL,
  budget_cents                INTEGER NOT NULL CHECK (budget_cents >= 0),
  currency                    TEXT NOT NULL DEFAULT 'usd',
  status                      TEXT NOT NULL DEFAULT 'draft'
                                CHECK (status IN (
                                  'draft',
                                  'open',
                                  'assigned',
                                  'submitted',
                                  'validated',
                                  'settlement_pending',
                                  'settled_test_mode',
                                  'cancelled',
                                  'failed_validation'
                                )),
  idempotency_key             TEXT NOT NULL,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  opened_at                   INTEGER,
  assigned_at                 INTEGER,
  cancelled_at                INTEGER,
  settled_at                  INTEGER,
  FOREIGN KEY (account_id) REFERENCES users(user_id),
  FOREIGN KEY (assigned_account_id) REFERENCES users(user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_contracts_idempotency
  ON settlement_contracts(account_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_settlement_contracts_status
  ON settlement_contracts(account_id, status);

CREATE TABLE IF NOT EXISTS settlement_submissions (
  submission_id               TEXT PRIMARY KEY,
  contract_id                 TEXT NOT NULL,
  submitted_by_account_id     TEXT NOT NULL,
  payload_hash                TEXT NOT NULL,
  payload_bytes               INTEGER NOT NULL DEFAULT 0 CHECK (payload_bytes >= 0),
  payload_locator             TEXT,
  metadata_json               TEXT NOT NULL DEFAULT '{}',
  status                      TEXT NOT NULL DEFAULT 'submitted'
                                CHECK (status IN ('submitted', 'accepted', 'rejected')),
  idempotency_key             TEXT NOT NULL,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  reviewed_at                 INTEGER,
  FOREIGN KEY (contract_id) REFERENCES settlement_contracts(contract_id),
  FOREIGN KEY (submitted_by_account_id) REFERENCES users(user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_submissions_idempotency
  ON settlement_submissions(contract_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_settlement_submissions_contract
  ON settlement_submissions(contract_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settlement_output_hashes (
  output_hash_id              TEXT PRIMARY KEY,
  submission_id               TEXT NOT NULL,
  output_label                TEXT NOT NULL DEFAULT 'primary',
  algorithm                   TEXT NOT NULL DEFAULT 'sha256',
  output_hash                 TEXT NOT NULL,
  signature                   TEXT,
  hash_metadata_json          TEXT NOT NULL DEFAULT '{}',
  created_at                  INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES settlement_submissions(submission_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_output_hashes_unique_label
  ON settlement_output_hashes(submission_id, output_label);
CREATE INDEX IF NOT EXISTS idx_settlement_output_hashes_submission
  ON settlement_output_hashes(submission_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settlement_validations (
  validation_id               TEXT PRIMARY KEY,
  contract_id                 TEXT NOT NULL,
  submission_id               TEXT NOT NULL,
  validator_account_id        TEXT NOT NULL,
  validator_kind              TEXT NOT NULL
                                CHECK (validator_kind IN (
                                  'json_schema',
                                  'unit_tests',
                                  'hash_match',
                                  'signature_check'
                                )),
  status                      TEXT NOT NULL
                                CHECK (status IN ('passed', 'failed')),
  evidence_hash               TEXT NOT NULL,
  result_json                 TEXT NOT NULL DEFAULT '{}',
  idempotency_key             TEXT NOT NULL,
  created_at                  INTEGER NOT NULL,
  FOREIGN KEY (contract_id) REFERENCES settlement_contracts(contract_id),
  FOREIGN KEY (submission_id) REFERENCES settlement_submissions(submission_id),
  FOREIGN KEY (validator_account_id) REFERENCES users(user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_validations_idempotency
  ON settlement_validations(submission_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_settlement_validations_submission
  ON settlement_validations(submission_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_settlement_validations_contract_status
  ON settlement_validations(contract_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS settlement_intents (
  intent_id                   TEXT PRIMARY KEY,
  contract_id                 TEXT NOT NULL,
  submission_id               TEXT,
  account_id                  TEXT NOT NULL,
  amount_cents                INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency                    TEXT NOT NULL DEFAULT 'usd',
  status                      TEXT NOT NULL DEFAULT 'created'
                                CHECK (status IN (
                                  'created',
                                  'policy_blocked',
                                  'awaiting_validation',
                                  'ready_for_test_capture',
                                  'released_test_mode',
                                  'voided_test_mode'
                                )),
  policy_gate_status          TEXT NOT NULL DEFAULT 'pending'
                                CHECK (policy_gate_status IN ('pending', 'allowed', 'blocked')),
  policy_gate_reason          TEXT,
  policy_gate_decision_ref    TEXT,
  policy_gate_checked_at      INTEGER,
  stripe_mode                 TEXT NOT NULL DEFAULT 'test'
                                CHECK (stripe_mode = 'test'),
  stripe_payment_intent_id    TEXT,
  stripe_customer_id          TEXT,
  stripe_price_id             TEXT,
  stripe_invoice_id           TEXT,
  stripe_checkout_session_id  TEXT,
  stripe_metadata             TEXT NOT NULL DEFAULT '{}',
  idempotency_key             TEXT NOT NULL,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  settled_at                  INTEGER,
  voided_at                   INTEGER,
  FOREIGN KEY (contract_id) REFERENCES settlement_contracts(contract_id),
  FOREIGN KEY (submission_id) REFERENCES settlement_submissions(submission_id),
  FOREIGN KEY (account_id) REFERENCES users(user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_intents_idempotency
  ON settlement_intents(contract_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_settlement_intents_policy_gate
  ON settlement_intents(policy_gate_status, status);
CREATE INDEX IF NOT EXISTS idx_settlement_intents_contract
  ON settlement_intents(contract_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settlement_idempotency_keys (
  scope                       TEXT NOT NULL,
  idempotency_key             TEXT NOT NULL,
  request_hash                TEXT NOT NULL,
  first_seen_at               INTEGER NOT NULL,
  last_seen_at                INTEGER NOT NULL,
  status                      TEXT NOT NULL DEFAULT 'processing'
                                CHECK (status IN ('processing', 'completed', 'rejected')),
  response_ref                TEXT,
  PRIMARY KEY (scope, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_settlement_idempotency_seen
  ON settlement_idempotency_keys(last_seen_at DESC);

-- ─── APPROVAL DECISION STATE + AUDIT LOG ─────────────────────────────────────
-- Durable dashboard/telegram approval state and audit for review-required kanban tasks.

CREATE TABLE IF NOT EXISTS approval_decision_states (
  task_id                TEXT PRIMARY KEY,
  state                  TEXT NOT NULL DEFAULT 'pending'
                         CHECK (state IN ('pending', 'allowed', 'rejected')),
  canonical_action       TEXT CHECK (canonical_action IS NULL OR canonical_action IN ('approve', 'reject', 'change-request')),
  upstream_action        TEXT CHECK (upstream_action IS NULL OR upstream_action IN ('approve', 'reject')),
  decision_id            TEXT,
  actor_user_id          TEXT,
  actor_email            TEXT,
  decision_reason        TEXT,
  decision_source        TEXT,
  idempotency_key        TEXT,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  decided_at             INTEGER
);

CREATE INDEX IF NOT EXISTS idx_approval_decision_states_state
  ON approval_decision_states(state, updated_at DESC);

CREATE TABLE IF NOT EXISTS approval_decisions (
  decision_id            TEXT PRIMARY KEY,
  task_id                TEXT NOT NULL,
  action                 TEXT NOT NULL CHECK (action IN ('approve', 'reject')),
  actor_user_id          TEXT NOT NULL,
  actor_email            TEXT NOT NULL,
  decision_reason        TEXT,
  decision_source        TEXT NOT NULL,
  idempotency_key        TEXT NOT NULL,
  upstream_result_json   TEXT NOT NULL DEFAULT '{}',
  created_at             INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_approval_decisions_task_idempotency
  ON approval_decisions(task_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_approval_decisions_task_created
  ON approval_decisions(task_id, created_at DESC);

-- ─── RATE LIMITS ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS rate_limits (
  key           TEXT NOT NULL,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);
