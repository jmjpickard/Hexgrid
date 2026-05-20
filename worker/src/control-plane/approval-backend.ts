import type { Env } from '../lib/types'

export type ReviewQueueStatus = 'running' | 'blocked' | 'review-required'
export type ReviewTaskWorkspace = 'hexgrid-factory' | 'jmjpickard' | 'other'
export type ReviewDecisionAction = 'approve' | 'reject'

export interface ReviewQueueItem {
  task_id: string
  title: string
  assignee: string | null
  status: ReviewQueueStatus | string
  blocked_reason?: string | null
  review_required?: boolean
  needs_ceo_input?: boolean
  workspace?: ReviewTaskWorkspace
  updated_at?: number | null
}

export interface ReviewTaskComment {
  author?: string | null
  body: string
  created_at?: number | string | null
}

export interface ReviewTaskDecision {
  decision_id?: string
  action: ReviewDecisionAction | string
  actor?: string | null
  actor_email?: string | null
  reason?: string | null
  source?: string | null
  created_at?: number | string | null
}

export interface ReviewTaskEvent {
  kind?: string | null
  payload?: {
    reason?: string
    [key: string]: unknown
  } | null
  created_at?: number | string | null
}

export interface ReviewTaskDetail {
  task_id: string
  title?: string
  body?: string | null
  assignee?: string | null
  status?: string
  blocked_reason?: string | null
  summary?: string | null
  comments?: ReviewTaskComment[]
  events?: ReviewTaskEvent[]
  parents?: string[]
  children?: string[]
  changed_files?: string[]
  verification?: unknown
  residual_risks?: string[]
  metadata?: Record<string, unknown> | null
  decisions?: ReviewTaskDecision[]
  review_required?: boolean
  needs_ceo_input?: boolean
  workspace?: ReviewTaskWorkspace
  created_at?: number | null
  updated_at?: number | null
  last_updated?: number | null
}

export interface ReviewQueueResponse {
  queues: Record<ReviewQueueStatus, ReviewQueueItem[]>
  generated_at?: string | number
}

export interface ReviewTaskClassificationInput {
  workspace?: ReviewTaskWorkspace | string | null
  workspace_path?: string | null
  body?: string | null
  title?: string | null
}

export interface ReviewTaskCeoInput {
  status?: string | null
  blocked_reason?: string | null
  reason?: string | null
  review_required?: boolean | null
  needs_ceo_input?: boolean | null
  events?: ReviewTaskEvent[] | null
}

type RawReviewQueueItem = ReviewTaskClassificationInput & ReviewTaskCeoInput & {
  task_id: string
  title?: string | null
  assignee?: string | null
  updated_at?: number | null
}

interface RawReviewQueueResponse {
  queues?: Partial<Record<ReviewQueueStatus, RawReviewQueueItem[]>>
  generated_at?: string | number
}

type RawReviewTaskDetail = Omit<ReviewTaskDetail, 'workspace' | 'review_required' | 'needs_ceo_input'>
  & ReviewTaskClassificationInput
  & ReviewTaskCeoInput

export interface ReviewDecisionInput {
  action: ReviewDecisionAction
  reason?: string
  actor_user_id: string
  actor_email: string
  source: 'dashboard' | 'telegram'
  idempotency_key: string
}

export interface ReviewDecisionResponse {
  ok: boolean
  task_id: string
  action: ReviewDecisionAction
  decision_id?: string
  state?: string
  idempotent_replay?: boolean
  [key: string]: unknown
}

interface ApprovalBackendErrorBody {
  error?: string
  code?: string
}

export class ApprovalBackendError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status: number, code = 'approval_backend_error') {
    super(message)
    this.status = status
    this.code = code
  }
}

export function parseAllowedApproverEmails(raw?: string): Set<string> {
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[\n,\s]+/)
      .map(value => value.trim().toLowerCase())
      .filter(Boolean),
  )
}

export class HttpApprovalBackend {
  private readonly baseUrl: string
  private readonly token: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(options: { baseUrl: string; token?: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async listQueue(statuses: ReviewQueueStatus[]): Promise<ReviewQueueResponse> {
    const params = new URLSearchParams()
    if (statuses.length > 0) params.set('statuses', statuses.join(','))
    const suffix = params.toString() ? `?${params.toString()}` : ''
    const raw = await this.requestJson<RawReviewQueueResponse>(`/v1/review/queue${suffix}`, { method: 'GET' })
    return normalizeReviewQueueResponse(raw)
  }

  async getTask(taskId: string): Promise<ReviewTaskDetail> {
    const raw = await this.requestJson<RawReviewTaskDetail>(`/v1/review/tasks/${encodeURIComponent(taskId)}`, { method: 'GET' })
    return normalizeReviewTaskDetail(raw)
  }

  async decideTask(taskId: string, input: ReviewDecisionInput): Promise<ReviewDecisionResponse> {
    return this.requestJson<ReviewDecisionResponse>(`/v1/review/tasks/${encodeURIComponent(taskId)}/decision`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }

  private async requestJson<T>(path: string, init: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...headers,
        ...(init.headers ?? {}),
      },
    })

    const text = await response.text()
    const payload = safeJsonParse(text)

    if (!response.ok) {
      const body = (payload && typeof payload === 'object' ? payload : null) as ApprovalBackendErrorBody | null
      const code = body?.code ?? `approval_backend_http_${response.status}`
      const message = body?.error ?? `Approval backend HTTP ${response.status}`
      throw new ApprovalBackendError(message, response.status, code)
    }

    return payload as T
  }
}

export function createApprovalBackend(env: Pick<Env, 'APPROVAL_BACKEND_BASE_URL' | 'APPROVAL_BACKEND_TOKEN'>): HttpApprovalBackend {
  if (!env.APPROVAL_BACKEND_BASE_URL) {
    throw new ApprovalBackendError(
      'Approval backend is not configured. Set APPROVAL_BACKEND_BASE_URL.',
      503,
      'approval_backend_unconfigured',
    )
  }

  return new HttpApprovalBackend({
    baseUrl: env.APPROVAL_BACKEND_BASE_URL,
    token: env.APPROVAL_BACKEND_TOKEN,
  })
}

export function classifyReviewTaskWorkspace(input: ReviewTaskClassificationInput): ReviewTaskWorkspace {
  if (input.workspace === 'hexgrid-factory' || input.workspace === 'jmjpickard' || input.workspace === 'other') {
    return input.workspace
  }

  const haystack = [input.workspace_path, input.body, input.title]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join('\n')
    .toLowerCase()

  if (!haystack) return 'other'

  if (
    haystack.includes('product: jmjpickard-com')
    || haystack.includes('/apps/jmjpickard/')
    || haystack.includes('jmjpickard.com')
    || haystack.includes('jmjpickard')
  ) {
    return 'jmjpickard'
  }

  if (
    haystack.includes('hexgrid-factory')
    || haystack.includes('product: hexgrid')
    || haystack.includes('/apps/hexgrid')
  ) {
    return 'hexgrid-factory'
  }

  return 'other'
}

export function taskNeedsCeoInput(input: ReviewTaskCeoInput): boolean {
  if (input.needs_ceo_input === true) return true
  if (input.review_required === true) return true

  const status = (input.status ?? '').trim().toLowerCase()
  if (status === 'review-required') return true
  if (status !== 'blocked') return false

  return reasonNeedsCeoInput(readBlockedReason(input))
}

function normalizeReviewQueueResponse(raw: RawReviewQueueResponse): ReviewQueueResponse {
  return {
    queues: {
      running: normalizeReviewQueueItems(raw.queues?.running, 'running'),
      blocked: normalizeReviewQueueItems(raw.queues?.blocked, 'blocked'),
      'review-required': normalizeReviewQueueItems(raw.queues?.['review-required'], 'review-required'),
    },
    generated_at: raw.generated_at,
  }
}

function normalizeReviewQueueItems(items: RawReviewQueueItem[] | undefined, queueStatus: ReviewQueueStatus): ReviewQueueItem[] {
  if (!Array.isArray(items)) return []
  return items.map(item => normalizeReviewQueueItem(item, queueStatus))
}

function normalizeReviewQueueItem(item: RawReviewQueueItem, queueStatus: ReviewQueueStatus): ReviewQueueItem {
  const blockedReason = readBlockedReason(item)
  const status = item.status ?? queueStatus
  const reviewRequired = queueStatus === 'review-required' || isReviewRequired({ ...item, status })

  return {
    task_id: item.task_id,
    title: normalizeTitle(item.title, item.task_id),
    assignee: item.assignee ?? null,
    status,
    blocked_reason: blockedReason,
    review_required: reviewRequired,
    needs_ceo_input: taskNeedsCeoInput({ ...item, status, blocked_reason: blockedReason, review_required: reviewRequired }),
    workspace: classifyReviewTaskWorkspace(item),
    updated_at: typeof item.updated_at === 'number' ? item.updated_at : null,
  }
}

function normalizeReviewTaskDetail(detail: RawReviewTaskDetail): ReviewTaskDetail {
  const {
    workspace_path: _workspacePath,
    reason: _reason,
    workspace: _workspace,
    review_required: _reviewRequired,
    needs_ceo_input: _needsCeoInput,
    ...safeDetail
  } = detail
  const blockedReason = readBlockedReason(detail)
  const reviewRequired = isReviewRequired(detail)

  return {
    ...safeDetail,
    blocked_reason: blockedReason,
    review_required: reviewRequired,
    needs_ceo_input: taskNeedsCeoInput({ ...detail, blocked_reason: blockedReason, review_required: reviewRequired }),
    workspace: classifyReviewTaskWorkspace(detail),
  }
}

function normalizeTitle(title: string | null | undefined, taskId: string): string {
  const trimmed = typeof title === 'string' ? title.trim() : ''
  return trimmed || taskId
}

function isReviewRequired(input: ReviewTaskCeoInput): boolean {
  if (input.review_required === true) return true
  const status = (input.status ?? '').trim().toLowerCase()
  if (status === 'review-required') return true
  return status === 'blocked' && readBlockedReason(input)?.toLowerCase().includes('review-required') === true
}

function readBlockedReason(input: ReviewTaskCeoInput): string | null {
  const directReason = typeof input.blocked_reason === 'string' && input.blocked_reason.trim()
    ? input.blocked_reason.trim()
    : null
  if (directReason) return directReason

  const queueReason = typeof input.reason === 'string' && input.reason.trim()
    ? input.reason.trim()
    : null
  if (queueReason) return queueReason

  const blockedEvent = input.events?.find(event =>
    event.kind === 'blocked' && typeof event.payload?.reason === 'string' && event.payload.reason.trim().length > 0,
  )
  return blockedEvent?.payload?.reason?.trim() ?? null
}

function reasonNeedsCeoInput(reason: string | null): boolean {
  if (!reason) return false
  const normalized = reason.toLowerCase()
  return normalized.includes('review-required')
    || normalized.includes('review required')
    || normalized.includes('waiting on ceo')
    || normalized.includes('ceo approval')
    || normalized.includes('needs ceo input')
}

function safeJsonParse(text: string): unknown {
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { error: text }
  }
}
