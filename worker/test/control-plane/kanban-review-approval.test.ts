import { describe, expect, test } from 'bun:test'
import {
  buildKanbanReviewCallbackData,
  dispatchReviewTaskToTelegram,
  extractReviewPacket,
  handleKanbanReviewCallback,
  type KanbanReviewBackend,
  type KanbanReviewTaskSnapshot,
  type TelegramApiClient,
} from '../../src/control-plane/kanban-review-approval'

const reviewTaskId = 't_deadbeef'
const callbackSecret = 'test-kanban-callback-secret'
const allowedTelegramUser = '12345'
const issuedAtUnix = 1778932800
const nowIso = '2026-05-17T10:20:00Z'

function buildReviewSnapshot(status = 'blocked'): KanbanReviewTaskSnapshot {
  return {
    task: {
      id: reviewTaskId,
      title: 'Settlement primitive closeout review',
      status,
      body: 'Close out settlement primitive schema + query layer with policy checks.',
    },
    comments: [
      {
        body: `review-required handoff:\n${JSON.stringify({
          summary: 'Settlement primitive schema + query layer shipped and validated.',
          changed_files: [
            'worker/src/db/schema.sql',
            'worker/src/db/queries.ts',
            'worker/src/db/migration-004-settlement-primitives.sql',
          ],
          verification: [
            'worker: npm run typecheck (pass)',
            'worker: npm run test:control-plane (pass)',
          ],
          residual_risk: [
            'Needs explicit reviewer confirmation on policy gate fallback path.',
          ],
        }, null, 2)}`,
      },
    ],
    events: [
      {
        kind: 'blocked',
        payload: {
          reason: 'review-required: settlement primitive patch needs human eyes on policy fallback.',
        },
      },
    ],
  }
}

class FakeKanbanReviewBackend implements KanbanReviewBackend {
  snapshot: KanbanReviewTaskSnapshot
  actions: string[]

  constructor(snapshot: KanbanReviewTaskSnapshot) {
    this.snapshot = structuredClone(snapshot)
    this.actions = []
  }

  async getTask(taskId: string): Promise<KanbanReviewTaskSnapshot> {
    if (taskId !== this.snapshot.task.id) throw new Error('Unexpected task lookup')
    return structuredClone(this.snapshot)
  }

  async addComment(taskId: string, body: string): Promise<void> {
    if (taskId !== this.snapshot.task.id) throw new Error('Unexpected task for addComment')
    this.actions.push('comment')
    this.snapshot.comments.push({ body })
  }

  async unblockTask(taskId: string): Promise<void> {
    if (taskId !== this.snapshot.task.id) throw new Error('Unexpected task for unblockTask')
    this.actions.push('unblock')
    this.snapshot.task.status = 'ready'
  }

  async blockTask(taskId: string, reason: string): Promise<void> {
    if (taskId !== this.snapshot.task.id) throw new Error('Unexpected task for blockTask')
    this.actions.push('block')
    this.snapshot.task.status = 'blocked'
    this.snapshot.events = [
      {
        kind: 'blocked',
        payload: { reason },
      },
      ...(this.snapshot.events ?? []),
    ]
  }
}

class FakeTelegramClient implements TelegramApiClient {
  payloads: Array<Record<string, unknown>>

  constructor() {
    this.payloads = []
  }

  async sendMessage(payload: Record<string, unknown>): Promise<{ ok: true; messageId: number }> {
    this.payloads.push(payload)
    return { ok: true, messageId: 77 }
  }

  async answerCallbackQuery(_payload: Record<string, unknown>): Promise<void> {}
}

describe('kanban review approvals via Telegram', () => {
  test('extracts a compact review packet from review-required handoff metadata', () => {
    const packet = extractReviewPacket(buildReviewSnapshot())

    expect(packet.taskId).toBe(reviewTaskId)
    expect(packet.summary).toBe('Settlement primitive schema + query layer shipped and validated.')
    expect(packet.changedFiles).toEqual([
      'worker/src/db/schema.sql',
      'worker/src/db/queries.ts',
      'worker/src/db/migration-004-settlement-primitives.sql',
    ])
    expect(packet.verification).toEqual([
      'worker: npm run typecheck (pass)',
      'worker: npm run test:control-plane (pass)',
    ])
    expect(packet.residualRisk).toEqual([
      'Needs explicit reviewer confirmation on policy gate fallback path.',
    ])
    expect(packet.reviewRequiredReason).toContain('review-required:')
  })

  test('dispatches review packet to Telegram with inline approve/reject callbacks', async () => {
    const backend = new FakeKanbanReviewBackend(buildReviewSnapshot())
    const telegramClient = new FakeTelegramClient()

    const result = await dispatchReviewTaskToTelegram({
      taskId: reviewTaskId,
      chatId: allowedTelegramUser,
      callbackSigningSecret: callbackSecret,
      issuedAtUnix,
      nonce: 'nonce01',
      backend,
      telegramClient,
    })

    expect(result.messageId).toBe(77)
    expect(result.reviewPacket.taskId).toBe(reviewTaskId)
    expect(result.approveCallbackData).toMatch(/^hgr1:a:/)
    expect(result.rejectCallbackData).toMatch(/^hgr1:r:/)

    const [payload] = telegramClient.payloads
    expect(payload.chat_id).toBe(allowedTelegramUser)
    expect(String(payload.text)).toContain(`Task: ${reviewTaskId}`)
    expect(String(payload.text)).toContain('Changed files:')
    expect(String(payload.text)).toContain('Verification:')
    expect(String(payload.text)).toContain('Residual risk:')
  })

  test('approve callback writes decision comment then unblocks task', async () => {
    const backend = new FakeKanbanReviewBackend(buildReviewSnapshot('blocked'))
    const callbackData = await buildKanbanReviewCallbackData({
      action: 'approve',
      taskId: reviewTaskId,
      issuedAtUnix,
      nonce: 'nonce01',
      secret: callbackSecret,
    })

    const result = await handleKanbanReviewCallback({
      update: {
        callback_query: {
          id: 'cb-approve-1',
          from: { id: Number(allowedTelegramUser), username: 'ceo' },
          data: callbackData,
        },
      },
      callbackSigningSecret: callbackSecret,
      allowedUsers: allowedTelegramUser,
      nowIso,
      backend,
    })

    expect(result.accepted).toBe(true)
    expect(result.action).toBe('approve')
    expect(result.mutated).toBe(true)
    expect(result.reason).toBe('applied')
    expect(backend.actions).toEqual(['comment', 'unblock'])
    expect(backend.snapshot.task.status).toBe('ready')

    const decisionComment = backend.snapshot.comments[backend.snapshot.comments.length - 1]?.body ?? ''
    expect(decisionComment).toContain('telegram_review_decision_v1')
    expect(decisionComment).toContain('"action": "approve"')
    expect(decisionComment).toContain('"telegram_user_id": "12345"')
    expect(decisionComment).toContain('"why": "Approved via Telegram inline control."')
  })

  test('reject callback writes decision comment and keeps/re-blocks task with reason', async () => {
    const backend = new FakeKanbanReviewBackend(buildReviewSnapshot('running'))
    const callbackData = await buildKanbanReviewCallbackData({
      action: 'reject',
      taskId: reviewTaskId,
      issuedAtUnix,
      nonce: 'nonce01',
      secret: callbackSecret,
    })

    const result = await handleKanbanReviewCallback({
      update: {
        callback_query: {
          id: 'cb-reject-1',
          from: { id: Number(allowedTelegramUser), username: 'ceo' },
          data: callbackData,
        },
      },
      callbackSigningSecret: callbackSecret,
      allowedUsers: allowedTelegramUser,
      nowIso,
      backend,
    })

    expect(result.accepted).toBe(true)
    expect(result.action).toBe('reject')
    expect(result.mutated).toBe(true)
    expect(result.reason).toBe('applied')
    expect(backend.actions).toEqual(['comment', 'block'])
    expect(backend.snapshot.task.status).toBe('blocked')

    const blockedReason = backend.snapshot.events?.[0]?.payload?.reason
    expect(String(blockedReason)).toContain('Rejected by CEO via Telegram')
  })

  test('duplicate callback data is idempotent and does not double-apply decisions', async () => {
    const backend = new FakeKanbanReviewBackend(buildReviewSnapshot('blocked'))
    const callbackData = await buildKanbanReviewCallbackData({
      action: 'approve',
      taskId: reviewTaskId,
      issuedAtUnix,
      nonce: 'nonce01',
      secret: callbackSecret,
    })

    const update = {
      callback_query: {
        id: 'cb-approve-dup',
        from: { id: Number(allowedTelegramUser), username: 'ceo' },
        data: callbackData,
      },
    }

    const first = await handleKanbanReviewCallback({
      update,
      callbackSigningSecret: callbackSecret,
      allowedUsers: allowedTelegramUser,
      nowIso,
      backend,
    })
    const second = await handleKanbanReviewCallback({
      update,
      callbackSigningSecret: callbackSecret,
      allowedUsers: allowedTelegramUser,
      nowIso,
      backend,
    })

    expect(first.mutated).toBe(true)
    expect(second.mutated).toBe(false)
    expect(second.reason).toBe('duplicate_decision')
    expect(backend.actions).toEqual(['comment', 'unblock'])
  })
})
