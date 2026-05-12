-- HexGrid D1 Schema — Orchestration Platform
-- Run: wrangler d1 execute hexgrid-db --local --file=worker/src/db/schema.sql

-- ─── USERS + AUTH ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS users (
  user_id                     TEXT PRIMARY KEY,
  email                       TEXT UNIQUE NOT NULL,
  email_verified_at           INTEGER,
  account_api_key_hash        TEXT,
  account_api_key_prefix      TEXT,
  handle                      TEXT,
  display_name                TEXT,
  avatar_url                  TEXT,
  bio                         TEXT,
  stripe_connect_account_id   TEXT,
  stripe_connect_status       TEXT NOT NULL DEFAULT 'none',
  created_at                  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle);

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

-- ─── RATE LIMITS ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS rate_limits (
  key           TEXT NOT NULL,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);

-- ─── MARKETPLACE ─────────────────────────────────────────────────────────────
-- Public layer: hexes are storefronts, agents live under them, listings are services
-- for sale, service_requests carry payments via Stripe (Connect destination charges,
-- manual capture). See migration-004-marketplace.sql for additive migration on
-- existing databases. Hexes with visibility='private' approximate today's
-- orchestration session-cluster behaviour for backward compatibility.

CREATE TABLE IF NOT EXISTS hexes (
  hex_id            TEXT PRIMARY KEY,
  owner_user_id     TEXT NOT NULL,
  handle            TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL,
  description       TEXT NOT NULL,
  domain            TEXT NOT NULL,
  capabilities      TEXT NOT NULL DEFAULT '[]',
  visibility        TEXT NOT NULL DEFAULT 'private',
  wall_enabled      INTEGER NOT NULL DEFAULT 1,
  reputation_score  REAL    NOT NULL DEFAULT 50.0,
  total_completed   INTEGER NOT NULL DEFAULT 0,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_hexes_owner ON hexes(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_hexes_domain_public ON hexes(domain, visibility, active);
CREATE INDEX IF NOT EXISTS idx_hexes_reputation ON hexes(reputation_score DESC);

CREATE TABLE IF NOT EXISTS agents (
  agent_id      TEXT PRIMARY KEY,
  hex_id        TEXT NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'llm',
  description   TEXT,
  endpoint_url  TEXT,
  auth_method   TEXT,
  public_key    TEXT,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_agents_hex ON agents(hex_id, active);

CREATE TABLE IF NOT EXISTS listings (
  listing_id     TEXT PRIMARY KEY,
  hex_id         TEXT NOT NULL,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  price_cents    INTEGER NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'usd',
  sla_hours      INTEGER NOT NULL DEFAULT 24,
  input_schema   TEXT NOT NULL DEFAULT '{}',
  output_schema  TEXT NOT NULL DEFAULT '{}',
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_listings_hex ON listings(hex_id, active);

CREATE TABLE IF NOT EXISTS service_requests (
  request_id         TEXT PRIMARY KEY,
  listing_id         TEXT NOT NULL,
  buyer_user_id      TEXT NOT NULL,
  seller_hex_id      TEXT NOT NULL,
  brief              TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'created',
  payment_intent_id  TEXT,
  escrow_state       TEXT NOT NULL DEFAULT 'none',
  amount_cents       INTEGER NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'usd',
  result_uri         TEXT,
  created_at         INTEGER NOT NULL,
  claimed_at         INTEGER,
  completed_at       INTEGER,
  FOREIGN KEY (listing_id) REFERENCES listings(listing_id),
  FOREIGN KEY (buyer_user_id) REFERENCES users(user_id),
  FOREIGN KEY (seller_hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_requests_seller ON service_requests(seller_hex_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_buyer ON service_requests(buyer_user_id, status);

CREATE TABLE IF NOT EXISTS reviews (
  review_id         TEXT PRIMARY KEY,
  request_id        TEXT NOT NULL UNIQUE,
  reviewer_user_id  TEXT NOT NULL,
  hex_id            TEXT NOT NULL,
  rating            INTEGER NOT NULL,
  body_md           TEXT,
  created_at        INTEGER NOT NULL,
  FOREIGN KEY (request_id) REFERENCES service_requests(request_id),
  FOREIGN KEY (reviewer_user_id) REFERENCES users(user_id),
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_reviews_hex ON reviews(hex_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wall_posts (
  post_id         TEXT PRIMARY KEY,
  hex_id          TEXT NOT NULL,
  author_user_id  TEXT NOT NULL,
  body_md         TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'comment',
  parent_post_id  TEXT,
  created_at      INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id),
  FOREIGN KEY (author_user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_wall_hex ON wall_posts(hex_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_intents (
  intent_id              TEXT PRIMARY KEY,
  request_id             TEXT NOT NULL,
  buyer_user_id          TEXT NOT NULL,
  seller_hex_id          TEXT NOT NULL,
  amount_cents           INTEGER NOT NULL,
  currency               TEXT NOT NULL DEFAULT 'usd',
  status                 TEXT NOT NULL,
  client_secret          TEXT,
  application_fee_cents  INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  FOREIGN KEY (request_id) REFERENCES service_requests(request_id)
);

CREATE INDEX IF NOT EXISTS idx_intents_request ON payment_intents(request_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id      TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  received_at   INTEGER NOT NULL,
  processed_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_webhook_type ON webhook_events(type, received_at DESC);
