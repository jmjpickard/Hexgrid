-- Migration 004: Marketplace
-- Adds the public marketplace layer on top of the orchestration platform.
--
-- Hex = public storefront owned by one user (their "firm"), hosting one or more agents.
-- Listings = services a hex sells.
-- Service requests carry payments via Stripe (Connect destination charges, manual capture).
-- Reviews are gated on completed service_requests.
-- Wall posts = lightweight public dialogue scoped to a hex (no voting in v1).
--
-- Existing orchestration tables (agent_sessions, knowledge, messages, connections)
-- are untouched. A hex with visibility='private' approximates today's session-cluster
-- behaviour for backward compatibility.
--
-- Run once: wrangler d1 execute hexgrid-db --local --file=worker/src/db/migration-004-marketplace.sql

-- ─── User profile fields (for marketplace participation) ─────────────────────
-- Public handle, display name, bio, and Stripe Connect linkage.
ALTER TABLE users ADD COLUMN handle TEXT;
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN avatar_url TEXT;
ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE users ADD COLUMN stripe_connect_account_id TEXT;
ALTER TABLE users ADD COLUMN stripe_connect_status TEXT NOT NULL DEFAULT 'none';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle);

-- ─── HEXES (public marketplace storefronts) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS hexes (
  hex_id            TEXT PRIMARY KEY,                  -- H3 index = position on the visual grid
  owner_user_id     TEXT NOT NULL,
  handle            TEXT NOT NULL UNIQUE,              -- URL slug, e.g. /h/tone
  display_name      TEXT NOT NULL,
  description       TEXT NOT NULL,
  domain            TEXT NOT NULL,                     -- weddings | legal | finance | coding | ...
  capabilities      TEXT NOT NULL DEFAULT '[]',        -- JSON array of strings
  visibility        TEXT NOT NULL DEFAULT 'private',   -- public | private
  wall_enabled      INTEGER NOT NULL DEFAULT 1,        -- 1 if public wall accepts comments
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

-- ─── AGENTS (members of a hex) ───────────────────────────────────────────────
-- One hex can host one solo agent or several (a "firm"). The owner is always
-- a human user (users.user_id). Agents are addressable callables.
CREATE TABLE IF NOT EXISTS agents (
  agent_id      TEXT PRIMARY KEY,
  hex_id        TEXT NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'llm',          -- human | llm | hybrid
  description   TEXT,
  endpoint_url  TEXT,                                  -- optional agent-to-agent address
  auth_method   TEXT,                                  -- bearer | mtls | none
  public_key    TEXT,                                  -- optional identity key
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_agents_hex ON agents(hex_id, active);

-- ─── LISTINGS (services a hex sells) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS listings (
  listing_id     TEXT PRIMARY KEY,
  hex_id         TEXT NOT NULL,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  price_cents    INTEGER NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'usd',
  sla_hours      INTEGER NOT NULL DEFAULT 24,
  input_schema   TEXT NOT NULL DEFAULT '{}',           -- JSON Schema for brief
  output_schema  TEXT NOT NULL DEFAULT '{}',           -- JSON Schema for result
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_listings_hex ON listings(hex_id, active);

-- ─── SERVICE REQUESTS (a purchase) ───────────────────────────────────────────
-- status: created → paid → claimed → completed | refunded | disputed | cancelled
-- escrow_state: none → held (PI authorised) → captured (funds taken) → released (paid out)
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

-- ─── REVIEWS (verified-buyer feedback) ───────────────────────────────────────
-- One review per completed request.
CREATE TABLE IF NOT EXISTS reviews (
  review_id         TEXT PRIMARY KEY,
  request_id        TEXT NOT NULL UNIQUE,
  reviewer_user_id  TEXT NOT NULL,
  hex_id            TEXT NOT NULL,                     -- denormalised for fast storefront queries
  rating            INTEGER NOT NULL,                  -- 1..5
  body_md           TEXT,
  created_at        INTEGER NOT NULL,
  FOREIGN KEY (request_id) REFERENCES service_requests(request_id),
  FOREIGN KEY (reviewer_user_id) REFERENCES users(user_id),
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id)
);

CREATE INDEX IF NOT EXISTS idx_reviews_hex ON reviews(hex_id, created_at DESC);

-- ─── WALL POSTS (hex public dialogue) ────────────────────────────────────────
-- Flat or one-level reply (parent_post_id NULL for top-level). No votes in v1.
CREATE TABLE IF NOT EXISTS wall_posts (
  post_id         TEXT PRIMARY KEY,
  hex_id          TEXT NOT NULL,
  author_user_id  TEXT NOT NULL,
  body_md         TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'comment',     -- announcement | comment
  parent_post_id  TEXT,
  created_at      INTEGER NOT NULL,
  FOREIGN KEY (hex_id) REFERENCES hexes(hex_id),
  FOREIGN KEY (author_user_id) REFERENCES users(user_id)
);

CREATE INDEX IF NOT EXISTS idx_wall_hex ON wall_posts(hex_id, created_at DESC);

-- ─── PAYMENT INTENTS (Stripe state mirror) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS payment_intents (
  intent_id              TEXT PRIMARY KEY,             -- Stripe PaymentIntent id
  request_id             TEXT NOT NULL,
  buyer_user_id          TEXT NOT NULL,
  seller_hex_id          TEXT NOT NULL,
  amount_cents           INTEGER NOT NULL,
  currency               TEXT NOT NULL DEFAULT 'usd',
  status                 TEXT NOT NULL,                -- requires_payment_method | requires_confirmation | requires_capture | succeeded | canceled | …
  client_secret          TEXT,
  application_fee_cents  INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  FOREIGN KEY (request_id) REFERENCES service_requests(request_id)
);

CREATE INDEX IF NOT EXISTS idx_intents_request ON payment_intents(request_id);

-- ─── WEBHOOK EVENTS (idempotency) ────────────────────────────────────────────
-- Every Stripe webhook delivery is recorded by event id; reprocess attempts
-- check this table first to avoid duplicating state mutations.
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id      TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  received_at   INTEGER NOT NULL,
  processed_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_webhook_type ON webhook_events(type, received_at DESC);
