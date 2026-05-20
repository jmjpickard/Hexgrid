import { parseAllowedTelegramUsers } from './telegram'

export type ReviewDecisionAction = 'approve' | 'reject'

export interface KanbanReviewTaskSnapshot {
  task: {
    id: string
    title: string
    status: string
    body?: string | null
  }
  comments: Array<{
    body: string
    created_at?: number | string | null
  }>
  events?: Array<{
    kind?: string
    payload?: {
      reason?: string
      [key: string]: unknown
    } | null
  }>
}

export interface KanbanReviewPacket {
  taskId: string
  title: string
  status: string
  summary: string
  changedFiles: string[]
  verification: string[]
  residualRisk: string[]
  reviewRequiredReason: string | null
}

export interface KanbanReviewBackend {
  getTask(taskId: string): Promise<KanbanReviewTaskSnapshot>
  addComment(taskId: string, body: string): Promise<void>
  unblockTask(taskId: string): Promise<void>
  blockTask(taskId: string, reason: string): Promise<void>
}

export interface TelegramApiClient {
  sendMessage(payload: Record<string, unknown>): Promise<{ ok: boolean; messageId: number }>
  answerCallbackQuery(payload: Record<string, unknown>): Promise<void>
}

export interface TelegramReviewCallbackUpdate {
  callback_query?: {
    id: string
    from: {
      id: string | number
      username?: string
    }
    data?: string
  }
}

export interface DispatchReviewToTelegramInput {
  taskId: string
  chatId: string
  callbackSigningSecret: string
  issuedAtUnix: number
  nonce?: string
  backend: KanbanReviewBackend
  telegramClient: TelegramApiClient
}

export interface DispatchReviewToTelegramResult {
  taskId: string
  messageId: number
  reviewPacket: KanbanReviewPacket
  approveCallbackData: string
  rejectCallbackData: string
}

export interface HandleKanbanReviewCallbackInput {
  update: TelegramReviewCallbackUpdate
  callbackSigningSecret: string
  allowedUsers: string | string[]
  nowIso: string
  backend: KanbanReviewBackend
  rejectReason?: string
}

export interface HandleKanbanReviewCallbackResult {
  callbackQueryId: string
  callbackPayloadHash: string
  telegramUserId: string
  taskId: string
  action: ReviewDecisionAction
  decisionId: string
  accepted: boolean
  mutated: boolean
  reason:
    | 'applied'
    | 'duplicate_decision'
    | 'already_decided'
    | 'unauthorized_user'
    | 'invalid_signature'
}

interface ParsedCallbackData {
  action: ReviewDecisionAction
  taskId: string
  issuedAtUnix: number
  nonce: string
  signature: string
  raw: string
}

const CALLBACK_VERSION = 'hgr1'
const DECISION_COMMENT_MARKER = 'telegram_review_decision_v1'

export function extractReviewPacket(snapshot: KanbanReviewTaskSnapshot): KanbanReviewPacket {
  const metadata = parseLatestReviewHandoff(snapshot.comments)
  const summaryFallback = compactLine(snapshot.task.body) ?? `${snapshot.task.title} is awaiting review.`

  const changedFiles = normaliseStringArray(metadata?.changed_files)
  const verification = normaliseStringArray(metadata?.verification)
  const residualRisk = normaliseStringArray(metadata?.residual_risk)

  const testsRun = asFiniteNumber(metadata?.tests_run)
  const testsPassed = asFiniteNumber(metadata?.tests_passed)

  if (verification.length === 0 && testsRun !== null) {
    if (testsPassed !== null) {
      verification.push(`${testsPassed}/${testsRun} tests passed`)
    } else {
      verification.push(`${testsRun} tests executed`)
    }
  }

  const diffPath = asNonEmptyString(metadata?.diff_path)
  if (diffPath && !verification.some(entry => entry.includes(diffPath))) {
    verification.push(`Diff: ${diffPath}`)
  }

  return {
    taskId: snapshot.task.id,
    title: snapshot.task.title,
    status: snapshot.task.status,
    summary: asNonEmptyString(metadata?.summary) ?? summaryFallback,
    changedFiles,
    verification,
    residualRisk,
    reviewRequiredReason: readLatestReviewRequiredReason(snapshot.events),
  }
}

export function formatReviewPacketForTelegram(packet: KanbanReviewPacket): string {
  const lines: string[] = []
  lines.push(`Task: ${packet.taskId}`)
  lines.push(`Title: ${packet.title}`)
  lines.push(`Status: ${packet.status}`)
  lines.push('')
  lines.push(`Summary: ${packet.summary}`)

  if (packet.changedFiles.length > 0) {
    lines.push('')
    lines.push('Changed files:')
    for (const file of packet.changedFiles.slice(0, 8)) {
      lines.push(`- ${file}`)
    }
    if (packet.changedFiles.length > 8) {
      lines.push(`- (+${packet.changedFiles.length - 8} more)`) 
    }
  }

  if (packet.verification.length > 0) {
    lines.push('')
    lines.push('Verification:')
    for (const check of packet.verification.slice(0, 8)) {
      lines.push(`- ${check}`)
    }
    if (packet.verification.length > 8) {
      lines.push(`- (+${packet.verification.length - 8} more)`) 
    }
  }

  if (packet.residualRisk.length > 0) {
    lines.push('')
    lines.push('Residual risk:')
    for (const risk of packet.residualRisk.slice(0, 6)) {
      lines.push(`- ${risk}`)
    }
    if (packet.residualRisk.length > 6) {
      lines.push(`- (+${packet.residualRisk.length - 6} more)`) 
    }
  }

  if (packet.reviewRequiredReason) {
    lines.push('')
    lines.push(`Gate reason: ${packet.reviewRequiredReason}`)
  }

  return lines.join('\n')
}

export async function dispatchReviewTaskToTelegram(
  input: DispatchReviewToTelegramInput,
): Promise<DispatchReviewToTelegramResult> {
  const snapshot = await input.backend.getTask(input.taskId)
  const packet = extractReviewPacket(snapshot)
  const nonce = input.nonce ?? randomNonce(6)

  const approveCallbackData = await buildKanbanReviewCallbackData({
    action: 'approve',
    taskId: packet.taskId,
    issuedAtUnix: input.issuedAtUnix,
    nonce,
    secret: input.callbackSigningSecret,
  })

  const rejectCallbackData = await buildKanbanReviewCallbackData({
    action: 'reject',
    taskId: packet.taskId,
    issuedAtUnix: input.issuedAtUnix,
    nonce,
    secret: input.callbackSigningSecret,
  })

  const payload = {
    chat_id: input.chatId,
    text: formatReviewPacketForTelegram(packet),
    reply_markup: {
      inline_keyboard: [[
        { text: 'Approve ✅', callback_data: approveCallbackData },
        { text: 'Reject ❌', callback_data: rejectCallbackData },
      ]],
    },
  }

  const sendResult = await input.telegramClient.sendMessage(payload)
  if (!sendResult.ok) {
    throw new Error('Telegram sendMessage failed')
  }

  return {
    taskId: packet.taskId,
    messageId: sendResult.messageId,
    reviewPacket: packet,
    approveCallbackData,
    rejectCallbackData,
  }
}

export async function handleKanbanReviewCallback(
  input: HandleKanbanReviewCallbackInput,
): Promise<HandleKanbanReviewCallbackResult> {
  const callback = input.update.callback_query
  if (!callback?.data) {
    throw new Error('Missing Telegram callback data')
  }

  const callbackQueryId = callback.id
  const telegramUserId = String(callback.from.id)
  const callbackPayloadHash = await sha256Hex(callback.data)
  const parsed = parseKanbanReviewCallbackData(callback.data)
  const decisionId = callbackPayloadHash.slice(0, 24)

  const allowedUsers = parseAllowedTelegramUsers(input.allowedUsers)
  if (!allowedUsers.has(telegramUserId)) {
    return {
      callbackQueryId,
      callbackPayloadHash,
      telegramUserId,
      taskId: parsed.taskId,
      action: parsed.action,
      decisionId,
      accepted: false,
      mutated: false,
      reason: 'unauthorized_user',
    }
  }

  const verified = await verifyKanbanReviewCallbackData(parsed, input.callbackSigningSecret)
  if (!verified) {
    return {
      callbackQueryId,
      callbackPayloadHash,
      telegramUserId,
      taskId: parsed.taskId,
      action: parsed.action,
      decisionId,
      accepted: false,
      mutated: false,
      reason: 'invalid_signature',
    }
  }

  const snapshot = await input.backend.getTask(parsed.taskId)
  const existing = readLatestDecisionRecord(snapshot.comments)
  if (existing?.decision_id === decisionId) {
    return {
      callbackQueryId,
      callbackPayloadHash,
      telegramUserId,
      taskId: parsed.taskId,
      action: parsed.action,
      decisionId,
      accepted: true,
      mutated: false,
      reason: 'duplicate_decision',
    }
  }

  if (existing) {
    return {
      callbackQueryId,
      callbackPayloadHash,
      telegramUserId,
      taskId: parsed.taskId,
      action: parsed.action,
      decisionId,
      accepted: true,
      mutated: false,
      reason: 'already_decided',
    }
  }

  const why = parsed.action === 'approve'
    ? 'Approved via Telegram inline control.'
    : (input.rejectReason ?? 'Rejected via Telegram inline control; follow-up changes required before re-review.')

  const decisionComment = buildDecisionComment({
    taskId: parsed.taskId,
    action: parsed.action,
    decisionId,
    callbackPayloadHash,
    callbackQueryId,
    telegramUserId,
    telegramUsername: callback.from.username,
    nowIso: input.nowIso,
    why,
    taskStatusBefore: snapshot.task.status,
  })

  await input.backend.addComment(parsed.taskId, decisionComment)

  if (parsed.action === 'approve') {
    await input.backend.unblockTask(parsed.taskId)
  } else if (snapshot.task.status !== 'blocked') {
    await input.backend.blockTask(parsed.taskId, `Rejected by CEO via Telegram: ${why}`)
  }

  return {
    callbackQueryId,
    callbackPayloadHash,
    telegramUserId,
    taskId: parsed.taskId,
    action: parsed.action,
    decisionId,
    accepted: true,
    mutated: true,
    reason: 'applied',
  }
}

export function isTelegramCallbackUpdate(update: unknown): update is TelegramReviewCallbackUpdate {
  if (!update || typeof update !== 'object') return false
  const candidate = update as TelegramReviewCallbackUpdate
  return Boolean(candidate.callback_query && typeof candidate.callback_query.id === 'string')
}

export async function buildKanbanReviewCallbackData(input: {
  action: ReviewDecisionAction
  taskId: string
  issuedAtUnix: number
  nonce: string
  secret: string
}): Promise<string> {
  const actionCode = input.action === 'approve' ? 'a' : 'r'
  const unsigned = canonicalCallbackSignatureInput(actionCode, input.taskId, input.issuedAtUnix, input.nonce)
  const signature = (await hmacSha256Hex(input.secret, unsigned)).slice(0, 16)
  return [CALLBACK_VERSION, actionCode, input.taskId, String(input.issuedAtUnix), input.nonce, signature].join(':')
}

export function parseKanbanReviewCallbackData(raw: string): ParsedCallbackData {
  const [version, actionCode, taskId, issuedAtRaw, nonce, signature] = raw.split(':')
  if (version !== CALLBACK_VERSION) throw new Error('Unsupported callback data version')
  if (actionCode !== 'a' && actionCode !== 'r') throw new Error('Unsupported callback action')
  if (!taskId || !issuedAtRaw || !nonce || !signature) throw new Error('Malformed callback data')
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(taskId)) throw new Error('Malformed callback task id')

  const issuedAtUnix = Number(issuedAtRaw)
  if (!Number.isFinite(issuedAtUnix) || issuedAtUnix <= 0) {
    throw new Error('Malformed callback timestamp')
  }

  return {
    action: actionCode === 'a' ? 'approve' : 'reject',
    taskId,
    issuedAtUnix,
    nonce,
    signature,
    raw,
  }
}

export async function verifyKanbanReviewCallbackData(
  parsed: ParsedCallbackData,
  secret: string,
): Promise<boolean> {
  const actionCode = parsed.action === 'approve' ? 'a' : 'r'
  const unsigned = canonicalCallbackSignatureInput(actionCode, parsed.taskId, parsed.issuedAtUnix, parsed.nonce)
  const expectedSignature = (await hmacSha256Hex(secret, unsigned)).slice(0, 16)
  return constantTimeEqual(parsed.signature, expectedSignature)
}

export function createTelegramApiClient(
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): TelegramApiClient {
  const baseUrl = `https://api.telegram.org/bot${botToken}`

  return {
    async sendMessage(payload: Record<string, unknown>) {
      const response = await fetchImpl(`${baseUrl}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      const json = await response.json() as {
        ok?: boolean
        description?: string
        result?: { message_id?: number }
      }

      if (!response.ok || !json.ok || !json.result?.message_id) {
        throw new Error(`Telegram sendMessage failed: ${json.description ?? response.statusText}`)
      }

      return { ok: true, messageId: json.result.message_id }
    },

    async answerCallbackQuery(payload: Record<string, unknown>) {
      const response = await fetchImpl(`${baseUrl}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        throw new Error(`Telegram answerCallbackQuery failed with ${response.status}`)
      }
    },
  }
}

export function createKanbanHttpReviewBackend(config: {
  baseUrl: string
  token?: string
  fetchImpl?: typeof fetch
}): KanbanReviewBackend {
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  const fetchImpl = config.fetchImpl ?? fetch

  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const headers = new Headers(init?.headers)
    if (!headers.has('Content-Type') && init?.body) {
      headers.set('Content-Type', 'application/json')
    }
    if (config.token) {
      headers.set('Authorization', `Bearer ${config.token}`)
    }

    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers,
    })

    if (!response.ok) {
      const bodyText = await response.text()
      throw new Error(`Kanban backend request failed (${response.status}): ${bodyText}`)
    }

    if (response.status === 204) {
      return undefined as T
    }

    return await response.json() as T
  }

  return {
    async getTask(taskId: string) {
      return await request<KanbanReviewTaskSnapshot>(`/tasks/${encodeURIComponent(taskId)}`)
    },

    async addComment(taskId: string, body: string) {
      await request<void>(`/tasks/${encodeURIComponent(taskId)}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      })
    },

    async unblockTask(taskId: string) {
      await request<void>(`/tasks/${encodeURIComponent(taskId)}/actions/unblock`, {
        method: 'POST',
      })
    },

    async blockTask(taskId: string, reason: string) {
      await request<void>(`/tasks/${encodeURIComponent(taskId)}/actions/block`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
    },
  }
}

function parseLatestReviewHandoff(comments: Array<{ body: string }>): Record<string, unknown> | null {
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const metadata = parseReviewHandoffComment(comments[index]?.body ?? '')
    if (metadata) return metadata
  }

  return null
}

function parseReviewHandoffComment(commentBody: string): Record<string, unknown> | null {
  if (!commentBody) return null

  const lower = commentBody.toLowerCase()
  const handoffMarker = 'review-required handoff:'
  const markerIndex = lower.indexOf(handoffMarker)
  const candidate = markerIndex >= 0
    ? commentBody.slice(markerIndex + handoffMarker.length).trim()
    : commentBody.trim()

  const jsonText = extractFirstJsonObject(candidate)
  if (!jsonText) return null

  try {
    const parsed = JSON.parse(jsonText)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return null
  }

  return null
}

function readLatestDecisionRecord(comments: Array<{ body: string }>): { decision_id: string } | null {
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index]?.body ?? ''
    if (!comment.includes(DECISION_COMMENT_MARKER)) continue

    const jsonText = extractFirstJsonObject(comment)
    if (!jsonText) continue

    try {
      const parsed = JSON.parse(jsonText) as { decision_id?: unknown }
      if (typeof parsed?.decision_id === 'string' && parsed.decision_id.trim().length > 0) {
        return { decision_id: parsed.decision_id }
      }
    } catch {
      // ignore malformed legacy comments
    }
  }

  return null
}

function buildDecisionComment(input: {
  taskId: string
  action: ReviewDecisionAction
  decisionId: string
  callbackPayloadHash: string
  callbackQueryId: string
  telegramUserId: string
  telegramUsername?: string
  nowIso: string
  why: string
  taskStatusBefore: string
}): string {
  return `${DECISION_COMMENT_MARKER}\n${JSON.stringify({
    decision_id: input.decisionId,
    task_id: input.taskId,
    action: input.action,
    actor: {
      telegram_user_id: input.telegramUserId,
      telegram_username: input.telegramUsername ?? null,
    },
    decided_at: input.nowIso,
    callback_query_id: input.callbackQueryId,
    callback_payload_hash: input.callbackPayloadHash,
    task_status_before: input.taskStatusBefore,
    why: input.why,
  }, null, 2)}`
}

function readLatestReviewRequiredReason(
  events: Array<{ kind?: string; payload?: { reason?: string } | null }> | undefined,
): string | null {
  if (!events || events.length === 0) return null
  for (const event of events) {
    if (event.kind !== 'blocked') continue
    const reason = asNonEmptyString(event.payload?.reason)
    if (reason && reason.toLowerCase().includes('review-required')) {
      return reason
    }
  }
  return null
}

function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  return text.slice(start, end + 1)
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normaliseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const list = value
    .map(entry => {
      if (typeof entry === 'string') return entry.trim()
      if (entry === null || entry === undefined) return ''
      return String(entry).trim()
    })
    .filter(Boolean)

  return Array.from(new Set(list))
}

function compactLine(value: string | null | undefined): string | null {
  if (!value) return null
  const singleLine = value.replace(/\s+/g, ' ').trim()
  return singleLine.length > 0 ? singleLine : null
}

function canonicalCallbackSignatureInput(
  actionCode: string,
  taskId: string,
  issuedAtUnix: number,
  nonce: string,
): string {
  return JSON.stringify({
    version: CALLBACK_VERSION,
    action: actionCode,
    task_id: taskId,
    issued_at_unix: issuedAtUnix,
    nonce,
  })
}

function randomNonce(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(bytes).map(byte => (byte % 36).toString(36)).join('')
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
  return bytesToHex(new Uint8Array(digest))
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return bytesToHex(new Uint8Array(digest))
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(a: string, b: string): boolean {
  const maxLength = Math.max(a.length, b.length)
  let diff = a.length ^ b.length

  for (let index = 0; index < maxLength; index += 1) {
    diff |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0)
  }

  return diff === 0
}
