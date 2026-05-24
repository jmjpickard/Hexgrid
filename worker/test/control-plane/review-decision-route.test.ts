import { afterEach, describe, expect, test } from 'bun:test'
import worker from '../../src/index'
import type { ApprovalDecisionAuditRow, ApprovalDecisionStateRow } from '../../src/lib/types'

class FakeD1Database {
  readonly states = new Map<string, ApprovalDecisionStateRow>()
  readonly audits = new Map<string, ApprovalDecisionAuditRow>()
  sessionUser: { user_id: string; email: string; email_verified_at: number | null } | null = null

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
    if (this.sql.includes('FROM sessions s') && this.sql.includes('INNER JOIN users u')) {
      return (this.db.sessionUser ?? null) as T | null
    }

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
    if (this.sql.includes('FROM approval_decisions')) return { results: [] }
    throw new Error(`Unexpected all() SQL: ${this.sql}`)
  }
}

function auditKey(taskId: string, idempotencyKey: string): string {
  return `${taskId}\0${idempotencyKey}`
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('review decision route control-plane proxy', () => {
  test('accepts trusted factory proxy decisions with explicit actor fields and writes durable audit state', async () => {
    const fakeDb = new FakeD1Database()
    const upstreamCalls: Array<{ input: string; init: RequestInit; body: Record<string, unknown> }> = []
    globalThis.fetch = (async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      upstreamCalls.push({ input: String(input), init: init ?? {}, body })
      return Response.json({ ok: true, task_id: 't_route', action: body.action, decision_id: 'dec_route' })
    }) as typeof fetch

    const response = await worker.fetch(new Request('https://hexgrid.example.com/api/review/tasks/t_route/decision', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Control-Plane-Token': 'factory-token',
        'Idempotency-Key': 'dashboard-idem-1',
      },
      body: JSON.stringify({
        action: 'approve',
        actor_user_id: 'cf-access:jack@example.com',
        actor_email: 'jack@example.com',
        source: 'dashboard',
        idempotency_key: 'dashboard-idem-1',
        audit_context: { surface: 'factory.jmjpickard.com' },
      }),
    }), {
      DB: fakeDb as unknown as D1Database,
      CONTROL_PLANE_API_TOKEN: 'factory-token',
      APPROVAL_ALLOWED_EMAILS: 'jack@example.com',
      APPROVAL_BACKEND_BASE_URL: 'https://approval-backend.example.com',
      APPROVAL_BACKEND_TOKEN: 'upstream-token',
    } as any)
    const body = await response.json() as { ok: boolean; actor_email: string; state: string }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: true, actor_email: 'jack@example.com', state: 'allowed' })
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].input).toBe('https://approval-backend.example.com/v1/review/tasks/t_route/decision')
    expect((upstreamCalls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer upstream-token')
    expect(upstreamCalls[0].body).toMatchObject({
      action: 'approve',
      actor_user_id: 'cf-access:jack@example.com',
      actor_email: 'jack@example.com',
      source: 'dashboard',
      idempotency_key: 'dashboard-idem-1',
    })
    expect(fakeDb.states.get('t_route')).toMatchObject({
      state: 'allowed',
      actor_email: 'jack@example.com',
      idempotency_key: 'dashboard-idem-1',
    })
    const auditRow = fakeDb.audits.get(auditKey('t_route', 'dashboard-idem-1'))
    expect(auditRow).toMatchObject({
      actor_email: 'jack@example.com',
      decision_source: 'dashboard',
    })
    const auditPayload = JSON.parse(auditRow?.upstream_result_json ?? '{}') as Record<string, unknown>
    expect(auditPayload.audit_context).toEqual({ surface: 'factory.jmjpickard.com' })
    expect(auditPayload.actor).toEqual({ user_id: 'cf-access:jack@example.com', email: 'jack@example.com' })
  })

  test('rejects non-dashboard source spoofing from session-authenticated dashboard callers', async () => {
    const fakeDb = new FakeD1Database()
    fakeDb.sessionUser = { user_id: 'user_jack', email: 'jack@example.com', email_verified_at: 1 }
    let upstreamCalled = false
    globalThis.fetch = (async () => {
      upstreamCalled = true
      return Response.json({ ok: true })
    }) as typeof fetch

    const response = await worker.fetch(new Request('https://hexgrid.example.com/api/review/tasks/t_route/decision', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'hg_session=session-token',
      },
      body: JSON.stringify({
        action: 'approve',
        source: 'telegram',
        idempotency_key: 'session-idem-1',
      }),
    }), {
      DB: fakeDb as unknown as D1Database,
      APPROVAL_ALLOWED_EMAILS: 'jack@example.com',
      APPROVAL_BACKEND_BASE_URL: 'https://approval-backend.example.com',
      APPROVAL_BACKEND_TOKEN: 'upstream-token',
    } as any)

    expect(response.status).toBe(400)
    expect(upstreamCalled).toBe(false)
    expect(fakeDb.audits.size).toBe(0)
  })

  test('rejects trusted proxy actors outside the approver allowlist before calling upstream backend', async () => {
    let upstreamCalled = false
    globalThis.fetch = (async () => {
      upstreamCalled = true
      return Response.json({ ok: true })
    }) as typeof fetch

    const response = await worker.fetch(new Request('https://hexgrid.example.com/api/review/tasks/t_route/decision', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Control-Plane-Token': 'factory-token',
      },
      body: JSON.stringify({
        action: 'approve',
        actor_user_id: 'cf-access:intruder@example.com',
        actor_email: 'intruder@example.com',
        source: 'dashboard',
        idempotency_key: 'dashboard-idem-2',
      }),
    }), {
      DB: new FakeD1Database() as unknown as D1Database,
      CONTROL_PLANE_API_TOKEN: 'factory-token',
      APPROVAL_ALLOWED_EMAILS: 'jack@example.com',
      APPROVAL_BACKEND_BASE_URL: 'https://approval-backend.example.com',
      APPROVAL_BACKEND_TOKEN: 'upstream-token',
    } as any)

    expect(response.status).toBe(403)
    expect(upstreamCalled).toBe(false)
  })
})
