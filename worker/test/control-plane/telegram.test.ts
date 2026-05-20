import { describe, expect, test } from 'bun:test'
import { readIntentState } from '../../src/control-plane/intent-state'
import {
  buildCallbackData,
  buildTelegramApprovalMessage,
  handleTelegramCallback,
  parseAllowedTelegramUsers,
} from '../../src/control-plane/telegram'

const intentId = 'hexgrid-phase-1-2-telegram-hitl-2026-05-16'
const secret = 'test-callback-signing-secret'
const allowedUser = '12345'
const nowIso = '2026-05-16T12:00:00Z'

function intentDocument(state = 'pending'): string {
  return `---
title: Test Intent
type: implementation_intent
intent_id: ${intentId}
state: ${state}
status: ${state}
review_state: ${state}
audit_trail:
  ceo_telegram_id: null
  interaction_timestamp: null
  callback_payload_hash: null
  security_warning_flag: false
  events:
    - timestamp: 2026-05-16T00:00:00Z
      event: intent_created
      actor: codex
      note: Test intent created.
---

# Test Intent
`
}

async function updateFor(action: 'approve' | 'reject', userId = allowedUser, callbackSecret = secret) {
  return {
    callback_query: {
      id: 'callback-1',
      from: { id: userId, username: 'ceo' },
      data: await buildCallbackData({
        action,
        intentId,
        issuedAtUnix: 1778932800,
        nonce: 'nonce-01',
        secret: callbackSecret,
      }),
    },
  }
}

describe('Telegram HITL control plane', () => {
  test('creates approve and reject callback payloads with verifiable signatures', async () => {
    const approve = await buildCallbackData({
      action: 'approve',
      intentId,
      issuedAtUnix: 1778932800,
      nonce: 'nonce-01',
      secret,
    })
    const reject = await buildCallbackData({
      action: 'reject',
      intentId,
      issuedAtUnix: 1778932800,
      nonce: 'nonce-01',
      secret,
    })

    expect(approve).toMatch(/^hg1:a:/)
    expect(reject).toMatch(/^hg1:r:/)
    expect(approve).not.toBe(reject)
    expect(approve.length).toBeLessThanOrEqual(64)
    expect(reject.length).toBeLessThanOrEqual(64)
  })

  test('formats Telegram approval message with inline approve and reject buttons', async () => {
    const message = await buildTelegramApprovalMessage({
      chatId: allowedUser,
      intentId,
      title: 'Phase 1.2 Approval',
      summary: 'Approve local Telegram HITL implementation.',
      callbackSigningSecret: secret,
      issuedAtUnix: 1778932800,
      nonce: 'nonce-01',
    })

    expect(message).toMatchObject({
      chat_id: allowedUser,
      reply_markup: {
        inline_keyboard: [[
          { text: 'Approve ✅' },
          { text: 'Reject ❌' },
        ]],
      },
    })
  })

  test('parses allowed Telegram users from comma and whitespace separated config', () => {
    expect(parseAllowedTelegramUsers('12345, 67890\n24680')).toEqual(new Set(['12345', '67890', '24680']))
  })

  test('allowed user approval transitions pending intent to allowed and populates audit trail', async () => {
    const result = await handleTelegramCallback(await updateFor('approve'), intentDocument(), {
      allowedUsers: allowedUser,
      callbackSigningSecret: secret,
    }, nowIso)

    expect(result.accepted).toBe(true)
    expect(readIntentState(result.contents)).toBe('allowed')
    expect(result.contents).toContain('ceo_telegram_id: 12345')
    expect(result.contents).toContain(`interaction_timestamp: ${nowIso}`)
    expect(result.contents).toContain('callback_payload_hash:')
    expect(result.contents).toContain('event: callback_allowed')
  })

  test('unauthorized user callback is dropped and records a security warning without changing state', async () => {
    const result = await handleTelegramCallback(await updateFor('approve', '99999'), intentDocument(), {
      allowedUsers: allowedUser,
      callbackSigningSecret: secret,
    }, nowIso)

    expect(result.accepted).toBe(false)
    expect(readIntentState(result.contents)).toBe('pending')
    expect(result.contents).toContain('security_warning_flag: true')
    expect(result.contents).toContain('event: unauthorized_callback_dropped')
  })

  test('allowed user rejection transitions pending intent to rejected', async () => {
    const result = await handleTelegramCallback(await updateFor('reject'), intentDocument(), {
      allowedUsers: allowedUser,
      callbackSigningSecret: secret,
    }, nowIso)

    expect(result.accepted).toBe(true)
    expect(readIntentState(result.contents)).toBe('rejected')
    expect(result.contents).toContain('event: callback_rejected')
  })

  test('invalid callback signature is rejected without changing state', async () => {
    const update = await updateFor('approve')
    update.callback_query.data = `${update.callback_query.data.slice(0, -4)}dead`

    const result = await handleTelegramCallback(update, intentDocument(), {
      allowedUsers: allowedUser,
      callbackSigningSecret: secret,
    }, nowIso)

    expect(result.accepted).toBe(false)
    expect(readIntentState(result.contents)).toBe('pending')
    expect(result.contents).toContain('security_warning_flag: true')
    expect(result.contents).toContain('event: invalid_signature_rejected')
  })

  test('already-final intent is not mutated to a different final state', async () => {
    const result = await handleTelegramCallback(await updateFor('reject'), intentDocument('allowed'), {
      allowedUsers: allowedUser,
      callbackSigningSecret: secret,
    }, nowIso)

    expect(result.accepted).toBe(true)
    expect(result.mutated).toBe(false)
    expect(result.reason).toBe('final_state')
    expect(readIntentState(result.contents)).toBe('allowed')
  })
})
