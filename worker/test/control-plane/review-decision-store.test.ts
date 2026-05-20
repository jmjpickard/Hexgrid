import { describe, expect, test } from 'bun:test'
import type { ApprovalDecisionAuditRow, ApprovalDecisionStateRow } from '../../src/lib/types'
import { applyReviewDecision } from '../../src/control-plane/review-approval-core'
import type { ReviewDecisionInput, ReviewDecisionResponse } from '../../src/control-plane/approval-backend'
import {
  createReviewAuditStore,
  ensureReviewDecisionPending,
  getReviewDecisionState,
  listReviewDecisionAudit,
} from '../../src/control-plane/review-decision-store'

class FakeD1Database {
  readonly states = new Map<string, ApprovalDecisionStateRow>()
  readonly audits = new Map<string, ApprovalDecisionAuditRow>()

  prepare(sql: string): FakeD1PreparedStatement {
    return new FakeD1PreparedStatement(this, sql)
  }
}

class FakeD1PreparedStatement {
  private args: unknown[] = []

  constructor(private readonly db: FakeD1Database, private readonly sql: string) {}

  bind(...args: unknown[]): FakeD1PreparedStatement {
    this.args = args
    return this
  }

  async first<T>(): Promise<T | null> {
    if (this.sql.includes('FROM approval_decision_states')) {
      return (this.db.states.get(String(this.args[0])) ?? null) as T | null
    }

    if (this.sql.includes('FROM approval_decisions') && this.sql.includes('idempotency_key')) {
      return (this.db.audits.get(auditKey(String(this.args[0]), String(this.args[1]))) ?? null) as T | null
    }

    throw new Error(`Unexpected first() SQL: ${this.sql}`)
  }

  async run(): Promise<void> {
    if (this.sql.includes('INSERT INTO approval_decision_states')) {
      if (this.sql.includes('DO NOTHING')) {
        const [taskId, createdAt, updatedAt] = this.args
        const key = String(taskId)
        if (!this.db.states.has(key)) {
          this.db.states.set(key, {
            task_id: key,
            state: 'pending',
            canonical_action: null,
            upstream_action: null,
            decision_id: null,
            actor_user_id: null,
            actor_email: null,
            decision_reason: null,
            decision_source: null,
            idempotency_key: null,
            created_at: Number(createdAt),
            updated_at: Number(updatedAt),
            decided_at: null,
          })
        }
        return
      }

      const row: ApprovalDecisionStateRow = {
        task_id: String(this.args[0]),
        state: this.args[1] as ApprovalDecisionStateRow['state'],
        canonical_action: this.args[2] as ApprovalDecisionStateRow['canonical_action'],
        upstream_action: this.args[3] as ApprovalDecisionStateRow['upstream_action'],
        decision_id: this.args[4] as string | null,
        actor_user_id: this.args[5] as string | null,
        actor_email: this.args[6] as string | null,
        decision_reason: this.args[7] as string | null,
        decision_source: this.args[8] as string | null,
        idempotency_key: this.args[9] as string | null,
        created_at: Number(this.args[10]),
        updated_at: Number(this.args[11]),
        decided_at: this.args[12] === null ? null : Number(this.args[12]),
      }

      const existing = this.db.states.get(row.task_id)
      if (!existing || existing.state === 'pending' || existing.decision_id === row.decision_id) {
        this.db.states.set(row.task_id, row)
      }
      return
    }

    if (this.sql.includes('INSERT INTO approval_decisions')) {
      const row: ApprovalDecisionAuditRow = {
        decision_id: String(this.args[0]),
        task_id: String(this.args[1]),
        action: this.args[2] as ApprovalDecisionAuditRow['action'],
        actor_user_id: String(this.args[3]),
        actor_email: String(this.args[4]),
        decision_reason: this.args[5] as string | null,
        decision_source: String(this.args[6]),
        idempotency_key: String(this.args[7]),
        upstream_result_json: String(this.args[8]),
        created_at: Number(this.args[9]),
      }
      const key = auditKey(row.task_id, row.idempotency_key)
      if (!this.db.audits.has(key)) this.db.audits.set(key, row)
      return
    }

    throw new Error(`Unexpected run() SQL: ${this.sql}`)
  }

  async all<T>(): Promise<{ results: T[] }> {
    if (this.sql.includes('FROM approval_decisions')) {
      const taskId = String(this.args[0])
      const limit = Number(this.args[1])
      const results = [...this.db.audits.values()]
        .filter(row => row.task_id === taskId)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, limit) as T[]
      return { results }
    }

    throw new Error(`Unexpected all() SQL: ${this.sql}`)
  }
}

function auditKey(taskId: string, idempotencyKey: string): string {
  return `${taskId}\0${idempotencyKey}`
}

function d1(fake: FakeD1Database): D1Database {
  return fake as unknown as D1Database
}

describe('review decision D1 store', () => {
  test('persists pending state idempotently before any reviewer action', async () => {
    const fake = new FakeD1Database()

    const first = await ensureReviewDecisionPending(d1(fake), 't_review', 1715800000)
    const second = await ensureReviewDecisionPending(d1(fake), 't_review', 1715809999)

    expect(first).toMatchObject({
      task_id: 't_review',
      state: 'pending',
      created_at: 1715800000,
      updated_at: 1715800000,
      decided_at: null,
    })
    expect(second.created_at).toBe(1715800000)
    expect(second.updated_at).toBe(1715800000)
    expect(fake.states.size).toBe(1)
  })

  test('shared store records terminal state and blocks duplicate cross-interface actions', async () => {
    const fake = new FakeD1Database()
    await ensureReviewDecisionPending(d1(fake), 't_review', 1715800000)

    let backendCalls = 0
    const backend = {
      async decideTask(_taskId: string, input: ReviewDecisionInput): Promise<ReviewDecisionResponse> {
        backendCalls += 1
        return {
          ok: true,
          task_id: 't_review',
          action: input.action,
          decision_id: 'dec_allowed',
        }
      },
    }

    const store = createReviewAuditStore(d1(fake))
    const first = await applyReviewDecision(backend, store, {
      task_id: 't_review',
      action: 'approve',
      reason: null,
      actor_user_id: 'dashboard:u_1',
      actor_email: 'reviewer@example.com',
      source: 'dashboard',
      idempotency_key: 'dashboard-key',
    }, { nowUnix: () => 1715800100 })

    const duplicateFromTelegram = await applyReviewDecision(backend, store, {
      task_id: 't_review',
      action: 'reject',
      reason: 'Telegram duplicate should not override approval.',
      actor_user_id: 'telegram:12345',
      actor_email: 'telegram+12345@local',
      source: 'telegram',
      idempotency_key: 'telegram-key',
    }, { nowUnix: () => 1715800200 })

    const state = await getReviewDecisionState(d1(fake), 't_review')
    const audit = await listReviewDecisionAudit(d1(fake), 't_review')

    expect(first).toMatchObject({
      state: 'allowed',
      action: 'approve',
      idempotent_replay: false,
    })
    expect(duplicateFromTelegram).toMatchObject({
      state: 'allowed',
      action: 'approve',
      idempotent_replay: true,
      decision_id: 'dec_allowed',
    })
    expect(backendCalls).toBe(1)
    expect(state).toMatchObject({
      task_id: 't_review',
      state: 'allowed',
      canonical_action: 'approve',
      upstream_action: 'approve',
      decision_id: 'dec_allowed',
      actor_email: 'reviewer@example.com',
      decision_source: 'dashboard',
      idempotency_key: 'dashboard-key',
      created_at: 1715800000,
      updated_at: 1715800100,
      decided_at: 1715800100,
    })
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      task_id: 't_review',
      actor_email: 'reviewer@example.com',
      decision_source: 'dashboard',
      idempotency_key: 'dashboard-key',
    })
  })
})
