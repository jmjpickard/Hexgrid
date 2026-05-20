import {
  recordSecurityWarning,
  readIntentScalar,
  transitionIntentState,
  type IntentAuditEvent,
  type IntentMutationResult,
} from './intent-state'

export type TelegramDecisionAction = 'approve' | 'reject'

export interface TelegramConfig {
  allowedUsers: string | string[]
  callbackSigningSecret: string
}

export interface TelegramApprovalMessageInput {
  chatId: string
  intentId: string
  title: string
  summary: string
  callbackSigningSecret: string
  issuedAtUnix: number
  nonce: string
}

export interface TelegramCallbackQueryUpdate {
  callback_query?: {
    id: string
    from: {
      id: number | string
      username?: string
    }
    data?: string
  }
}

export interface TelegramCallbackResult extends IntentMutationResult {
  callbackQueryId: string
  telegramUserId: string
  callbackPayloadHash: string
  accepted: boolean
}

interface ParsedCallbackData {
  action: TelegramDecisionAction
  intentRef: string
  issuedAtUnix: number
  signature: string
  raw: string
}

const CALLBACK_VERSION = 'hg1'

export async function buildTelegramApprovalMessage(input: TelegramApprovalMessageInput): Promise<Record<string, unknown>> {
  const approve = await buildCallbackData({
    action: 'approve',
    intentId: input.intentId,
    issuedAtUnix: input.issuedAtUnix,
    nonce: input.nonce,
    secret: input.callbackSigningSecret,
  })
  const reject = await buildCallbackData({
    action: 'reject',
    intentId: input.intentId,
    issuedAtUnix: input.issuedAtUnix,
    nonce: input.nonce,
    secret: input.callbackSigningSecret,
  })

  return {
    chat_id: input.chatId,
    text: `${input.title}\n\n${input.summary}`,
    reply_markup: {
      inline_keyboard: [[
        { text: 'Approve ✅', callback_data: approve },
        { text: 'Reject ❌', callback_data: reject },
      ]],
    },
  }
}

export function parseAllowedTelegramUsers(raw: string | string[]): Set<string> {
  const values = Array.isArray(raw) ? raw : raw.split(/[,\s]+/)
  return new Set(values.map(value => value.trim()).filter(Boolean))
}

export function validateTelegramWebhookSecret(headers: Headers, expectedSecret: string): boolean {
  const actual = headers.get('X-Telegram-Bot-Api-Secret-Token')
  return Boolean(actual) && constantTimeEqual(actual ?? '', expectedSecret)
}

export async function handleTelegramCallback(
  update: TelegramCallbackQueryUpdate,
  intentDocumentContents: string,
  config: TelegramConfig,
  nowIso: string,
): Promise<TelegramCallbackResult> {
  const callback = update.callback_query
  if (!callback?.data) {
    throw new Error('Missing Telegram callback data')
  }

  const telegramUserId = String(callback.from.id)
  const callbackPayloadHash = await sha256Hex(callback.data)
  const allowedUsers = parseAllowedTelegramUsers(config.allowedUsers)
  const parsed = parseCallbackData(callback.data)

  if (!allowedUsers.has(telegramUserId)) {
    const result = recordSecurityWarning(intentDocumentContents, buildAuditPatch({
      event: 'unauthorized_callback_dropped',
      telegramUserId,
      nowIso,
      callbackPayloadHash,
      note: `Dropped unauthorized Telegram callback from user ${telegramUserId}`,
    }))
    return { ...result, callbackQueryId: callback.id, telegramUserId, callbackPayloadHash, accepted: false }
  }

  const intentId = readIntentScalar(intentDocumentContents, 'intent_id')
  if (!intentId) throw new Error('Intent document is missing intent_id')

  const verified = await verifyCallbackData(parsed, intentId, config.callbackSigningSecret)
  if (!verified) {
    const result = recordSecurityWarning(intentDocumentContents, buildAuditPatch({
      event: 'invalid_signature_rejected',
      telegramUserId,
      nowIso,
      callbackPayloadHash,
      note: `Rejected invalid Telegram callback signature from user ${telegramUserId}`,
    }))
    return { ...result, callbackQueryId: callback.id, telegramUserId, callbackPayloadHash, accepted: false }
  }

  const result = transitionIntentState(intentDocumentContents, parsed.action, buildAuditPatch({
    event: parsed.action === 'approve' ? 'callback_allowed' : 'callback_rejected',
    telegramUserId,
    nowIso,
    callbackPayloadHash,
    note: `Accepted ${parsed.action} callback from Telegram user ${telegramUserId}`,
  }))

  return { ...result, callbackQueryId: callback.id, telegramUserId, callbackPayloadHash, accepted: true }
}

export async function buildCallbackData(input: {
  action: TelegramDecisionAction
  intentId: string
  issuedAtUnix: number
  nonce: string
  secret: string
}): Promise<string> {
  const intentRef = await buildIntentRef(input.intentId)
  const actionCode = input.action === 'approve' ? 'a' : 'r'
  const unsigned = canonicalCallbackSignatureInput(actionCode, intentRef, input.issuedAtUnix, input.nonce)
  const signature = (await hmacSha256Hex(input.secret, unsigned)).slice(0, 20)
  return [CALLBACK_VERSION, actionCode, intentRef, String(input.issuedAtUnix), input.nonce, signature].join(':')
}

export function parseCallbackData(raw: string): ParsedCallbackData {
  const [version, actionCode, intentRef, issuedAt, nonce, signature] = raw.split(':')
  if (version !== CALLBACK_VERSION) throw new Error('Unsupported callback data version')
  if (actionCode !== 'a' && actionCode !== 'r') throw new Error('Unsupported callback action')
  if (!intentRef || !issuedAt || !nonce || !signature) throw new Error('Malformed callback data')

  return {
    action: actionCode === 'a' ? 'approve' : 'reject',
    intentRef,
    issuedAtUnix: Number(issuedAt),
    signature,
    raw,
  }
}

async function verifyCallbackData(
  parsed: ParsedCallbackData,
  intentId: string,
  secret: string,
): Promise<boolean> {
  const expectedIntentRef = await buildIntentRef(intentId)
  if (!constantTimeEqual(parsed.intentRef, expectedIntentRef)) return false

  const actionCode = parsed.action === 'approve' ? 'a' : 'r'
  const unsigned = canonicalCallbackSignatureInput(actionCode, parsed.intentRef, parsed.issuedAtUnix, parsed.raw.split(':')[4])
  const expectedSignature = (await hmacSha256Hex(secret, unsigned)).slice(0, 20)
  return constantTimeEqual(parsed.signature, expectedSignature)
}

async function buildIntentRef(intentId: string): Promise<string> {
  return (await sha256Hex(intentId)).slice(0, 16)
}

function canonicalCallbackSignatureInput(
  actionCode: string,
  intentRef: string,
  issuedAtUnix: number,
  nonce: string,
): string {
  return JSON.stringify({
    action: actionCode,
    intent_ref: intentRef,
    issued_at_unix: issuedAtUnix,
    nonce,
    version: CALLBACK_VERSION,
  })
}

function buildAuditPatch(input: {
  event: IntentAuditEvent
  telegramUserId: string
  nowIso: string
  callbackPayloadHash: string
  note: string
}) {
  return {
    ceoTelegramId: input.telegramUserId,
    interactionTimestamp: input.nowIso,
    callbackPayloadHash: input.callbackPayloadHash,
    securityWarningFlag: input.event === 'unauthorized_callback_dropped' || input.event === 'invalid_signature_rejected',
    event: input.event,
    actor: 'telegram-webhook' as const,
    note: input.note,
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return toHex(new Uint8Array(digest))
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return toHex(new Uint8Array(digest))
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(a: string, b: string): boolean {
  const maxLength = Math.max(a.length, b.length)
  let diff = a.length ^ b.length

  for (let i = 0; i < maxLength; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }

  return diff === 0
}
