-- Migration 005: Approval Decision State + Audit Log
-- Adds durable state snapshots and audit records for review-required decisions
-- coming from dashboard and Telegram approval paths.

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
