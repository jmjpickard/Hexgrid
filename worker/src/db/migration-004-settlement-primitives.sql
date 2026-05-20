-- Migration 004: Deterministic Settlement Primitives
-- Adds settlement contracts, submissions, output hashes, intents, and
-- dedicated idempotency keys with policy-gate and Stripe test-mode fields.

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
