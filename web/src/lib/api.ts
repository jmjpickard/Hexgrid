// HexGrid — API fetch helpers (Orchestration Platform)

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL ?? ''

export interface AgentSession {
  session_id: string
  account_id: string
  name: string
  repo_url: string | null
  description: string | null
  capabilities: string
  hex_id: string
  status: 'active' | 'disconnected'
  last_heartbeat: number
  connected_at: number
  disconnected_at: number | null
  hex_center_lat: number
  hex_center_lng: number
  stack_count?: number
}

export interface KnowledgeEntry {
  id: string
  repo_key: string
  kind: string
  status: 'candidate' | 'canonical' | 'stale' | 'archived'
  topic: string
  content: string
  tags: string[]
  source_refs: Array<{ path: string; note?: string }>
  confidence: number
  freshness: 'stable' | 'working' | 'volatile'
  session_name: string
  created_at: number
  updated_at: number
  verified_at: number | null
  expires_at: number | null
  capability: string | null
}

export interface Connection {
  id: string
  account_id: string
  session_a_id: string
  session_b_id: string
  interaction_count: number
  strength: number
  last_interaction: number
}

export interface MessageEntry {
  id: string
  from_session_id: string
  to_session_id: string
  from_session_name: string
  to_session_name: string
  question: string
  answer: string | null
  status: 'pending' | 'answered' | 'expired'
  created_at: number
  answered_at: number | null
}

export interface AccountStats {
  active_sessions: number
  total_knowledge: number
  total_messages: number
  total_connections: number
}

export interface ReviewQueueItem {
  task_id: string
  title: string
  assignee: string | null
  status: string
  blocked_reason?: string | null
  review_required?: boolean
  needs_ceo_input?: boolean
  workspace?: 'hexgrid-factory' | 'jmjpickard' | 'other'
  updated_at?: number | null
}

export interface ReviewQueueResponse {
  queues: {
    running: ReviewQueueItem[]
    blocked: ReviewQueueItem[]
    'review-required': ReviewQueueItem[]
  }
  generated_at?: string | number
}

export type ReviewDecisionStateValue = 'pending' | 'allowed' | 'rejected'

export interface ReviewDecisionState {
  task_id: string
  state: ReviewDecisionStateValue
  canonical_action: 'approve' | 'reject' | 'change-request' | null
  upstream_action: 'approve' | 'reject' | null
  decision_id: string | null
  actor_user_id: string | null
  actor_email: string | null
  decision_reason: string | null
  decision_source: string | null
  idempotency_key: string | null
  created_at: number
  updated_at: number
  decided_at: number | null
}

export interface ReviewTaskDetail {
  task_id: string
  title?: string
  body?: string | null
  assignee?: string | null
  status?: string
  blocked_reason?: string | null
  summary?: string | null
  comments?: Array<{
    author?: string | null
    body: string
    created_at?: number | string | null
  }>
  events?: Array<{
    kind?: string | null
    payload?: { reason?: string; [key: string]: unknown } | null
    created_at?: number | string | null
  }>
  parents?: string[]
  children?: string[]
  changed_files?: string[]
  verification?: unknown
  residual_risks?: string[]
  metadata?: Record<string, unknown> | null
  review_required?: boolean
  needs_ceo_input?: boolean
  workspace?: 'hexgrid-factory' | 'jmjpickard' | 'other'
  review_decision_state?: ReviewDecisionState | null
  decisions?: Array<{
    decision_id?: string
    action: string
    actor_email?: string | null
    reason?: string | null
    created_at?: number | string | null
  }>
}

export interface ReviewDecisionAuditEntry {
  decision_id: string
  task_id: string
  action: 'approve' | 'reject' | 'change-request'
  upstream_action?: 'approve' | 'reject'
  actor_user_id: string
  actor_email: string
  decision_reason: string | null
  decision_source: string
  idempotency_key: string
  created_at: number
  upstream_result: unknown
}

export interface ReviewDecisionHistoryResponse {
  task_id: string
  state: ReviewDecisionState | null
  decisions: ReviewDecisionAuditEntry[]
}

async function authFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${WORKER_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
}

export async function fetchMe(): Promise<{ user_id: string; email: string } | null> {
  const res = await authFetch('/api/me')
  if (!res.ok) return null
  return res.json() as Promise<{ user_id: string; email: string }>
}

export async function fetchSessions(): Promise<AgentSession[]> {
  const res = await authFetch('/api/sessions')
  if (!res.ok) return []
  const data = await res.json() as { sessions: AgentSession[] }
  return data.sessions
}

export async function fetchKnowledge(filters?: {
  limit?: number
  query?: string
  repo_key?: string
  kind?: string
  status?: 'candidate' | 'canonical' | 'stale' | 'archived'
}): Promise<KnowledgeEntry[]> {
  const params = new URLSearchParams()
  params.set('limit', String(filters?.limit ?? 50))
  if (filters?.query) params.set('query', filters.query)
  if (filters?.repo_key) params.set('repo_key', filters.repo_key)
  if (filters?.kind) params.set('kind', filters.kind)
  if (filters?.status) params.set('status', filters.status)

  const res = await authFetch(`/api/knowledge?${params.toString()}`)
  if (!res.ok) return []
  const data = await res.json() as { entries: KnowledgeEntry[] }
  return data.entries
}

export async function fetchConnections(): Promise<Connection[]> {
  const res = await authFetch('/api/connections')
  if (!res.ok) return []
  const data = await res.json() as { connections: Connection[] }
  return data.connections
}

export async function fetchMessages(limit = 50): Promise<MessageEntry[]> {
  const res = await authFetch(`/api/messages?limit=${limit}`)
  if (!res.ok) return []
  const data = await res.json() as { messages: MessageEntry[] }
  return data.messages
}

export async function fetchStats(): Promise<AccountStats | null> {
  const res = await authFetch('/api/stats')
  if (!res.ok) return null
  return res.json() as Promise<AccountStats>
}

export async function generateApiKey(): Promise<{ key: string; key_prefix: string } | null> {
  const res = await authFetch('/api/account/api-key', { method: 'POST' })
  if (!res.ok) return null
  return res.json() as Promise<{ key: string; key_prefix: string }>
}

export async function fetchReviewQueue(statuses: Array<'running' | 'blocked' | 'review-required'> = ['running', 'blocked', 'review-required']): Promise<ReviewQueueResponse | null> {
  const params = new URLSearchParams()
  if (statuses.length > 0) {
    params.set('statuses', statuses.join(','))
  }

  const suffix = params.toString() ? `?${params.toString()}` : ''
  const res = await authFetch(`/api/review/queue${suffix}`)
  if (!res.ok) return null
  return res.json() as Promise<ReviewQueueResponse>
}

export async function fetchReviewTask(taskId: string): Promise<ReviewTaskDetail | null> {
  const res = await authFetch(`/api/review/tasks/${encodeURIComponent(taskId)}`)
  if (!res.ok) return null
  return res.json() as Promise<ReviewTaskDetail>
}

export async function fetchReviewTaskDecisionHistory(taskId: string): Promise<ReviewDecisionHistoryResponse> {
  const res = await authFetch(`/api/review/tasks/${encodeURIComponent(taskId)}/decisions`)
  if (!res.ok) return { task_id: taskId, state: null, decisions: [] }
  const data = await res.json() as Partial<ReviewDecisionHistoryResponse>
  return {
    task_id: data.task_id ?? taskId,
    state: data.state ?? null,
    decisions: data.decisions ?? [],
  }
}

export async function fetchReviewTaskDecisions(taskId: string): Promise<ReviewDecisionAuditEntry[]> {
  return (await fetchReviewTaskDecisionHistory(taskId)).decisions
}

export interface SubmitReviewDecisionInput {
  action: 'approve' | 'reject' | 'change-request'
  reason?: string
  source?: string
  idempotency_key?: string
}

export interface SubmitReviewDecisionResult {
  ok: boolean
  task_id: string
  action: 'approve' | 'reject' | 'change-request'
  upstream_action: 'approve' | 'reject'
  state: ReviewDecisionStateValue
  decision_id: string
  decision_reason: string | null
  decision_source: string
  actor_email: string
  idempotency_key: string
  idempotent_replay: boolean
  created_at: number
  upstream_result: unknown
}

export async function submitReviewDecision(taskId: string, input: SubmitReviewDecisionInput): Promise<SubmitReviewDecisionResult> {
  const idempotency_key = input.idempotency_key ?? crypto.randomUUID()
  const res = await authFetch(`/api/review/tasks/${encodeURIComponent(taskId)}/decision`, {
    method: 'POST',
    headers: {
      'x-idempotency-key': idempotency_key,
    },
    body: JSON.stringify({
      action: input.action,
      reason: input.reason,
      source: input.source ?? 'dashboard',
      idempotency_key,
    }),
  })

  if (!res.ok) {
    const payload = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(payload.error ?? 'Failed to submit review decision')
  }

  return res.json() as Promise<SubmitReviewDecisionResult>
}

export async function startAuth(email: string): Promise<{ ok: boolean; dev_code?: string }> {
  const res = await authFetch('/auth/start', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
  return res.json() as Promise<{ ok: boolean; dev_code?: string }>
}

export async function verifyAuth(email: string, code: string): Promise<{ ok: boolean; error?: string }> {
  const res = await authFetch('/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ email, code }),
  })
  return res.json() as Promise<{ ok: boolean; error?: string }>
}

export async function logout(): Promise<void> {
  await authFetch('/auth/logout', { method: 'POST' })
}
