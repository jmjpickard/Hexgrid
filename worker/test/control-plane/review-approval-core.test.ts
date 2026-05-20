import { describe, expect, test } from 'bun:test'
import type { ApprovalDecisionAuditRow, ApprovalDecisionStateRow } from '../../src/lib/types'
import type { ReviewDecisionInput, ReviewDecisionResponse } from '../../src/control-plane/approval-backend'
import {
  applyReviewDecision,
  applyReviewDecisionKanbanSemantics,
  buildReviewPacket,
  formatReviewPacket,
  mapReviewDecisionToKanbanSemantics,
  ReviewDecisionError,
} from '../../src/control-plane/review-approval-core'

describe('review-approval-core', () => {
  test('buildReviewPacket + formatReviewPacket produce compact review text', () => {
    const packet = buildReviewPacket({
      task_id: 't_123',
      title: 'Ship review core',
      status: 'blocked',
      summary: 'Refactor review decision handling.',
      changed_files: ['src/index.ts', 'src/control-plane/review-approval-core.ts'],
      verification: ['npm run typecheck', 'bun test test/control-plane/*.test.ts'],
      residual_risks: ['Need human review before merge'],
      comments: [],
      metadata: { tests_run: 2 },
    })

    const text = formatReviewPacket(packet)
    expect(text).toContain('Task: t_123')
    expect(text).toContain('Changed files:')
    expect(text).toContain('Verification:')
    expect(text).toContain('Residual risk:')
  })

  test('maps approval decisions to shared kanban comment/unblock/block semantics', () => {
    const approved = mapReviewDecisionToKanbanSemantics({
      task_id: 't_123',
      action: 'approve',
      reason: null,
      actor_user_id: 'u_1',
      actor_email: 'reviewer@example.com',
      source: 'dashboard',
      decision_id: 'dec_approve',
      decided_at_iso: '2026-05-19T12:00:00.000Z',
    })

    expect(approved.kanban_action).toBe('unblock')
    expect(approved.block_reason).toBeNull()
    expect(approved.comment_body).toContain('approval_decision_v1')
    expect(approved.comment_body).toContain('"action": "approve"')
    expect(approved.comment_body).toContain('"actor_email": "reviewer@example.com"')

    const rejected = mapReviewDecisionToKanbanSemantics({
      task_id: 't_123',
      action: 'reject',
      reason: 'Missing regression tests.',
      actor_user_id: 'telegram:12345',
      actor_email: 'telegram+12345@local',
      source: 'telegram',
      decision_id: 'dec_reject',
      decided_at_iso: '2026-05-19T12:01:00.000Z',
    })

    expect(rejected.kanban_action).toBe('block')
    expect(rejected.block_reason).toBe('Rejected by telegram telegram+12345@local: Missing regression tests.')
    expect(rejected.comment_body).toContain('"kanban_action": "block"')
  })

  test('maps change-request decisions to block semantics without losing canonical action', () => {
    const changeRequest = mapReviewDecisionToKanbanSemantics({
      task_id: 't_123',
      action: 'change-request',
      reason: 'Add focused duplicate handling coverage.',
      actor_user_id: 'u_1',
      actor_email: 'reviewer@example.com',
      source: 'dashboard',
      decision_id: 'dec_change',
      decided_at_iso: '2026-05-19T12:02:00.000Z',
    })

    expect(changeRequest.kanban_action).toBe('block')
    expect(changeRequest.block_reason).toBe('Change requested by dashboard reviewer@example.com: Add focused duplicate handling coverage.')
    expect(changeRequest.comment_body).toContain('"action": "change-request"')
    expect(changeRequest.comment_body).toContain('"upstream_action": "reject"')
  })

  test('applies shared kanban semantics through a backend-agnostic decision service', async () => {
    const calls: string[] = []
    const serviceBackend = {
      async addComment(taskId: string, body: string): Promise<void> {
        calls.push(`comment:${taskId}:${body.includes('approval_decision_v1')}`)
      },
      async unblockTask(taskId: string): Promise<void> {
        calls.push(`unblock:${taskId}`)
      },
      async blockTask(taskId: string, reason: string): Promise<void> {
        calls.push(`block:${taskId}:${reason}`)
      },
    }

    const approved = await applyReviewDecisionKanbanSemantics(serviceBackend, {
      task_id: 't_123',
      action: 'approve',
      reason: null,
      actor_user_id: 'u_1',
      actor_email: 'reviewer@example.com',
      source: 'dashboard',
      decision_id: 'dec_approve',
      decided_at_iso: '2026-05-19T12:00:00.000Z',
    })

    const changeRequest = await applyReviewDecisionKanbanSemantics(serviceBackend, {
      task_id: 't_456',
      action: 'change-request',
      reason: 'Tighten the handoff metadata.',
      actor_user_id: 'telegram:12345',
      actor_email: 'telegram+12345@local',
      source: 'telegram',
      decision_id: 'dec_change',
      decided_at_iso: '2026-05-19T12:02:00.000Z',
    })

    expect(approved.kanban_action).toBe('unblock')
    expect(changeRequest.kanban_action).toBe('block')
    expect(calls).toEqual([
      'comment:t_123:true',
      'unblock:t_123',
      'comment:t_456:true',
      'block:t_456:Change requested by telegram telegram+12345@local: Tighten the handoff metadata.',
    ])
  })

  test('applyReviewDecision maps change-request to upstream reject with normalized reason', async () => {
    let backendInput: ReviewDecisionInput | null = null
    let insertedRow: ApprovalDecisionAuditRow | null = null

    const backend = {
      async decideTask(_taskId: string, input: ReviewDecisionInput): Promise<ReviewDecisionResponse> {
        backendInput = input
        return {
          ok: true,
          task_id: 't_123',
          action: input.action,
          decision_id: 'dec_1',
        }
      },
    }

    const auditStore = {
      async getByTaskAndIdempotency(): Promise<ApprovalDecisionAuditRow | null> {
        return null
      },
      async insert(row: ApprovalDecisionAuditRow): Promise<void> {
        insertedRow = row
      },
    }

    const result = await applyReviewDecision(
      backend,
      auditStore,
      {
        task_id: 't_123',
        action: 'change-request',
        reason: 'Please add regression coverage.',
        actor_user_id: 'u_1',
        actor_email: 'reviewer@example.com',
        source: 'dashboard',
        idempotency_key: 'idem_123',
      },
      {
        nowUnix: () => 1715800000,
        createDecisionId: () => 'dec_fallback',
      },
    )

    expect(backendInput?.action).toBe('reject')
    expect(backendInput?.reason).toBe('Change request: Please add regression coverage.')

    expect(result.action).toBe('change-request')
    expect(result.upstream_action).toBe('reject')
    expect(result.idempotent_replay).toBe(false)

    expect(insertedRow?.action).toBe('reject')
    expect(insertedRow?.decision_reason).toBe('Change request: Please add regression coverage.')
    expect(insertedRow?.decision_id).toBe('dec_1')
  })

  test('applyReviewDecision persists terminal decision state after upstream success', async () => {
    let backendCalls = 0
    let insertedRow: ApprovalDecisionAuditRow | null = null
    let recordedState: ApprovalDecisionStateRow | null = null

    const backend = {
      async decideTask(_taskId: string, input: ReviewDecisionInput): Promise<ReviewDecisionResponse> {
        backendCalls += 1
        return {
          ok: true,
          task_id: 't_123',
          action: input.action,
          decision_id: 'dec_allowed',
        }
      },
    }

    const auditStore = {
      async getByTaskAndIdempotency(): Promise<ApprovalDecisionAuditRow | null> {
        return null
      },
      async getStateByTask(): Promise<ApprovalDecisionStateRow | null> {
        return {
          task_id: 't_123',
          state: 'pending',
          canonical_action: null,
          upstream_action: null,
          actor_user_id: null,
          actor_email: null,
          decision_reason: null,
          decision_source: null,
          idempotency_key: null,
          decision_id: null,
          created_at: 1715799999,
          updated_at: 1715799999,
          decided_at: null,
        }
      },
      async insert(row: ApprovalDecisionAuditRow): Promise<void> {
        insertedRow = row
      },
      async recordState(row: ApprovalDecisionStateRow): Promise<void> {
        recordedState = row
      },
    }

    const result = await applyReviewDecision(
      backend,
      auditStore,
      {
        task_id: 't_123',
        action: 'approve',
        reason: null,
        actor_user_id: 'u_reviewer',
        actor_email: 'reviewer@example.com',
        source: 'dashboard',
        idempotency_key: 'idem_allowed',
      },
      {
        nowUnix: () => 1715800200,
      },
    )

    expect(backendCalls).toBe(1)
    expect(insertedRow?.decision_id).toBe('dec_allowed')
    expect((result as { state?: string }).state).toBe('allowed')
    expect(recordedState).toMatchObject({
      task_id: 't_123',
      state: 'allowed',
      canonical_action: 'approve',
      upstream_action: 'approve',
      decision_id: 'dec_allowed',
      actor_user_id: 'u_reviewer',
      actor_email: 'reviewer@example.com',
      decision_reason: null,
      decision_source: 'dashboard',
      idempotency_key: 'idem_allowed',
      created_at: 1715799999,
      updated_at: 1715800200,
      decided_at: 1715800200,
    })
  })

  test('applyReviewDecision replays prior idempotent decision with canonical action', async () => {
    const prior: ApprovalDecisionAuditRow = {
      decision_id: 'dec_prior',
      task_id: 't_123',
      action: 'reject',
      actor_user_id: 'u_1',
      actor_email: 'reviewer@example.com',
      decision_reason: 'Change request: tighten tests',
      decision_source: 'dashboard',
      idempotency_key: 'idem_123',
      upstream_result_json: JSON.stringify({
        canonical_action: 'change-request',
        upstream_action: 'reject',
      }),
      created_at: 1715800100,
    }

    const backend = {
      async decideTask(): Promise<ReviewDecisionResponse> {
        throw new Error('backend should not be called for idempotent replay')
      },
    }

    const auditStore = {
      async getByTaskAndIdempotency(): Promise<ApprovalDecisionAuditRow | null> {
        return prior
      },
      async insert(): Promise<void> {
        throw new Error('insert should not be called for idempotent replay')
      },
    }

    const result = await applyReviewDecision(backend, auditStore, {
      task_id: 't_123',
      action: 'approve',
      reason: null,
      actor_user_id: 'u_2',
      actor_email: 'other@example.com',
      source: 'dashboard',
      idempotency_key: 'idem_123',
    })

    expect(result.idempotent_replay).toBe(true)
    expect(result.action).toBe('change-request')
    expect(result.upstream_action).toBe('reject')
    expect(result.decision_id).toBe('dec_prior')
    expect((result as { state?: string }).state).toBe('rejected')
    expect(result.kanban_semantics).toMatchObject({
      task_id: 't_123',
      action: 'change-request',
      upstream_action: 'reject',
      kanban_action: 'block',
      block_reason: 'Change requested by dashboard reviewer@example.com: tighten tests',
    })
  })

  test('applyReviewDecision treats already terminal task state as idempotent without upstream call', async () => {
    const backend = {
      async decideTask(): Promise<ReviewDecisionResponse> {
        throw new Error('backend should not be called once task decision state is terminal')
      },
    }

    const auditStore = {
      async getByTaskAndIdempotency(): Promise<ApprovalDecisionAuditRow | null> {
        return null
      },
      async getStateByTask(): Promise<ApprovalDecisionStateRow | null> {
        return {
          task_id: 't_123',
          state: 'allowed',
          canonical_action: 'approve',
          upstream_action: 'approve',
          actor_user_id: 'u_reviewer',
          actor_email: 'reviewer@example.com',
          decision_reason: null,
          decision_source: 'dashboard',
          idempotency_key: 'idem_allowed',
          decision_id: 'dec_allowed',
          created_at: 1715799999,
          updated_at: 1715800200,
          decided_at: 1715800200,
        }
      },
      async insert(): Promise<void> {
        throw new Error('insert should not be called for terminal state replay')
      },
      async recordState(): Promise<void> {
        throw new Error('terminal state should not be recorded twice')
      },
    }

    const result = await applyReviewDecision(backend, auditStore, {
      task_id: 't_123',
      action: 'reject',
      reason: 'Different duplicate path should not reapply upstream.',
      actor_user_id: 'u_2',
      actor_email: 'other@example.com',
      source: 'dashboard',
      idempotency_key: 'idem_different_duplicate',
    })

    expect(result.idempotent_replay).toBe(true)
    expect(result.action).toBe('approve')
    expect(result.upstream_action).toBe('approve')
    expect(result.decision_id).toBe('dec_allowed')
    expect((result as { state?: string }).state).toBe('allowed')
    expect(result.kanban_semantics).toMatchObject({
      task_id: 't_123',
      action: 'approve',
      upstream_action: 'approve',
      kanban_action: 'unblock',
      block_reason: null,
    })
  })

  test('applyReviewDecision requires reason for reject/change-request', async () => {
    const backend = {
      async decideTask(): Promise<ReviewDecisionResponse> {
        throw new Error('backend should not be called')
      },
    }

    const auditStore = {
      async getByTaskAndIdempotency(): Promise<ApprovalDecisionAuditRow | null> {
        return null
      },
      async insert(): Promise<void> {
        throw new Error('insert should not be called')
      },
    }

    await expect(
      applyReviewDecision(backend, auditStore, {
        task_id: 't_123',
        action: 'change-request',
        reason: '   ',
        actor_user_id: 'u_1',
        actor_email: 'reviewer@example.com',
        source: 'dashboard',
        idempotency_key: 'idem_123',
      }),
    ).rejects.toBeInstanceOf(ReviewDecisionError)
  })
})
