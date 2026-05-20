import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import worker from '../../src/index'
import type { Env } from '../../src/lib/types'
import { sha256 } from '../../src/lib/auth'
import { createSettlementIntentForContract } from '../../src/settlement/service'

const SESSION_TOKEN = 'test-session-token'
const ACCOUNT_ID = '00000000-0000-4000-8000-000000000001'
const VALID_HASH = 'a'.repeat(64)

class TestD1PreparedStatement {
  constructor(
    private readonly database: Database,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]) {
    return new TestD1PreparedStatement(this.database, this.sql, params)
  }

  async first<T>() {
    return (this.database.query(this.sql).get(...this.params) as T | null) ?? null
  }

  async all<T>() {
    return {
      results: this.database.query(this.sql).all(...this.params) as T[],
      success: true,
      meta: {},
    }
  }

  async run() {
    const result = this.database.query(this.sql).run(...this.params) as {
      changes?: number
      lastInsertRowid?: number | bigint
    }

    return {
      success: true,
      meta: {
        changes: result.changes ?? 0,
        last_row_id: Number(result.lastInsertRowid ?? 0),
      },
    }
  }
}

class TestD1Database {
  readonly sqlite = new Database(':memory:')

  prepare(sql: string) {
    return new TestD1PreparedStatement(this.sqlite, sql)
  }

  close() {
    this.sqlite.close()
  }
}

async function createTestDb() {
  const db = new TestD1Database()
  const schemaSql = await Bun.file(new URL('../../src/db/schema.sql', import.meta.url)).text()
  db.sqlite.exec(schemaSql)
  return db
}

function createEnv(db: TestD1Database): Env {
  return {
    DB: db as unknown as D1Database,
    ENVIRONMENT: 'test',
  }
}

async function seedVerifiedSession(db: TestD1Database) {
  const now = 1_700_000_000
  const tokenHash = await sha256(SESSION_TOKEN)

  db.sqlite
    .query('INSERT INTO users (user_id, email, email_verified_at, created_at) VALUES (?, ?, ?, ?)')
    .run(ACCOUNT_ID, 'owner@example.com', now, now)
  db.sqlite
    .query('INSERT INTO sessions (session_id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('session-1', ACCOUNT_ID, tokenHash, 4_102_444_800, now)
}

async function createAuthedEnv() {
  const db = await createTestDb()
  await seedVerifiedSession(db)
  return { db, env: createEnv(db) }
}

async function settlementPost(
  env: Env,
  path: string,
  body: unknown,
  idempotencyKey?: string,
  extraHeaders: Record<string, string> = {},
) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    Cookie: `hg_session=${SESSION_TOKEN}`,
    ...extraHeaders,
  })

  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey)
  }

  return await worker.fetch(
    new Request(`https://worker.test${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
  )
}

function validContractBody(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Hash settlement docs',
    task_schema: { type: 'object', required: ['summary'] },
    output_schema: { type: 'object', required: ['summary'] },
    budget_cents: 1500,
    ...overrides,
  }
}

async function createValidatedSettlement(env: Env, suffix: string) {
  const contractResponse = await settlementPost(
    env,
    '/api/settlement/contracts',
    validContractBody({ title: `Validated settlement ${suffix}` }),
    `contract-${suffix}`,
  )
  const contractPayload = await contractResponse.json() as {
    contract: { contract_id: string }
  }
  expect(contractResponse.status).toBe(201)

  const submissionResponse = await settlementPost(
    env,
    `/api/settlement/contracts/${contractPayload.contract.contract_id}/submissions`,
    { payload_hash: VALID_HASH, metadata: { suffix } },
    `submission-${suffix}`,
  )
  const submissionPayload = await submissionResponse.json() as {
    submission: { submission_id: string }
  }
  expect(submissionResponse.status).toBe(201)

  const validationResponse = await settlementPost(
    env,
    `/api/settlement/submissions/${submissionPayload.submission.submission_id}/validations`,
    {
      validator_kind: 'unit_tests',
      status: 'passed',
      evidence_hash: 'e'.repeat(64),
      result: { tests_passed: 16, tests_failed: 0 },
    },
    `validation-${suffix}`,
  )
  expect(validationResponse.status).toBe(201)

  return {
    contractId: contractPayload.contract.contract_id,
    submissionId: submissionPayload.submission.submission_id,
  }
}


describe('settlement route idempotency', () => {
  test('requires Idempotency-Key on every mutating settlement route', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const routes = [
        {
          path: '/api/settlement/contracts',
          body: validContractBody(),
        },
        {
          path: '/api/settlement/contracts/00000000-0000-4000-8000-000000000010/submissions',
          body: { payload_hash: VALID_HASH },
        },
        {
          path: '/api/settlement/submissions/00000000-0000-4000-8000-000000000020/hashes',
          body: { output_hash: VALID_HASH },
        },
        {
          path: '/api/settlement/submissions/00000000-0000-4000-8000-000000000020/validations',
          body: { validator_kind: 'unit_tests', status: 'passed', evidence_hash: VALID_HASH },
        },
        {
          path: '/api/settlement/contracts/00000000-0000-4000-8000-000000000010/intents',
          body: {},
        },
      ]

      for (const route of routes) {
        const response = await settlementPost(env, route.path, route.body)
        const payload = await response.json() as { error: string }

        expect(response.status).toBe(400)
        expect(payload.error).toBe('Missing Idempotency-Key header')
      }
    } finally {
      db.close()
    }
  })

  test('replays a successful contract creation without creating a duplicate contract', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const firstResponse = await settlementPost(env, '/api/settlement/contracts', validContractBody(), 'contract-create-success')
      const firstPayload = await firstResponse.json() as {
        contract: { contract_id: string }
        replayed: boolean
      }

      expect(firstResponse.status).toBe(201)
      expect(firstPayload.replayed).toBe(false)

      const replayResponse = await settlementPost(env, '/api/settlement/contracts', validContractBody(), 'contract-create-success')
      const replayPayload = await replayResponse.json() as {
        contract: { contract_id: string }
        replayed: boolean
      }

      expect(replayResponse.status).toBe(200)
      expect(replayPayload.replayed).toBe(true)
      expect(replayPayload.contract.contract_id).toBe(firstPayload.contract.contract_id)

      const count = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_contracts').get() as { count: number }
      expect(count.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('rejects conflicting reuse of the same idempotency key deterministically', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const firstResponse = await settlementPost(env, '/api/settlement/contracts', validContractBody(), 'contract-create-conflict')
      expect(firstResponse.status).toBe(201)

      const conflictResponse = await settlementPost(
        env,
        '/api/settlement/contracts',
        validContractBody({ title: 'Different request body' }),
        'contract-create-conflict',
      )
      const conflictPayload = await conflictResponse.json() as { error: string }

      expect(conflictResponse.status).toBe(409)
      expect(conflictPayload.error).toBe('Idempotency key replayed with a different request body')

      const count = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_contracts').get() as { count: number }
      expect(count.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('replays previously rejected same-key requests with the original deterministic error', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const invalidAssignedContract = validContractBody({ status: 'assigned' })

      const firstResponse = await settlementPost(
        env,
        '/api/settlement/contracts',
        invalidAssignedContract,
        'contract-create-rejected',
      )
      const firstPayload = await firstResponse.json() as { error: string }

      expect(firstResponse.status).toBe(400)
      expect(firstPayload.error).toBe('assigned_account_id is required when status is assigned')

      const replayResponse = await settlementPost(
        env,
        '/api/settlement/contracts',
        invalidAssignedContract,
        'contract-create-rejected',
      )
      const replayPayload = await replayResponse.json() as { error: string }

      expect(replayResponse.status).toBe(firstResponse.status)
      expect(replayPayload.error).toBe(firstPayload.error)

      const count = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_contracts').get() as { count: number }
      expect(count.count).toBe(0)
    } finally {
      db.close()
    }
  })

  test('rejects too-short settlement policy decision refs before intent lookup', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const response = await settlementPost(
        env,
        '/api/settlement/contracts/00000000-0000-4000-8000-000000000010/intents',
        { stripe_mode: 'test' },
        'intent-short-policy-ref',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': 'short',
        },
      )
      const payload = await response.json() as { error: string }

      expect(response.status).toBe(400)
      expect(payload.error).toBe('X-Policy-Gate-Decision-Ref must be at least 8 characters')
    } finally {
      db.close()
    }
  })

  test('rejects overlong settlement policy decision refs before intent lookup', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const response = await settlementPost(
        env,
        '/api/settlement/contracts/00000000-0000-4000-8000-000000000010/intents',
        { stripe_mode: 'test' },
        'intent-overlong-policy-ref',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': 'a'.repeat(256),
        },
      )
      const payload = await response.json() as { error: string }

      expect(response.status).toBe(400)
      expect(payload.error).toBe('X-Policy-Gate-Decision-Ref is too long')
    } finally {
      db.close()
    }
  })

  test('trims header policy decision refs before persistence', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const { contractId } = await createValidatedSettlement(env, 'header-ref-trim')
      const response = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_header_ref_trim' },
        'intent-header-ref-trim',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': '  approval-header-ref-trim  ',
        },
      )
      const payload = await response.json() as {
        intent: { policy_gate_status: string; policy_gate_decision_ref: string }
      }

      expect(response.status).toBe(201)
      expect(payload.intent.policy_gate_status).toBe('allowed')
      expect(payload.intent.policy_gate_decision_ref).toBe('approval-header-ref-trim')
    } finally {
      db.close()
    }
  })

  test('uses body policy decision refs when header ref is absent', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const { contractId } = await createValidatedSettlement(env, 'body-ref-fallback')
      const response = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        {
          stripe_mode: 'test',
          stripe_payment_intent_id: 'pi_test_body_ref_fallback',
          policy_gate_decision_ref: '  approval-body-ref-fallback  ',
        },
        'intent-body-ref-fallback',
        {
          'X-Control-Plane-Token': 'test-control-token',
        },
      )
      const payload = await response.json() as {
        intent: { policy_gate_status: string; policy_gate_decision_ref: string }
      }

      expect(response.status).toBe(201)
      expect(payload.intent.policy_gate_status).toBe('allowed')
      expect(payload.intent.policy_gate_decision_ref).toBe('approval-body-ref-fallback')
    } finally {
      db.close()
    }
  })

  test('rejects settlement intent key reuse when approval decision ref changes', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const { contractId } = await createValidatedSettlement(env, 'decision-ref-change')
      const intentBody = { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_decision_ref_change' }
      const firstIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        intentBody,
        'intent-decision-ref-change',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': 'approval-decision-ref-a',
        },
      )
      const firstIntentPayload = await firstIntentResponse.json() as {
        intent: { policy_gate_status: string; policy_gate_decision_ref: string }
      }
      expect(firstIntentResponse.status).toBe(201)
      expect(firstIntentPayload.intent.policy_gate_status).toBe('allowed')
      expect(firstIntentPayload.intent.policy_gate_decision_ref).toBe('approval-decision-ref-a')

      const conflictResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        intentBody,
        'intent-decision-ref-change',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': 'approval-decision-ref-b',
        },
      )
      const conflictPayload = await conflictResponse.json() as { error: string }

      expect(conflictResponse.status).toBe(409)
      expect(conflictPayload.error).toBe('Idempotency key replayed with a different request body')

      const intentCount = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_intents').get() as { count: number }
      expect(intentCount.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('rejects settlement intent key reuse when approval boolean changes with same decision ref', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const { contractId } = await createValidatedSettlement(env, 'approval-bool-change')
      const intentBody = {
        stripe_mode: 'test',
        stripe_payment_intent_id: 'pi_test_approval_bool_change',
        policy_gate_decision_ref: 'approval-bool-change',
      }

      const blockedIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        intentBody,
        'intent-approval-bool-change',
      )
      const blockedIntentPayload = await blockedIntentResponse.json() as {
        intent: { policy_gate_status: string; policy_gate_reason: string }
      }
      expect(blockedIntentResponse.status).toBe(201)
      expect(blockedIntentPayload.intent.policy_gate_status).toBe('blocked')
      expect(blockedIntentPayload.intent.policy_gate_reason).toBe('control_plane_approval_required')

      const conflictResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractId}/intents`,
        intentBody,
        'intent-approval-bool-change',
        {
          'X-Control-Plane-Token': 'test-control-token',
        },
      )
      const conflictPayload = await conflictResponse.json() as { error: string }

      expect(conflictResponse.status).toBe(409)
      expect(conflictPayload.error).toBe('Idempotency key replayed with a different request body')

      const intentCount = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_intents').get() as { count: number }
      expect(intentCount.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('requires passed deterministic validation before policy-approved settlement intent can proceed', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const contractResponse = await settlementPost(
        env,
        '/api/settlement/contracts',
        validContractBody(),
        'contract-validation-gate',
      )
      const contractPayload = await contractResponse.json() as {
        contract: { contract_id: string }
      }
      expect(contractResponse.status).toBe(201)

      const submissionResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/submissions`,
        { payload_hash: VALID_HASH },
        'submission-validation-gate',
      )
      const submissionPayload = await submissionResponse.json() as {
        submission: { submission_id: string }
      }
      expect(submissionResponse.status).toBe(201)

      const approvalHeaders = {
        'X-Control-Plane-Token': 'test-control-token',
        'X-Policy-Gate-Decision-Ref': 'approval-validation-gate',
      }

      const missingValidationIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_missing_validation' },
        'intent-missing-validation',
        approvalHeaders,
      )
      const missingValidationIntentPayload = await missingValidationIntentResponse.json() as { error: string }
      expect(missingValidationIntentResponse.status).toBe(409)
      expect(missingValidationIntentPayload.error).toBe('Settlement intent requires deterministic validation success')

      const failedValidationResponse = await settlementPost(
        env,
        `/api/settlement/submissions/${submissionPayload.submission.submission_id}/validations`,
        {
          validator_kind: 'unit_tests',
          status: 'failed',
          evidence_hash: 'b'.repeat(64),
          result: { tests_passed: 13, tests_failed: 1 },
        },
        'validation-failed',
      )
      const failedValidationPayload = await failedValidationResponse.json() as {
        validation: { status: string }
        contract_transition: { to_status: string }
      }
      expect(failedValidationResponse.status).toBe(201)
      expect(failedValidationPayload.validation.status).toBe('failed')
      expect(failedValidationPayload.contract_transition.to_status).toBe('failed_validation')

      const failedValidationIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_failed_validation' },
        'intent-failed-validation',
        approvalHeaders,
      )
      const failedValidationIntentPayload = await failedValidationIntentResponse.json() as { error: string }
      expect(failedValidationIntentResponse.status).toBe(409)
      expect(failedValidationIntentPayload.error).toBe('Settlement intent requires deterministic validation success; latest validation failed')

      const passedValidationResponse = await settlementPost(
        env,
        `/api/settlement/submissions/${submissionPayload.submission.submission_id}/validations`,
        {
          validator_kind: 'unit_tests',
          status: 'passed',
          evidence_hash: 'c'.repeat(64),
          result: { tests_passed: 14, tests_failed: 0 },
        },
        'validation-passed',
      )
      const passedValidationPayload = await passedValidationResponse.json() as {
        validation: { status: string; validator_kind: string }
        submission_transition: { to_status: string }
        contract_transition: { to_status: string }
      }
      expect(passedValidationResponse.status).toBe(201)
      expect(passedValidationPayload.validation.status).toBe('passed')
      expect(passedValidationPayload.validation.validator_kind).toBe('unit_tests')
      expect(passedValidationPayload.submission_transition.to_status).toBe('accepted')
      expect(passedValidationPayload.contract_transition.to_status).toBe('validated')

      const liveModeIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        { stripe_mode: 'live', stripe_payment_intent_id: 'pi_live_blocked' },
        'intent-live-mode-blocked',
        approvalHeaders,
      )
      const liveModeIntentPayload = await liveModeIntentResponse.json() as { error: string }
      expect(liveModeIntentResponse.status).toBe(403)
      expect(liveModeIntentPayload.error).toBe('Stripe live-mode settlement is blocked; test mode is required')

      const allowedIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_validation_passed' },
        'intent-validation-passed',
        approvalHeaders,
      )
      const allowedIntentPayload = await allowedIntentResponse.json() as {
        intent: {
          status: string
          policy_gate_status: string
          stripe_mode: string
          policy_gate_decision_ref: string
        }
        contract_transition: { to_status: string }
      }
      expect(allowedIntentResponse.status).toBe(201)
      expect(allowedIntentPayload.intent.status).toBe('ready_for_test_capture')
      expect(allowedIntentPayload.intent.policy_gate_status).toBe('allowed')
      expect(allowedIntentPayload.intent.policy_gate_decision_ref).toBe('approval-validation-gate')
      expect(allowedIntentPayload.intent.stripe_mode).toBe('test')
      expect(allowedIntentPayload.contract_transition.to_status).toBe('settlement_pending')

      const validationCount = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_validations').get() as { count: number }
      const intentCount = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_intents').get() as { count: number }
      expect(validationCount.count).toBe(2)
      expect(intentCount.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('rejects settlement intent key reuse when policy-gate headers change the effective request', async () => {
    const { db, env } = await createAuthedEnv()
    env.CONTROL_PLANE_API_TOKEN = 'test-control-token'

    try {
      const contractResponse = await settlementPost(
        env,
        '/api/settlement/contracts',
        validContractBody(),
        'contract-policy-header-conflict',
      )
      const contractPayload = await contractResponse.json() as {
        contract: { contract_id: string }
      }
      expect(contractResponse.status).toBe(201)

      const submissionResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/submissions`,
        { payload_hash: VALID_HASH },
        'submission-policy-header-conflict',
      )
      const submissionPayload = await submissionResponse.json() as {
        submission: { submission_id: string }
      }
      expect(submissionResponse.status).toBe(201)

      const validationResponse = await settlementPost(
        env,
        `/api/settlement/submissions/${submissionPayload.submission.submission_id}/validations`,
        {
          validator_kind: 'unit_tests',
          status: 'passed',
          evidence_hash: 'd'.repeat(64),
          result: { tests_passed: 15, tests_failed: 0 },
        },
        'validation-policy-header-conflict',
      )
      expect(validationResponse.status).toBe(201)

      const intentBody = { stripe_mode: 'test', stripe_payment_intent_id: 'pi_test_policy_header_conflict' }
      const firstIntentResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        intentBody,
        'intent-policy-header-conflict',
      )
      const firstIntentPayload = await firstIntentResponse.json() as {
        intent: { policy_gate_status: string; policy_gate_reason: string }
        replayed: boolean
      }
      expect(firstIntentResponse.status).toBe(201)
      expect(firstIntentPayload.replayed).toBe(false)
      expect(firstIntentPayload.intent.policy_gate_status).toBe('blocked')
      expect(firstIntentPayload.intent.policy_gate_reason).toBe('control_plane_approval_required')

      const conflictResponse = await settlementPost(
        env,
        `/api/settlement/contracts/${contractPayload.contract.contract_id}/intents`,
        intentBody,
        'intent-policy-header-conflict',
        {
          'X-Control-Plane-Token': 'test-control-token',
          'X-Policy-Gate-Decision-Ref': 'approval-policy-header-conflict',
        },
      )
      const conflictPayload = await conflictResponse.json() as { error: string }

      expect(conflictResponse.status).toBe(409)
      expect(conflictPayload.error).toBe('Idempotency key replayed with a different request body')

      const intentCount = db.sqlite.query('SELECT COUNT(*) AS count FROM settlement_intents').get() as { count: number }
      expect(intentCount.count).toBe(1)
    } finally {
      db.close()
    }
  })

  test('service idempotency conflicts when decision ref changes with approval unchanged', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const { contractId } = await createValidatedSettlement(env, 'service-ref-change')
      const intentBody = {
        stripe_mode: 'test' as const,
        stripe_payment_intent_id: 'pi_test_service_ref_change',
      }
      const first = await createSettlementIntentForContract(
        contractId,
        intentBody,
        env,
        { account_id: ACCOUNT_ID },
        'intent-service-ref-change',
        { control_plane_approved: true, decision_ref: 'approval-service-ref-a' },
      )
      expect(first.intent.policy_gate_status).toBe('allowed')

      let errorMessage = ''
      try {
        await createSettlementIntentForContract(
          contractId,
          intentBody,
          env,
          { account_id: ACCOUNT_ID },
          'intent-service-ref-change',
          { control_plane_approved: true, decision_ref: 'approval-service-ref-b' },
        )
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err)
      }

      expect(errorMessage).toBe('Idempotency key replayed with a different request body')
    } finally {
      db.close()
    }
  })

  test('service idempotency conflicts when approval boolean changes with same decision ref', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const { contractId } = await createValidatedSettlement(env, 'service-approval-change')
      const intentBody = {
        stripe_mode: 'test' as const,
        stripe_payment_intent_id: 'pi_test_service_approval_change',
      }
      const first = await createSettlementIntentForContract(
        contractId,
        intentBody,
        env,
        { account_id: ACCOUNT_ID },
        'intent-service-approval-change',
        { control_plane_approved: false, decision_ref: 'approval-service-same-ref' },
      )
      expect(first.intent.policy_gate_status).toBe('blocked')
      expect(first.intent.policy_gate_reason).toBe('control_plane_approval_required')

      let errorMessage = ''
      try {
        await createSettlementIntentForContract(
          contractId,
          intentBody,
          env,
          { account_id: ACCOUNT_ID },
          'intent-service-approval-change',
          { control_plane_approved: true, decision_ref: 'approval-service-same-ref' },
        )
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err)
      }

      expect(errorMessage).toBe('Idempotency key replayed with a different request body')
    } finally {
      db.close()
    }
  })

  test('service normalizes non-boolean approval values before policy evaluation', async () => {
    const { db, env } = await createAuthedEnv()

    try {
      const { contractId } = await createValidatedSettlement(env, 'service-non-boolean-approval')
      const result = await createSettlementIntentForContract(
        contractId,
        {
          stripe_mode: 'test' as const,
          stripe_payment_intent_id: 'pi_test_service_non_boolean_approval',
        },
        env,
        { account_id: ACCOUNT_ID },
        'intent-service-non-boolean-approval',
        {
          control_plane_approved: 'true' as unknown as boolean,
          decision_ref: 'approval-service-non-boolean',
        },
      )

      expect(result.intent.policy_gate_status).toBe('blocked')
      expect(result.intent.policy_gate_reason).toBe('control_plane_approval_required')
      expect(result.intent.policy_gate_decision_ref).toBeNull()
    } finally {
      db.close()
    }
  })
})
