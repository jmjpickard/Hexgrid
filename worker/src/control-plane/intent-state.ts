export type IntentState = 'pending' | 'allowed' | 'rejected'

export type IntentAuditEvent =
  | 'callback_allowed'
  | 'callback_rejected'
  | 'unauthorized_callback_dropped'
  | 'invalid_signature_rejected'

export interface IntentAuditPatch {
  ceoTelegramId?: string
  interactionTimestamp: string
  callbackPayloadHash: string
  securityWarningFlag: boolean
  event: IntentAuditEvent
  actor: 'telegram-webhook'
  note: string
}

export interface IntentMutationResult {
  contents: string
  previousState: IntentState
  nextState: IntentState
  mutated: boolean
  reason: 'transitioned' | 'final_state'
}

export function readIntentScalar(contents: string, key: string): string | null {
  const frontmatter = getFrontmatter(contents)
  if (!frontmatter) return null

  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = frontmatter.match(new RegExp(`^${escaped}:\\s*(.+?)\\s*$`, 'm'))
  if (!match) return null

  const raw = match[1].trim()
  if (raw === 'null') return null
  return raw.replace(/^["']|["']$/g, '')
}

export function readIntentState(contents: string): IntentState {
  const state = readIntentScalar(contents, 'state')
  if (state === 'pending' || state === 'allowed' || state === 'rejected') return state
  throw new Error(`Invalid intent state: ${state ?? 'missing'}`)
}

export function transitionIntentState(
  contents: string,
  action: 'approve' | 'reject',
  audit: IntentAuditPatch,
): IntentMutationResult {
  const previousState = readIntentState(contents)
  const nextState: IntentState = action === 'approve' ? 'allowed' : 'rejected'

  if (previousState !== 'pending') {
    return {
      contents: appendAuditEvent(contents, audit),
      previousState,
      nextState: previousState,
      mutated: false,
      reason: 'final_state',
    }
  }

  let updated = replaceFrontmatterScalar(contents, 'state', nextState)
  updated = replaceFrontmatterScalar(updated, 'status', nextState)
  updated = replaceFrontmatterScalar(updated, 'review_state', nextState)
  updated = applyAuditPatch(updated, audit)

  return {
    contents: updated,
    previousState,
    nextState,
    mutated: true,
    reason: 'transitioned',
  }
}

export function recordSecurityWarning(contents: string, audit: IntentAuditPatch): IntentMutationResult {
  const previousState = readIntentState(contents)
  const updated = applyAuditPatch(contents, { ...audit, securityWarningFlag: true })

  return {
    contents: updated,
    previousState,
    nextState: previousState,
    mutated: true,
    reason: previousState === 'pending' ? 'transitioned' : 'final_state',
  }
}

function applyAuditPatch(contents: string, audit: IntentAuditPatch): string {
  let updated = contents
  if (audit.ceoTelegramId) {
    updated = replaceNestedAuditScalar(updated, 'ceo_telegram_id', audit.ceoTelegramId)
  }
  updated = replaceNestedAuditScalar(updated, 'interaction_timestamp', audit.interactionTimestamp)
  updated = replaceNestedAuditScalar(updated, 'callback_payload_hash', audit.callbackPayloadHash)
  updated = replaceNestedAuditScalar(updated, 'security_warning_flag', String(audit.securityWarningFlag))
  return appendAuditEvent(updated, audit)
}

function appendAuditEvent(contents: string, audit: IntentAuditPatch): string {
  const marker = '  events:\n'
  const idx = contents.indexOf(marker)
  if (idx < 0) return contents

  const event = [
    `    - timestamp: ${audit.interactionTimestamp}`,
    `      event: ${audit.event}`,
    `      actor: ${audit.actor}`,
    `      note: ${yamlInline(audit.note)}`,
  ].join('\n')

  const insertAt = idx + marker.length
  return `${contents.slice(0, insertAt)}${event}\n${contents.slice(insertAt)}`
}

function replaceFrontmatterScalar(contents: string, key: string, value: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return contents.replace(new RegExp(`^${escaped}:\\s*.*$`, 'm'), `${key}: ${value}`)
}

function replaceNestedAuditScalar(contents: string, key: string, value: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return contents.replace(new RegExp(`^  ${escaped}:\\s*.*$`, 'm'), `  ${key}: ${yamlInline(value)}`)
}

function getFrontmatter(contents: string): string | null {
  if (!contents.startsWith('---\n')) return null
  const end = contents.indexOf('\n---', 4)
  if (end < 0) return null
  return contents.slice(4, end)
}

function yamlInline(value: string): string {
  if (value === 'true' || value === 'false') return value
  if (/^[A-Za-z0-9._:/@-]+$/.test(value)) return value
  return JSON.stringify(value)
}
