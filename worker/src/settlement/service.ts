import { z } from 'zod'
import type {
  AccountAuthContext,
  Env,
  SettlementContractRow,
  SettlementContractStatus,
  SettlementIdempotencyStatus,
  SettlementIntentRow,
  SettlementIntentStatus,
  SettlementPolicyGateStatus,
  SettlementOutputHashRow,
  SettlementSubmissionRow,
  SettlementValidationKind,
  SettlementValidationRow,
  SettlementValidationStatus,
} from '../lib/types'
import { nowUnix, sha256 } from '../lib/auth'
import {
  createSettlementContract,
  createSettlementIdempotencyKey,
  createSettlementIntent,
  createSettlementOutputHash,
  createSettlementSubmission,
  createSettlementValidation,
  getLatestSettlementValidationForSubmission,
  getLatestSubmissionForContract,
  getSettlementContractById,
  getSettlementContractByIdempotency,
  getSettlementIdempotencyKey,
  getSettlementIntentById,
  getSettlementIntentByIdempotency,
  getSettlementOutputHashBySubmissionLabel,
  getSettlementSubmissionById,
  getSettlementSubmissionByIdempotency,
  getSettlementValidationByIdempotency,
  getSubmissionWithContractById,
  listSettlementOutputHashesForSubmission,
  listSettlementSubmissionsForContract,
  resolveSettlementIdempotencyKey,
  touchSettlementIdempotencyKey,
  updateSettlementContractStatus,
  updateSettlementSubmissionStatus,
} from './queries'

const createContractStatusSchema = z.enum(['draft', 'open', 'assigned'])

export const createContractSchema = z.object({
  title: z.string().trim().min(1).max(200),
  task_schema: z.record(z.unknown()),
  output_schema: z.record(z.unknown()).optional(),
  requirements_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  budget_cents: z.number().int().min(0),
  currency: z.string().trim().toLowerCase().length(3).default('usd').optional(),
  assigned_account_id: z.string().uuid().optional(),
  status: createContractStatusSchema.default('open').optional(),
})

export const createSubmissionSchema = z.object({
  payload_hash: z.string().regex(/^[a-f0-9]{64}$/),
  payload_bytes: z.number().int().min(0).default(0).optional(),
  payload_locator: z.string().trim().min(1).max(500).optional(),
  metadata: z.record(z.unknown()).default({}).optional(),
})

export const recordOutputHashSchema = z.object({
  output_label: z.string().trim().min(1).max(80).default('primary').optional(),
  algorithm: z.string().trim().toLowerCase().min(1).max(32).default('sha256').optional(),
  output_hash: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().trim().min(1).max(4096).optional(),
  hash_metadata: z.record(z.unknown()).default({}).optional(),
})

export const deterministicValidationKindSchema = z.enum([
  'json_schema',
  'unit_tests',
  'hash_match',
  'signature_check',
] satisfies [SettlementValidationKind, ...SettlementValidationKind[]])

export const recordValidationSchema = z.object({
  validator_kind: deterministicValidationKindSchema,
  status: z.enum(['passed', 'failed'] satisfies [SettlementValidationStatus, ...SettlementValidationStatus[]]),
  evidence_hash: z.string().regex(/^[a-f0-9]{64}$/),
  result: z.record(z.unknown()).default({}).optional(),
})

export const createSettlementIntentSchema = z.object({
  submission_id: z.string().uuid().optional(),
  amount_cents: z.number().int().min(0).optional(),
  currency: z.string().trim().toLowerCase().length(3).optional(),
  stripe_mode: z.enum(['test', 'live']).default('test').optional(),
  stripe_payment_intent_id: z.string().trim().min(1).max(255).optional(),
  stripe_customer_id: z.string().trim().min(1).max(255).optional(),
  stripe_price_id: z.string().trim().min(1).max(255).optional(),
  stripe_invoice_id: z.string().trim().min(1).max(255).optional(),
  stripe_checkout_session_id: z.string().trim().min(1).max(255).optional(),
  stripe_metadata: z.record(z.unknown()).default({}).optional(),
  policy_gate_decision_ref: z.string().trim().min(8).max(255).optional(),
})

type IdempotentMutation<T> = {
  replay: boolean
  existing: T
}

class SettlementError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type CreateContractInput = z.infer<typeof createContractSchema>
type CreateSubmissionInput = z.infer<typeof createSubmissionSchema>
type RecordOutputHashInput = z.infer<typeof recordOutputHashSchema>
type RecordValidationInput = z.infer<typeof recordValidationSchema>
type CreateSettlementIntentInput = z.infer<typeof createSettlementIntentSchema>

export interface SettlementIntentPolicyContext {
  control_plane_approved: boolean
  decision_ref?: string | null
}

export interface SettlementIntentPolicyGateOutcome {
  intent_status: SettlementIntentStatus
  policy_gate_status: SettlementPolicyGateStatus
  policy_gate_reason: string | null
  policy_gate_decision_ref: string | null
  should_transition_contract_to_settlement_pending: boolean
}

export interface SettlementIntentReadinessOutcome {
  intent_status: SettlementIntentStatus
  policy_gate_reason: string | null
}

export function evaluateSettlementIntentReadiness(input: {
  latestValidationStatus?: SettlementValidationStatus | null
}): SettlementIntentReadinessOutcome {
  if (input.latestValidationStatus === 'passed') {
    return {
      intent_status: 'ready_for_test_capture',
      policy_gate_reason: null,
    }
  }

  return {
    intent_status: 'awaiting_validation',
    policy_gate_reason: input.latestValidationStatus === 'failed'
      ? 'deterministic_validation_failed'
      : 'deterministic_validation_required',
  }
}

function normalizeCurrency(currency?: string): string {
  return (currency ?? 'usd').toLowerCase()
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => canonicalize(item))
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, val]) => [key, canonicalize(val)])
    return Object.fromEntries(entries)
  }
  return value
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

function canSubmitContract(contract: SettlementContractRow, accountId: string): boolean {
  if (contract.account_id === accountId) return true
  if (contract.assigned_account_id && contract.assigned_account_id === accountId) return true
  return false
}

function computeIntentStatus(contractStatus: SettlementContractStatus): SettlementIntentStatus {
  if (contractStatus === 'validated') return 'ready_for_test_capture'
  return 'awaiting_validation'
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function normalizeControlPlaneApproved(value: unknown): boolean {
  return value === true
}

export function assertStripeTestModeOnly(input: CreateSettlementIntentInput): void {
  if ((input.stripe_mode ?? 'test') !== 'test') {
    throw new SettlementError(403, 'Stripe live-mode settlement is blocked; test mode is required')
  }

  const liveModeReferencePattern = /(^|[_-])live([_-]|$)/i
  const references: Array<[string, string | undefined]> = [
    ['stripe_payment_intent_id', input.stripe_payment_intent_id],
    ['stripe_customer_id', input.stripe_customer_id],
    ['stripe_price_id', input.stripe_price_id],
    ['stripe_invoice_id', input.stripe_invoice_id],
    ['stripe_checkout_session_id', input.stripe_checkout_session_id],
  ]

  for (const [field, value] of references) {
    if (!value) continue
    if (liveModeReferencePattern.test(value)) {
      throw new SettlementError(403, `${field} appears to target live mode and is blocked by policy`)
    }
  }
}

export function evaluateSettlementIntentPolicyGate(input: {
  intentStatus: SettlementIntentStatus
  controlPlaneApproved: boolean
  decisionRef?: string | null
}): SettlementIntentPolicyGateOutcome {
  const controlPlaneApproved = normalizeControlPlaneApproved(input.controlPlaneApproved)

  if (input.intentStatus !== 'ready_for_test_capture') {
    return {
      intent_status: input.intentStatus,
      policy_gate_status: 'pending',
      policy_gate_reason: 'awaiting_contract_validation',
      policy_gate_decision_ref: null,
      should_transition_contract_to_settlement_pending: false,
    }
  }

  if (!controlPlaneApproved) {
    return {
      intent_status: 'policy_blocked',
      policy_gate_status: 'blocked',
      policy_gate_reason: 'control_plane_approval_required',
      policy_gate_decision_ref: null,
      should_transition_contract_to_settlement_pending: false,
    }
  }

  const decisionRef = normalizeOptionalString(input.decisionRef)
  if (!decisionRef) {
    return {
      intent_status: 'policy_blocked',
      policy_gate_status: 'blocked',
      policy_gate_reason: 'missing_policy_gate_decision_ref',
      policy_gate_decision_ref: null,
      should_transition_contract_to_settlement_pending: false,
    }
  }

  return {
    intent_status: 'ready_for_test_capture',
    policy_gate_status: 'allowed',
    policy_gate_reason: null,
    policy_gate_decision_ref: decisionRef,
    should_transition_contract_to_settlement_pending: true,
  }
}

async function beginIdempotentMutation(
  env: Env,
  scope: string,
  idempotencyKey: string,
  requestHash: string,
): Promise<{ replay: false } | IdempotentMutation<{ status: SettlementIdempotencyStatus; response_ref: string | null }>> {
  const now = nowUnix()
  const existing = await getSettlementIdempotencyKey(env.DB, scope, idempotencyKey)

  if (!existing) {
    await createSettlementIdempotencyKey(env.DB, {
      scope,
      idempotency_key: idempotencyKey,
      request_hash: requestHash,
      first_seen_at: now,
      last_seen_at: now,
      status: 'processing',
      response_ref: null,
    })
    return { replay: false }
  }

  await touchSettlementIdempotencyKey(env.DB, scope, idempotencyKey, now)

  if (existing.request_hash !== requestHash) {
    throw new SettlementError(409, 'Idempotency key replayed with a different request body')
  }

  return {
    replay: true,
    existing: {
      status: existing.status,
      response_ref: existing.response_ref,
    },
  }
}

async function resolveMutation(
  env: Env,
  scope: string,
  idempotencyKey: string,
  status: SettlementIdempotencyStatus,
  responseRef: string | null,
): Promise<void> {
  await resolveSettlementIdempotencyKey(env.DB, scope, idempotencyKey, status, responseRef, nowUnix())
}

function replayRejectedMutation(responseRef: string | null): never {
  if (responseRef) {
    try {
      const parsed = JSON.parse(responseRef) as { status?: unknown; message?: unknown }

      if (
        typeof parsed.status === 'number'
        && Number.isInteger(parsed.status)
        && parsed.status >= 400
        && parsed.status <= 599
        && typeof parsed.message === 'string'
        && parsed.message.trim().length > 0
      ) {
        throw new SettlementError(parsed.status, parsed.message)
      }
    } catch (err) {
      if (err instanceof SettlementError) throw err
    }
  }

  throw new SettlementError(409, 'Idempotency key was previously rejected')
}

function assertCompletedReplay(existing: { status: SettlementIdempotencyStatus; response_ref: string | null }): void {
  if (existing.status === 'completed') return
  if (existing.status === 'rejected') replayRejectedMutation(existing.response_ref)
  throw new SettlementError(409, 'Idempotency key is already in progress')
}

function rejectionResponseRef(err: unknown): string {
  const { status, message } = asHttpError(err)
  return JSON.stringify({ status, message })
}

async function rejectMutation(
  env: Env,
  scope: string,
  idempotencyKey: string,
  err: unknown,
): Promise<void> {
  await resolveMutation(env, scope, idempotencyKey, 'rejected', rejectionResponseRef(err))
}

function assertVisibleContract(contract: SettlementContractRow | null, accountId: string): SettlementContractRow {
  if (!contract) {
    throw new SettlementError(404, 'Contract not found')
  }
  if (contract.account_id !== accountId && contract.assigned_account_id !== accountId) {
    throw new SettlementError(404, 'Contract not found')
  }
  return contract
}

function contractSummary(contract: SettlementContractRow) {
  return {
    contract_id: contract.contract_id,
    account_id: contract.account_id,
    assigned_account_id: contract.assigned_account_id,
    title: contract.title,
    task_schema: JSON.parse(contract.task_schema_json),
    output_schema: contract.output_schema_json ? JSON.parse(contract.output_schema_json) : null,
    requirements_hash: contract.requirements_hash,
    budget_cents: contract.budget_cents,
    currency: contract.currency,
    status: contract.status,
    created_at: contract.created_at,
    updated_at: contract.updated_at,
    opened_at: contract.opened_at,
    assigned_at: contract.assigned_at,
    cancelled_at: contract.cancelled_at,
    settled_at: contract.settled_at,
  }
}

function submissionSummary(submission: SettlementSubmissionRow) {
  return {
    submission_id: submission.submission_id,
    contract_id: submission.contract_id,
    submitted_by_account_id: submission.submitted_by_account_id,
    payload_hash: submission.payload_hash,
    payload_bytes: submission.payload_bytes,
    payload_locator: submission.payload_locator,
    metadata: JSON.parse(submission.metadata_json),
    status: submission.status,
    created_at: submission.created_at,
    updated_at: submission.updated_at,
    reviewed_at: submission.reviewed_at,
  }
}

function outputHashSummary(outputHash: SettlementOutputHashRow) {
  return {
    output_hash_id: outputHash.output_hash_id,
    submission_id: outputHash.submission_id,
    output_label: outputHash.output_label,
    algorithm: outputHash.algorithm,
    output_hash: outputHash.output_hash,
    signature: outputHash.signature,
    hash_metadata: JSON.parse(outputHash.hash_metadata_json),
    created_at: outputHash.created_at,
  }
}

function validationSummary(validation: SettlementValidationRow) {
  return {
    validation_id: validation.validation_id,
    contract_id: validation.contract_id,
    submission_id: validation.submission_id,
    validator_account_id: validation.validator_account_id,
    validator_kind: validation.validator_kind,
    status: validation.status,
    evidence_hash: validation.evidence_hash,
    result: JSON.parse(validation.result_json),
    created_at: validation.created_at,
  }
}

function intentSummary(intent: SettlementIntentRow) {
  return {
    intent_id: intent.intent_id,
    contract_id: intent.contract_id,
    submission_id: intent.submission_id,
    account_id: intent.account_id,
    amount_cents: intent.amount_cents,
    currency: intent.currency,
    status: intent.status,
    policy_gate_status: intent.policy_gate_status,
    policy_gate_reason: intent.policy_gate_reason,
    policy_gate_decision_ref: intent.policy_gate_decision_ref,
    policy_gate_checked_at: intent.policy_gate_checked_at,
    stripe_mode: intent.stripe_mode,
    stripe_payment_intent_id: intent.stripe_payment_intent_id,
    stripe_customer_id: intent.stripe_customer_id,
    stripe_price_id: intent.stripe_price_id,
    stripe_invoice_id: intent.stripe_invoice_id,
    stripe_checkout_session_id: intent.stripe_checkout_session_id,
    stripe_metadata: JSON.parse(intent.stripe_metadata),
    created_at: intent.created_at,
    updated_at: intent.updated_at,
    settled_at: intent.settled_at,
    voided_at: intent.voided_at,
  }
}

export async function createSettlementContractForAccount(
  input: CreateContractInput,
  env: Env,
  account: AccountAuthContext,
  idempotencyKey: string,
) {
  const requestHash = await sha256(canonicalJson(input))
  const scope = `settlement_contract:create:${account.account_id}`
  const lock = await beginIdempotentMutation(env, scope, idempotencyKey, requestHash)

  if (lock.replay) {
    assertCompletedReplay(lock.existing)
    const existingContract = await getSettlementContractByIdempotency(env.DB, account.account_id, idempotencyKey)
    if (!existingContract) {
      throw new SettlementError(409, 'Idempotency key completed but contract record is missing')
    }
    return {
      contract: contractSummary(existingContract),
      replayed: true,
    }
  }

  try {
    const now = nowUnix()
    const taskSchemaJson = canonicalJson(input.task_schema)
    const outputSchemaJson = input.output_schema ? canonicalJson(input.output_schema) : null
    const requirementsHash = input.requirements_hash ?? await sha256(taskSchemaJson)

    if (input.status === 'assigned' && !input.assigned_account_id) {
      throw new SettlementError(400, 'assigned_account_id is required when status is assigned')
    }

    const initialStatus: SettlementContractStatus = input.status
      ?? (input.assigned_account_id ? 'assigned' : 'open')

    const contract: SettlementContractRow = {
      contract_id: crypto.randomUUID(),
      account_id: account.account_id,
      assigned_account_id: input.assigned_account_id ?? null,
      title: input.title,
      task_schema_json: taskSchemaJson,
      output_schema_json: outputSchemaJson,
      requirements_hash: requirementsHash,
      budget_cents: input.budget_cents,
      currency: normalizeCurrency(input.currency),
      status: initialStatus,
      idempotency_key: idempotencyKey,
      created_at: now,
      updated_at: now,
      opened_at: initialStatus === 'draft' ? null : now,
      assigned_at: initialStatus === 'assigned' ? now : null,
      cancelled_at: null,
      settled_at: null,
    }

    await createSettlementContract(env.DB, contract)
    await resolveMutation(env, scope, idempotencyKey, 'completed', contract.contract_id)

    return {
      contract: contractSummary(contract),
      replayed: false,
    }
  } catch (err) {
    await rejectMutation(env, scope, idempotencyKey, err)
    throw err
  }
}

export async function getSettlementContractForAccount(
  contractId: string,
  env: Env,
  account: AccountAuthContext,
) {
  const contract = assertVisibleContract(await getSettlementContractById(env.DB, contractId), account.account_id)
  const submissions = await listSettlementSubmissionsForContract(env.DB, contract.contract_id, 10)
  const submissionsWithHashes = await Promise.all(
    submissions.map(async submission => ({
      ...submissionSummary(submission),
      output_hashes: (await listSettlementOutputHashesForSubmission(env.DB, submission.submission_id)).map(outputHashSummary),
    })),
  )

  return {
    contract: contractSummary(contract),
    submissions: submissionsWithHashes,
  }
}

export async function createSettlementSubmissionForContract(
  contractId: string,
  input: CreateSubmissionInput,
  env: Env,
  account: AccountAuthContext,
  idempotencyKey: string,
) {
  const contract = await getSettlementContractById(env.DB, contractId)
  if (!contract) throw new SettlementError(404, 'Contract not found')
  if (!canSubmitContract(contract, account.account_id)) {
    throw new SettlementError(403, 'Account is not authorized to submit for this contract')
  }
  if (contract.status === 'cancelled' || contract.status === 'settled_test_mode') {
    throw new SettlementError(409, `Contract status ${contract.status} does not accept submissions`)
  }

  const scope = `settlement_submission:create:${contract.contract_id}`
  const requestHash = await sha256(canonicalJson(input))
  const lock = await beginIdempotentMutation(env, scope, idempotencyKey, requestHash)

  if (lock.replay) {
    assertCompletedReplay(lock.existing)
    const existingSubmission = await getSettlementSubmissionByIdempotency(env.DB, contract.contract_id, idempotencyKey)
    if (!existingSubmission) {
      throw new SettlementError(409, 'Idempotency key completed but submission record is missing')
    }
    return {
      submission: submissionSummary(existingSubmission),
      contract_transition: {
        from_status: contract.status,
        to_status: contract.status,
      },
      replayed: true,
    }
  }

  try {
    const now = nowUnix()
    const submission: SettlementSubmissionRow = {
      submission_id: crypto.randomUUID(),
      contract_id: contract.contract_id,
      submitted_by_account_id: account.account_id,
      payload_hash: input.payload_hash,
      payload_bytes: input.payload_bytes ?? 0,
      payload_locator: input.payload_locator ?? null,
      metadata_json: canonicalJson(input.metadata ?? {}),
      status: 'submitted',
      idempotency_key: idempotencyKey,
      created_at: now,
      updated_at: now,
      reviewed_at: null,
    }

    await createSettlementSubmission(env.DB, submission)

    const nextContractStatus: SettlementContractStatus =
      contract.status === 'validated' || contract.status === 'settlement_pending'
        ? contract.status
        : 'submitted'

    if (nextContractStatus !== contract.status) {
      await updateSettlementContractStatus(env.DB, contract.contract_id, nextContractStatus, now)
    }

    await resolveMutation(env, scope, idempotencyKey, 'completed', submission.submission_id)

    return {
      submission: submissionSummary(submission),
      contract_transition: {
        from_status: contract.status,
        to_status: nextContractStatus,
      },
      replayed: false,
    }
  } catch (err) {
    await rejectMutation(env, scope, idempotencyKey, err)
    throw err
  }
}

export async function recordSettlementOutputHash(
  submissionId: string,
  input: RecordOutputHashInput,
  env: Env,
  account: AccountAuthContext,
  idempotencyKey: string,
) {
  const submissionWithContract = await getSubmissionWithContractById(env.DB, submissionId)
  if (!submissionWithContract) throw new SettlementError(404, 'Submission not found')

  const accountCanRecord =
    submissionWithContract.submitted_by_account_id === account.account_id
    || submissionWithContract.contract_account_id === account.account_id

  if (!accountCanRecord) {
    throw new SettlementError(403, 'Account is not authorized to record hashes for this submission')
  }

  const outputLabel = input.output_label ?? 'primary'
  const scope = `settlement_output_hash:record:${submissionWithContract.submission_id}:${outputLabel}`
  const requestHash = await sha256(canonicalJson(input))
  const lock = await beginIdempotentMutation(env, scope, idempotencyKey, requestHash)

  if (lock.replay) {
    assertCompletedReplay(lock.existing)

    const existingOutputHash = await getSettlementOutputHashBySubmissionLabel(
      env.DB,
      submissionWithContract.submission_id,
      outputLabel,
    )
    if (!existingOutputHash) {
      throw new SettlementError(409, 'Idempotency key completed but output hash record is missing')
    }

    return {
      output_hash: outputHashSummary(existingOutputHash),
      replayed: true,
    }
  }

  try {
    const existingOutputHash = await getSettlementOutputHashBySubmissionLabel(
      env.DB,
      submissionWithContract.submission_id,
      outputLabel,
    )

    if (existingOutputHash) {
      const sameRecord =
        existingOutputHash.output_hash === input.output_hash
        && existingOutputHash.algorithm === (input.algorithm ?? 'sha256')
        && (existingOutputHash.signature ?? null) === (input.signature ?? null)
        && existingOutputHash.hash_metadata_json === canonicalJson(input.hash_metadata ?? {})

      if (!sameRecord) {
        throw new SettlementError(409, 'Output label already exists with different hash content')
      }

      await resolveMutation(env, scope, idempotencyKey, 'completed', existingOutputHash.output_hash_id)
      return {
        output_hash: outputHashSummary(existingOutputHash),
        replayed: true,
      }
    }

    const now = nowUnix()
    const outputHash: SettlementOutputHashRow = {
      output_hash_id: crypto.randomUUID(),
      submission_id: submissionWithContract.submission_id,
      output_label: outputLabel,
      algorithm: input.algorithm ?? 'sha256',
      output_hash: input.output_hash,
      signature: input.signature ?? null,
      hash_metadata_json: canonicalJson(input.hash_metadata ?? {}),
      created_at: now,
    }

    await createSettlementOutputHash(env.DB, outputHash)
    await resolveMutation(env, scope, idempotencyKey, 'completed', outputHash.output_hash_id)

    return {
      output_hash: outputHashSummary(outputHash),
      replayed: false,
    }
  } catch (err) {
    await rejectMutation(env, scope, idempotencyKey, err)
    throw err
  }
}

export async function recordSettlementValidationForSubmission(
  submissionId: string,
  input: RecordValidationInput,
  env: Env,
  account: AccountAuthContext,
  idempotencyKey: string,
) {
  const submissionWithContract = await getSubmissionWithContractById(env.DB, submissionId)
  if (!submissionWithContract) throw new SettlementError(404, 'Submission not found')

  if (submissionWithContract.contract_account_id !== account.account_id) {
    throw new SettlementError(403, 'Only the contract owner can record settlement validation')
  }

  if (submissionWithContract.contract_status === 'cancelled' || submissionWithContract.contract_status === 'settled_test_mode') {
    throw new SettlementError(409, `Contract status ${submissionWithContract.contract_status} does not accept validations`)
  }

  const scope = `settlement_validation:record:${submissionWithContract.submission_id}`
  const requestHash = await sha256(canonicalJson(input))
  const lock = await beginIdempotentMutation(env, scope, idempotencyKey, requestHash)

  if (lock.replay) {
    assertCompletedReplay(lock.existing)
    const existingValidation = await getSettlementValidationByIdempotency(
      env.DB,
      submissionWithContract.submission_id,
      idempotencyKey,
    )
    if (!existingValidation) {
      throw new SettlementError(409, 'Idempotency key completed but validation record is missing')
    }
    return {
      validation: validationSummary(existingValidation),
      replayed: true,
    }
  }

  try {
    const now = nowUnix()
    const validation: SettlementValidationRow = {
      validation_id: crypto.randomUUID(),
      contract_id: submissionWithContract.contract_id,
      submission_id: submissionWithContract.submission_id,
      validator_account_id: account.account_id,
      validator_kind: input.validator_kind,
      status: input.status,
      evidence_hash: input.evidence_hash,
      result_json: canonicalJson(input.result ?? {}),
      idempotency_key: idempotencyKey,
      created_at: now,
    }

    await createSettlementValidation(env.DB, validation)

    const nextSubmissionStatus = input.status === 'passed' ? 'accepted' : 'rejected'
    const nextContractStatus: SettlementContractStatus = input.status === 'passed'
      ? 'validated'
      : 'failed_validation'

    if (submissionWithContract.status !== nextSubmissionStatus) {
      await updateSettlementSubmissionStatus(env.DB, submissionWithContract.submission_id, nextSubmissionStatus, now)
    }
    if (submissionWithContract.contract_status !== nextContractStatus) {
      await updateSettlementContractStatus(env.DB, submissionWithContract.contract_id, nextContractStatus, now)
    }

    await resolveMutation(env, scope, idempotencyKey, 'completed', validation.validation_id)

    return {
      validation: validationSummary(validation),
      submission_transition: {
        from_status: submissionWithContract.status,
        to_status: nextSubmissionStatus,
      },
      contract_transition: {
        from_status: submissionWithContract.contract_status,
        to_status: nextContractStatus,
      },
      replayed: false,
    }
  } catch (err) {
    await rejectMutation(env, scope, idempotencyKey, err)
    throw err
  }
}

export async function createSettlementIntentForContract(
  contractId: string,
  input: CreateSettlementIntentInput,
  env: Env,
  account: AccountAuthContext,
  idempotencyKey: string,
  policyContext: SettlementIntentPolicyContext = { control_plane_approved: false },
) {
  const contract = await getSettlementContractById(env.DB, contractId)
  if (!contract) throw new SettlementError(404, 'Contract not found')

  if (contract.account_id !== account.account_id) {
    throw new SettlementError(403, 'Only the contract owner can create settlement intents')
  }

  if (contract.status === 'cancelled' || contract.status === 'settled_test_mode') {
    throw new SettlementError(409, `Contract status ${contract.status} does not accept settlement intents`)
  }

  assertStripeTestModeOnly(input)

  const effectivePolicyDecisionRef = normalizeOptionalString(
    policyContext.decision_ref ?? input.policy_gate_decision_ref ?? null,
  )
  const controlPlaneApproved = normalizeControlPlaneApproved(policyContext.control_plane_approved)
  //
  // ── Idempotency Hash Contract (Settlement Intent) ─────────────────────
  //
  // The idempotency request_hash for settlement intent creation is computed
  // from the canonical JSON of TWO things:
  //
  //   1. body — the parsed CreateSettlementIntentInput (canonicalized
  //      with sorted keys so field order doesn't matter).
  //   2. policy_context — the derived policy authorization state:
  //        • control_plane_approved (boolean): whether the per-request
  //          control-plane token was accepted. Derived by hasControlPlaneToken()
  //          from the X-Control-Plane-Token or Authorization header, but the
  //          raw secret token is NEVER included in the hash.
  //        • decision_ref (string|null): the effective policy-gate decision
  //          reference, normalized from the X-Policy-Gate-Decision-Ref header
  //          or the body's policy_gate_decision_ref field.
  //
  // What is DELIBERATELY EXCLUDED from the hash:
  //   — The raw value of X-Control-Plane-Token / Authorization (the secret).
  //   — Any other env-bound secret (APPROVAL_BACKEND_TOKEN, etc.).
  //   — Request metadata (timestamps, client IP, User-Agent).
  //
  // WHY: Including derived policy state (boolean + decision_ref) makes the
  // idempotency key conflict when the same body is replayed with different
  // policy-gate headers (e.g., a previously-unapproved intent replayed with
  // a control-plane token added). Excluding the raw secret token prevents
  // the secret from being persisted in the request_hash column, keeps the
  // idempotency store from becoming a secrets surface, and means a rotated
  // token doesn't invalidate old idempotency records.
  //
  // This contract also means: a future release that adds durable approval
  // records (decision_id instead of a freeform decision_ref) should include
  // the durable decision_id in the hash, not just the boolean+ref pair.
  // See brain/decisions/2026-05-18-approval-storage-durable-ids.md.
  //
  const scope = `settlement_intent:create:${contract.contract_id}`
  const requestHash = await sha256(canonicalJson({
    body: input,
    policy_context: {
      control_plane_approved: controlPlaneApproved,
      decision_ref: effectivePolicyDecisionRef,
    },
  }))
  const lock = await beginIdempotentMutation(env, scope, idempotencyKey, requestHash)

  if (lock.replay) {
    assertCompletedReplay(lock.existing)
    const existingIntent = await getSettlementIntentByIdempotency(env.DB, contract.contract_id, idempotencyKey)
    if (!existingIntent) {
      throw new SettlementError(409, 'Idempotency key completed but settlement intent is missing')
    }
    return {
      intent: intentSummary(existingIntent),
      contract_transition: {
        from_status: contract.status,
        to_status: contract.status,
      },
      replayed: true,
    }
  }

  try {
    const submission = input.submission_id
      ? await getSettlementSubmissionById(env.DB, input.submission_id)
      : await getLatestSubmissionForContract(env.DB, contract.contract_id)

    if (!submission) {
      throw new SettlementError(409, 'Settlement intent requires an existing submission')
    }

    if (submission.contract_id !== contract.contract_id) {
      throw new SettlementError(409, 'Submission does not belong to the requested contract')
    }

    const latestValidation = await getLatestSettlementValidationForSubmission(env.DB, submission.submission_id)
    const readiness = evaluateSettlementIntentReadiness({
      latestValidationStatus: latestValidation?.status ?? null,
    })

    if (readiness.intent_status !== 'ready_for_test_capture') {
      throw new SettlementError(
        409,
        readiness.policy_gate_reason === 'deterministic_validation_failed'
          ? 'Settlement intent requires deterministic validation success; latest validation failed'
          : 'Settlement intent requires deterministic validation success',
      )
    }

    const policyGate = evaluateSettlementIntentPolicyGate({
      intentStatus: readiness.intent_status,
      controlPlaneApproved,
      decisionRef: effectivePolicyDecisionRef,
    })
    const now = nowUnix()

    const intent: SettlementIntentRow = {
      intent_id: crypto.randomUUID(),
      contract_id: contract.contract_id,
      submission_id: submission.submission_id,
      account_id: account.account_id,
      amount_cents: input.amount_cents ?? contract.budget_cents,
      currency: normalizeCurrency(input.currency ?? contract.currency),
      status: policyGate.intent_status,
      policy_gate_status: policyGate.policy_gate_status,
      policy_gate_reason: policyGate.policy_gate_reason,
      policy_gate_decision_ref: policyGate.policy_gate_decision_ref,
      policy_gate_checked_at: now,
      stripe_mode: 'test',
      stripe_payment_intent_id: input.stripe_payment_intent_id ?? null,
      stripe_customer_id: input.stripe_customer_id ?? null,
      stripe_price_id: input.stripe_price_id ?? null,
      stripe_invoice_id: input.stripe_invoice_id ?? null,
      stripe_checkout_session_id: input.stripe_checkout_session_id ?? null,
      stripe_metadata: canonicalJson(input.stripe_metadata ?? {}),
      idempotency_key: idempotencyKey,
      created_at: now,
      updated_at: now,
      settled_at: null,
      voided_at: null,
    }

    await createSettlementIntent(env.DB, intent)

    const nextContractStatus: SettlementContractStatus =
      policyGate.should_transition_contract_to_settlement_pending
        ? 'settlement_pending'
        : contract.status

    if (nextContractStatus !== contract.status) {
      await updateSettlementContractStatus(env.DB, contract.contract_id, nextContractStatus, now)
    }

    await resolveMutation(env, scope, idempotencyKey, 'completed', intent.intent_id)

    return {
      intent: intentSummary(intent),
      contract_transition: {
        from_status: contract.status,
        to_status: nextContractStatus,
      },
      replayed: false,
    }
  } catch (err) {
    await rejectMutation(env, scope, idempotencyKey, err)
    throw err
  }
}

export async function loadReplayIntentById(intentId: string, env: Env) {
  const intent = await getSettlementIntentById(env.DB, intentId)
  return intent ? intentSummary(intent) : null
}

export function asHttpError(err: unknown): { status: number; message: string } {
  if (err instanceof SettlementError) {
    return { status: err.status, message: err.message }
  }
  if (err instanceof z.ZodError) {
    return { status: 400, message: err.issues.map(issue => issue.message).join('; ') }
  }
  return {
    status: 400,
    message: err instanceof Error ? err.message : String(err),
  }
}
