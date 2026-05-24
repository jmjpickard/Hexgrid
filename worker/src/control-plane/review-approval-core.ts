import type { ApprovalDecisionAuditRow, ApprovalDecisionStateRow } from '../lib/types'
import type {
  ReviewDecisionAction,
  ReviewDecisionInput,
  ReviewDecisionResponse,
  ReviewTaskComment,
  ReviewTaskDetail,
} from './approval-backend'

export type CanonicalReviewDecisionAction = ReviewDecisionAction | 'change-request'
export type ReviewDecisionSource = 'dashboard' | 'telegram'

export interface ReviewPacket {
  task_id: string
  title: string
  status: string
  summary: string
  comments: ReviewTaskComment[]
  changed_files: string[]
  verification: string[]
  residual_risks: string[]
  metadata: Record<string, unknown> | null
  needs_ceo_input?: boolean
}

export interface ReviewApprovalBackendClient {
  decideTask(taskId: string, input: ReviewDecisionInput): Promise<ReviewDecisionResponse>
}

export interface ReviewDecisionAuditStore {
  getByTaskAndIdempotency(taskId: string, idempotencyKey: string): Promise<ApprovalDecisionAuditRow | null>
  getStateByTask?(taskId: string): Promise<ApprovalDecisionStateRow | null>
  insert(row: ApprovalDecisionAuditRow): Promise<void>
  recordState?(row: ApprovalDecisionStateRow): Promise<void>
}

export interface ApplyReviewDecisionInput {
  task_id: string
  action: CanonicalReviewDecisionAction
  reason?: string | null
  actor_user_id: string
  actor_email: string
  source: ReviewDecisionSource
  idempotency_key: string
  audit_context?: Record<string, unknown>
}

export type ReviewDecisionKanbanAction = 'unblock' | 'block'

export interface ReviewDecisionKanbanSemanticsInput {
  task_id: string
  action: CanonicalReviewDecisionAction
  reason?: string | null
  actor_user_id: string
  actor_email: string
  source: ReviewDecisionSource
  decision_id: string
  decided_at_iso: string
}

export interface ReviewDecisionKanbanSemantics {
  task_id: string
  decision_id: string
  action: CanonicalReviewDecisionAction
  upstream_action: ReviewDecisionAction
  kanban_action: ReviewDecisionKanbanAction
  block_reason: string | null
  comment_body: string
}

export interface ReviewDecisionKanbanBackend {
  addComment(taskId: string, body: string): Promise<void>
  unblockTask(taskId: string): Promise<void>
  blockTask(taskId: string, reason: string): Promise<void>
}

export interface ApplyReviewDecisionResult {
  ok: true
  task_id: string
  state: ApprovalDecisionStateRow['state']
  action: CanonicalReviewDecisionAction
  upstream_action: ReviewDecisionAction
  decision_id: string
  decision_source: ReviewDecisionSource
  decision_reason: string | null
  idempotency_key: string
  idempotent_replay: boolean
  created_at: number
  upstream_result: unknown
  kanban_semantics?: ReviewDecisionKanbanSemantics
}

export class ReviewDecisionError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status = 400, code = 'invalid_review_decision') {
    super(message)
    this.status = status
    this.code = code
  }
}

export function buildReviewPacket(detail: ReviewTaskDetail): ReviewPacket {
  const changedFiles = toCompactStringList(detail.changed_files)
  const verification = toCompactStringList(detail.verification, 'verification')
  const residualRisks = toCompactStringList(detail.residual_risks)

  return {
    task_id: detail.task_id,
    title: (detail.title ?? 'Untitled task').trim() || 'Untitled task',
    status: (detail.status ?? 'unknown').trim() || 'unknown',
    summary: (detail.summary ?? 'No summary provided.').trim() || 'No summary provided.',
    comments: Array.isArray(detail.comments) ? detail.comments : [],
    changed_files: changedFiles,
    verification,
    residual_risks: residualRisks,
    metadata: detail.metadata ?? null,
    needs_ceo_input: detail.needs_ceo_input ?? false,
  }
}

export function formatReviewPacket(packet: ReviewPacket): string {
  const lines: string[] = []
  lines.push(`Task: ${packet.task_id}`)
  lines.push(`Title: ${packet.title}`)
  lines.push(`Status: ${packet.status}`)
  lines.push('')
  lines.push(`Summary: ${packet.summary}`)

  if (packet.changed_files.length > 0) {
    lines.push('')
    lines.push('Changed files:')
    for (const file of packet.changed_files.slice(0, 8)) {
      lines.push(`- ${file}`)
    }
    if (packet.changed_files.length > 8) {
      lines.push(`- (+${packet.changed_files.length - 8} more)`)
    }
  }

  if (packet.verification.length > 0) {
    lines.push('')
    lines.push('Verification:')
    for (const item of packet.verification.slice(0, 8)) {
      lines.push(`- ${item}`)
    }
    if (packet.verification.length > 8) {
      lines.push(`- (+${packet.verification.length - 8} more)`)
    }
  }

  if (packet.residual_risks.length > 0) {
    lines.push('')
    lines.push('Residual risk:')
    for (const item of packet.residual_risks.slice(0, 8)) {
      lines.push(`- ${item}`)
    }
    if (packet.residual_risks.length > 8) {
      lines.push(`- (+${packet.residual_risks.length - 8} more)`)
    }
  }

  // CEO action items — surfaced prominently per AC #1
  if (packet.needs_ceo_input === true) {
    lines.push('')
    lines.push('⚠️ CEO ACTION REQUIRED — awaiting your input before this can proceed.')
  }

  return lines.join('\n')
}

export function mapReviewDecisionToKanbanSemantics(
  input: ReviewDecisionKanbanSemanticsInput,
): ReviewDecisionKanbanSemantics {
  const normalizedReason = normalizeDecisionReason(input.action, input.reason)
  const upstreamAction = mapToUpstreamAction(input.action)
  const kanbanAction: ReviewDecisionKanbanAction = input.action === 'approve' ? 'unblock' : 'block'
  const displayReason = displayReasonForKanban(input.action, normalizedReason)
  const blockReason = kanbanAction === 'block'
    ? input.action === 'change-request'
      ? `Change requested by ${input.source} ${input.actor_email}: ${displayReason}`
      : `Rejected by ${input.source} ${input.actor_email}: ${displayReason}`
    : null

  const commentPayload = {
    decision_id: input.decision_id,
    task_id: input.task_id,
    action: input.action,
    upstream_action: upstreamAction,
    kanban_action: kanbanAction,
    block_reason: blockReason,
    actor_user_id: input.actor_user_id,
    actor_email: input.actor_email,
    source: input.source,
    reason: normalizedReason,
    decided_at: input.decided_at_iso,
  }

  return {
    task_id: input.task_id,
    decision_id: input.decision_id,
    action: input.action,
    upstream_action: upstreamAction,
    kanban_action: kanbanAction,
    block_reason: blockReason,
    comment_body: `approval_decision_v1\n${JSON.stringify(commentPayload, null, 2)}`,
  }
}

export async function applyReviewDecisionKanbanSemantics(
  backend: ReviewDecisionKanbanBackend,
  input: ReviewDecisionKanbanSemanticsInput,
): Promise<ReviewDecisionKanbanSemantics> {
  const semantics = mapReviewDecisionToKanbanSemantics(input)
  await backend.addComment(input.task_id, semantics.comment_body)

  if (semantics.kanban_action === 'unblock') {
    await backend.unblockTask(input.task_id)
  } else if (semantics.block_reason) {
    await backend.blockTask(input.task_id, semantics.block_reason)
  }

  return semantics
}

export async function applyReviewDecision(
  backend: ReviewApprovalBackendClient,
  auditStore: ReviewDecisionAuditStore,
  input: ApplyReviewDecisionInput,
  options?: {
    nowUnix?: () => number
    createDecisionId?: () => string
  },
): Promise<ApplyReviewDecisionResult> {
  const idempotencyKey = input.idempotency_key.trim()
  if (!idempotencyKey) {
    throw new ReviewDecisionError('Decision idempotency key is required', 400, 'missing_idempotency_key')
  }

  const prior = await auditStore.getByTaskAndIdempotency(input.task_id, idempotencyKey)
  if (prior) {
    return resultFromAuditRow(prior)
  }

  const existingState = await auditStore.getStateByTask?.(input.task_id)
  if (existingState && existingState.state !== 'pending') {
    return resultFromStateRow(existingState)
  }

  const normalizedReason = normalizeDecisionReason(input.action, input.reason)
  const upstreamAction = mapToUpstreamAction(input.action)
  const upstreamDecision = await backend.decideTask(input.task_id, {
    action: upstreamAction,
    reason: normalizedReason ?? undefined,
    actor_user_id: input.actor_user_id,
    actor_email: input.actor_email,
    source: input.source,
    idempotency_key: idempotencyKey,
  })

  const now = (options?.nowUnix ?? nowUnix)()
  const decisionId =
    typeof upstreamDecision.decision_id === 'string' && upstreamDecision.decision_id.trim().length > 0
      ? upstreamDecision.decision_id
      : (options?.createDecisionId ?? crypto.randomUUID)()
  const state = stateFromCanonicalAction(input.action)
  const kanbanSemantics = mapReviewDecisionToKanbanSemantics({
    task_id: input.task_id,
    action: input.action,
    reason: normalizedReason,
    actor_user_id: input.actor_user_id,
    actor_email: input.actor_email,
    source: input.source,
    decision_id: decisionId,
    decided_at_iso: new Date(now * 1000).toISOString(),
  })

  const auditPayload = {
    state,
    canonical_action: input.action,
    upstream_action: upstreamAction,
    reason: normalizedReason,
    source: input.source,
    actor: {
      user_id: input.actor_user_id,
      email: input.actor_email,
    },
    decided_at_unix: now,
    upstream: upstreamDecision,
    kanban_semantics: kanbanSemantics,
    audit_context: input.audit_context ?? null,
  }

  await auditStore.insert({
    decision_id: decisionId,
    task_id: input.task_id,
    action: upstreamAction,
    actor_user_id: input.actor_user_id,
    actor_email: input.actor_email,
    decision_reason: normalizedReason,
    decision_source: input.source,
    idempotency_key: idempotencyKey,
    upstream_result_json: JSON.stringify(auditPayload),
    created_at: now,
  })

  await auditStore.recordState?.({
    task_id: input.task_id,
    state,
    canonical_action: input.action,
    upstream_action: upstreamAction,
    decision_id: decisionId,
    actor_user_id: input.actor_user_id,
    actor_email: input.actor_email,
    decision_reason: normalizedReason,
    decision_source: input.source,
    idempotency_key: idempotencyKey,
    created_at: existingState?.created_at ?? now,
    updated_at: now,
    decided_at: now,
  })

  return {
    ok: true,
    task_id: input.task_id,
    state,
    action: input.action,
    upstream_action: upstreamAction,
    decision_id: decisionId,
    decision_source: input.source,
    decision_reason: normalizedReason,
    idempotency_key: idempotencyKey,
    idempotent_replay: false,
    created_at: now,
    upstream_result: auditPayload,
    kanban_semantics: kanbanSemantics,
  }
}

function resultFromAuditRow(prior: ApprovalDecisionAuditRow): ApplyReviewDecisionResult {
  const priorPayload = safeJsonParse(prior.upstream_result_json)
  const canonicalAction = readCanonicalAction(prior.action, priorPayload)
  const priorReason = typeof prior.decision_reason === 'string' ? prior.decision_reason : null
  const decisionSource = readDecisionSource(prior.decision_source)
  const kanbanSemantics = readKanbanSemantics(priorPayload) ?? buildReplayKanbanSemantics({
    task_id: prior.task_id,
    action: canonicalAction,
    reason: priorReason,
    actor_user_id: prior.actor_user_id,
    actor_email: prior.actor_email,
    source: decisionSource,
    decision_id: prior.decision_id,
    decided_at_unix: prior.created_at,
  })

  return {
    ok: true,
    task_id: prior.task_id,
    state: stateFromCanonicalAction(canonicalAction),
    action: canonicalAction,
    upstream_action: prior.action,
    decision_id: prior.decision_id,
    decision_source: decisionSource,
    decision_reason: priorReason,
    idempotency_key: prior.idempotency_key,
    idempotent_replay: true,
    created_at: prior.created_at,
    upstream_result: priorPayload,
    kanban_semantics: kanbanSemantics,
  }
}

function resultFromStateRow(stateRow: ApprovalDecisionStateRow): ApplyReviewDecisionResult {
  const canonicalAction = readStateCanonicalAction(stateRow)
  const upstreamAction = stateRow.upstream_action ?? mapToUpstreamAction(canonicalAction)
  const decisionSource = readDecisionSource(stateRow.decision_source)
  const decisionId = stateRow.decision_id ?? `${stateRow.task_id}:${stateRow.state}`
  const createdAt = stateRow.decided_at ?? stateRow.updated_at
  const kanbanSemantics = buildReplayKanbanSemantics({
    task_id: stateRow.task_id,
    action: canonicalAction,
    reason: stateRow.decision_reason,
    actor_user_id: stateRow.actor_user_id ?? 'unknown',
    actor_email: stateRow.actor_email ?? 'unknown',
    source: decisionSource,
    decision_id: decisionId,
    decided_at_unix: createdAt,
  })

  return {
    ok: true,
    task_id: stateRow.task_id,
    state: stateRow.state,
    action: canonicalAction,
    upstream_action: upstreamAction,
    decision_id: decisionId,
    decision_source: decisionSource,
    decision_reason: stateRow.decision_reason,
    idempotency_key: stateRow.idempotency_key ?? '',
    idempotent_replay: true,
    created_at: createdAt,
    upstream_result: {
      replayed_from_state: true,
      state: stateRow.state,
      canonical_action: canonicalAction,
      upstream_action: upstreamAction,
      decision_id: stateRow.decision_id,
      source: stateRow.decision_source,
      kanban_semantics: kanbanSemantics,
    },
    kanban_semantics: kanbanSemantics,
  }
}

function buildReplayKanbanSemantics(input: Omit<ReviewDecisionKanbanSemanticsInput, 'decided_at_iso'> & {
  decided_at_unix: number
}): ReviewDecisionKanbanSemantics | undefined {
  try {
    return mapReviewDecisionToKanbanSemantics({
      task_id: input.task_id,
      action: input.action,
      reason: input.reason,
      actor_user_id: input.actor_user_id,
      actor_email: input.actor_email,
      source: input.source,
      decision_id: input.decision_id,
      decided_at_iso: new Date(input.decided_at_unix * 1000).toISOString(),
    })
  } catch {
    return undefined
  }
}

function readKanbanSemantics(payload: unknown): ReviewDecisionKanbanSemantics | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined

  const candidate = (payload as { kanban_semantics?: unknown }).kanban_semantics
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined

  const semantics = candidate as Partial<ReviewDecisionKanbanSemantics>
  if (
    typeof semantics.task_id !== 'string'
    || typeof semantics.decision_id !== 'string'
    || !isCanonicalAction(semantics.action)
    || !isUpstreamAction(semantics.upstream_action)
    || (semantics.kanban_action !== 'unblock' && semantics.kanban_action !== 'block')
    || (typeof semantics.block_reason !== 'string' && semantics.block_reason !== null)
    || typeof semantics.comment_body !== 'string'
  ) {
    return undefined
  }

  return semantics as ReviewDecisionKanbanSemantics
}

export function mapToUpstreamAction(action: CanonicalReviewDecisionAction): ReviewDecisionAction {
  return action === 'approve' ? 'approve' : 'reject'
}

function stateFromCanonicalAction(action: CanonicalReviewDecisionAction): ApprovalDecisionStateRow['state'] {
  return action === 'approve' ? 'allowed' : 'rejected'
}

function isCanonicalAction(value: unknown): value is CanonicalReviewDecisionAction {
  return value === 'approve' || value === 'reject' || value === 'change-request'
}

function isUpstreamAction(value: unknown): value is ReviewDecisionAction {
  return value === 'approve' || value === 'reject'
}

function readStateCanonicalAction(stateRow: ApprovalDecisionStateRow): CanonicalReviewDecisionAction {
  if (isCanonicalAction(stateRow.canonical_action)) {
    return stateRow.canonical_action
  }

  return stateRow.state === 'allowed' ? 'approve' : 'reject'
}

function readDecisionSource(source: string | null): ReviewDecisionSource {
  return source === 'telegram' ? 'telegram' : 'dashboard'
}

function normalizeDecisionReason(
  action: CanonicalReviewDecisionAction,
  reason: string | null | undefined,
): string | null {
  const trimmed = typeof reason === 'string' ? reason.trim() : ''

  if (action === 'approve') {
    return trimmed || null
  }

  if (!trimmed) {
    throw new ReviewDecisionError(
      action === 'change-request'
        ? 'Change-request decisions require a reason'
        : 'Reject decisions require a reason',
      400,
      'missing_decision_reason',
    )
  }

  if (action === 'change-request') {
    return trimmed.toLowerCase().startsWith('change request:')
      ? trimmed
      : `Change request: ${trimmed}`
  }

  return trimmed
}

function displayReasonForKanban(
  action: CanonicalReviewDecisionAction,
  normalizedReason: string | null,
): string {
  if (action === 'approve') return normalizedReason ?? 'Approved.'
  const reason = normalizedReason ?? ''
  if (action === 'change-request' && reason.toLowerCase().startsWith('change request:')) {
    return reason.slice('change request:'.length).trim()
  }
  return reason
}

function readCanonicalAction(
  action: ReviewDecisionAction,
  payload: unknown,
): CanonicalReviewDecisionAction {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const candidate = (payload as { canonical_action?: unknown }).canonical_action
    if (candidate === 'approve' || candidate === 'reject' || candidate === 'change-request') {
      return candidate
    }
  }

  return action
}

function toCompactStringList(value: unknown, fallbackLabel?: string): string[] {
  if (Array.isArray(value)) {
    return value
      .map(entry => {
        if (typeof entry === 'string') return entry.trim()
        if (entry === null || entry === undefined) return ''
        return String(entry).trim()
      })
      .filter(Boolean)
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }

  if (value && typeof value === 'object') {
    const serialized = JSON.stringify(value)
    return serialized ? [`${fallbackLabel ?? 'details'}: ${serialized}`] : []
  }

  return []
}

function safeJsonParse(text: string): unknown {
  if (!text || !text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

function nowUnix(): number {
  return Math.floor(Date.now() / 1000)
}
