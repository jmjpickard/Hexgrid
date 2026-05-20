import type {
  SettlementContractRow,
  SettlementContractStatus,
  SettlementIdempotencyKeyRow,
  SettlementIdempotencyStatus,
  SettlementIntentRow,
  SettlementOutputHashRow,
  SettlementSubmissionRow,
  SettlementSubmissionStatus,
  SettlementValidationRow,
} from '../lib/types'

export interface SubmissionWithContractRow extends SettlementSubmissionRow {
  contract_account_id: string
  contract_assigned_account_id: string | null
  contract_status: SettlementContractStatus
  contract_budget_cents: number
  contract_currency: string
}

export async function getSettlementContractById(
  db: D1Database,
  contractId: string,
): Promise<SettlementContractRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_contracts WHERE contract_id = ?')
    .bind(contractId)
    .first<SettlementContractRow>()
  return result ?? null
}

export async function getSettlementContractByIdempotency(
  db: D1Database,
  accountId: string,
  idempotencyKey: string,
): Promise<SettlementContractRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_contracts WHERE account_id = ? AND idempotency_key = ? LIMIT 1')
    .bind(accountId, idempotencyKey)
    .first<SettlementContractRow>()
  return result ?? null
}

export async function createSettlementContract(db: D1Database, contract: SettlementContractRow): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_contracts (
        contract_id, account_id, assigned_account_id, title, task_schema_json,
        output_schema_json, requirements_hash, budget_cents, currency, status,
        idempotency_key, created_at, updated_at, opened_at, assigned_at,
        cancelled_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      contract.contract_id,
      contract.account_id,
      contract.assigned_account_id,
      contract.title,
      contract.task_schema_json,
      contract.output_schema_json,
      contract.requirements_hash,
      contract.budget_cents,
      contract.currency,
      contract.status,
      contract.idempotency_key,
      contract.created_at,
      contract.updated_at,
      contract.opened_at,
      contract.assigned_at,
      contract.cancelled_at,
      contract.settled_at,
    )
    .run()
}

export async function updateSettlementContractStatus(
  db: D1Database,
  contractId: string,
  status: SettlementContractStatus,
  updatedAt: number,
): Promise<void> {
  await db
    .prepare(`
      UPDATE settlement_contracts
      SET status = ?, updated_at = ?
      WHERE contract_id = ?
    `)
    .bind(status, updatedAt, contractId)
    .run()
}

export async function getSettlementSubmissionById(
  db: D1Database,
  submissionId: string,
): Promise<SettlementSubmissionRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_submissions WHERE submission_id = ?')
    .bind(submissionId)
    .first<SettlementSubmissionRow>()
  return result ?? null
}

export async function getSettlementSubmissionByIdempotency(
  db: D1Database,
  contractId: string,
  idempotencyKey: string,
): Promise<SettlementSubmissionRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_submissions WHERE contract_id = ? AND idempotency_key = ? LIMIT 1')
    .bind(contractId, idempotencyKey)
    .first<SettlementSubmissionRow>()
  return result ?? null
}

export async function createSettlementSubmission(db: D1Database, submission: SettlementSubmissionRow): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_submissions (
        submission_id, contract_id, submitted_by_account_id, payload_hash,
        payload_bytes, payload_locator, metadata_json, status, idempotency_key,
        created_at, updated_at, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      submission.submission_id,
      submission.contract_id,
      submission.submitted_by_account_id,
      submission.payload_hash,
      submission.payload_bytes,
      submission.payload_locator,
      submission.metadata_json,
      submission.status,
      submission.idempotency_key,
      submission.created_at,
      submission.updated_at,
      submission.reviewed_at,
    )
    .run()
}

export async function updateSettlementSubmissionStatus(
  db: D1Database,
  submissionId: string,
  status: SettlementSubmissionStatus,
  updatedAt: number,
): Promise<void> {
  await db
    .prepare(`
      UPDATE settlement_submissions
      SET status = ?, updated_at = ?, reviewed_at = ?
      WHERE submission_id = ?
    `)
    .bind(status, updatedAt, updatedAt, submissionId)
    .run()
}

export async function getLatestSubmissionForContract(
  db: D1Database,
  contractId: string,
): Promise<SettlementSubmissionRow | null> {
  const result = await db
    .prepare(`
      SELECT *
      FROM settlement_submissions
      WHERE contract_id = ?
      ORDER BY created_at DESC
      LIMIT 1
    `)
    .bind(contractId)
    .first<SettlementSubmissionRow>()
  return result ?? null
}

export async function listSettlementSubmissionsForContract(
  db: D1Database,
  contractId: string,
  limit = 10,
): Promise<SettlementSubmissionRow[]> {
  const result = await db
    .prepare(`
      SELECT *
      FROM settlement_submissions
      WHERE contract_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `)
    .bind(contractId, limit)
    .all<SettlementSubmissionRow>()
  return result.results
}

export async function getSubmissionWithContractById(
  db: D1Database,
  submissionId: string,
): Promise<SubmissionWithContractRow | null> {
  const result = await db
    .prepare(`
      SELECT
        s.*,
        c.account_id AS contract_account_id,
        c.assigned_account_id AS contract_assigned_account_id,
        c.status AS contract_status,
        c.budget_cents AS contract_budget_cents,
        c.currency AS contract_currency
      FROM settlement_submissions s
      INNER JOIN settlement_contracts c ON c.contract_id = s.contract_id
      WHERE s.submission_id = ?
      LIMIT 1
    `)
    .bind(submissionId)
    .first<SubmissionWithContractRow>()
  return result ?? null
}

export async function getSettlementOutputHashBySubmissionLabel(
  db: D1Database,
  submissionId: string,
  outputLabel: string,
): Promise<SettlementOutputHashRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_output_hashes WHERE submission_id = ? AND output_label = ? LIMIT 1')
    .bind(submissionId, outputLabel)
    .first<SettlementOutputHashRow>()
  return result ?? null
}

export async function createSettlementOutputHash(db: D1Database, outputHash: SettlementOutputHashRow): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_output_hashes (
        output_hash_id, submission_id, output_label, algorithm, output_hash,
        signature, hash_metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      outputHash.output_hash_id,
      outputHash.submission_id,
      outputHash.output_label,
      outputHash.algorithm,
      outputHash.output_hash,
      outputHash.signature,
      outputHash.hash_metadata_json,
      outputHash.created_at,
    )
    .run()
}

export async function listSettlementOutputHashesForSubmission(
  db: D1Database,
  submissionId: string,
): Promise<SettlementOutputHashRow[]> {
  const result = await db
    .prepare(`
      SELECT *
      FROM settlement_output_hashes
      WHERE submission_id = ?
      ORDER BY created_at DESC
    `)
    .bind(submissionId)
    .all<SettlementOutputHashRow>()
  return result.results
}

export async function getSettlementValidationByIdempotency(
  db: D1Database,
  submissionId: string,
  idempotencyKey: string,
): Promise<SettlementValidationRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_validations WHERE submission_id = ? AND idempotency_key = ? LIMIT 1')
    .bind(submissionId, idempotencyKey)
    .first<SettlementValidationRow>()
  return result ?? null
}

export async function getLatestSettlementValidationForSubmission(
  db: D1Database,
  submissionId: string,
): Promise<SettlementValidationRow | null> {
  const result = await db
    .prepare(`
      SELECT *
      FROM settlement_validations
      WHERE submission_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `)
    .bind(submissionId)
    .first<SettlementValidationRow>()
  return result ?? null
}

export async function createSettlementValidation(db: D1Database, validation: SettlementValidationRow): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_validations (
        validation_id, contract_id, submission_id, validator_account_id,
        validator_kind, status, evidence_hash, result_json, idempotency_key,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      validation.validation_id,
      validation.contract_id,
      validation.submission_id,
      validation.validator_account_id,
      validation.validator_kind,
      validation.status,
      validation.evidence_hash,
      validation.result_json,
      validation.idempotency_key,
      validation.created_at,
    )
    .run()
}

export async function getSettlementIntentByIdempotency(
  db: D1Database,
  contractId: string,
  idempotencyKey: string,
): Promise<SettlementIntentRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_intents WHERE contract_id = ? AND idempotency_key = ? LIMIT 1')
    .bind(contractId, idempotencyKey)
    .first<SettlementIntentRow>()
  return result ?? null
}

export async function createSettlementIntent(db: D1Database, intent: SettlementIntentRow): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_intents (
        intent_id, contract_id, submission_id, account_id, amount_cents, currency,
        status, policy_gate_status, policy_gate_reason, policy_gate_decision_ref,
        policy_gate_checked_at, stripe_mode, stripe_payment_intent_id,
        stripe_customer_id, stripe_price_id, stripe_invoice_id,
        stripe_checkout_session_id, stripe_metadata, idempotency_key,
        created_at, updated_at, settled_at, voided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      intent.intent_id,
      intent.contract_id,
      intent.submission_id,
      intent.account_id,
      intent.amount_cents,
      intent.currency,
      intent.status,
      intent.policy_gate_status,
      intent.policy_gate_reason,
      intent.policy_gate_decision_ref,
      intent.policy_gate_checked_at,
      intent.stripe_mode,
      intent.stripe_payment_intent_id,
      intent.stripe_customer_id,
      intent.stripe_price_id,
      intent.stripe_invoice_id,
      intent.stripe_checkout_session_id,
      intent.stripe_metadata,
      intent.idempotency_key,
      intent.created_at,
      intent.updated_at,
      intent.settled_at,
      intent.voided_at,
    )
    .run()
}

export async function getSettlementIntentById(
  db: D1Database,
  intentId: string,
): Promise<SettlementIntentRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_intents WHERE intent_id = ? LIMIT 1')
    .bind(intentId)
    .first<SettlementIntentRow>()
  return result ?? null
}

export async function getSettlementIdempotencyKey(
  db: D1Database,
  scope: string,
  idempotencyKey: string,
): Promise<SettlementIdempotencyKeyRow | null> {
  const result = await db
    .prepare('SELECT * FROM settlement_idempotency_keys WHERE scope = ? AND idempotency_key = ? LIMIT 1')
    .bind(scope, idempotencyKey)
    .first<SettlementIdempotencyKeyRow>()
  return result ?? null
}

export async function createSettlementIdempotencyKey(
  db: D1Database,
  row: SettlementIdempotencyKeyRow,
): Promise<void> {
  await db
    .prepare(`
      INSERT INTO settlement_idempotency_keys (
        scope, idempotency_key, request_hash, first_seen_at, last_seen_at, status, response_ref
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      row.scope,
      row.idempotency_key,
      row.request_hash,
      row.first_seen_at,
      row.last_seen_at,
      row.status,
      row.response_ref,
    )
    .run()
}

export async function touchSettlementIdempotencyKey(
  db: D1Database,
  scope: string,
  idempotencyKey: string,
  lastSeenAt: number,
): Promise<void> {
  await db
    .prepare(`
      UPDATE settlement_idempotency_keys
      SET last_seen_at = ?
      WHERE scope = ? AND idempotency_key = ?
    `)
    .bind(lastSeenAt, scope, idempotencyKey)
    .run()
}

export async function resolveSettlementIdempotencyKey(
  db: D1Database,
  scope: string,
  idempotencyKey: string,
  status: SettlementIdempotencyStatus,
  responseRef: string | null,
  lastSeenAt: number,
): Promise<void> {
  await db
    .prepare(`
      UPDATE settlement_idempotency_keys
      SET status = ?, response_ref = ?, last_seen_at = ?
      WHERE scope = ? AND idempotency_key = ?
    `)
    .bind(status, responseRef, lastSeenAt, scope, idempotencyKey)
    .run()
}
