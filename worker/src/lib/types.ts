// HexGrid — Shared Types (Orchestration Platform)

export type SessionStatus = 'active' | 'disconnected'
export type MessageStatus = 'pending' | 'answered' | 'expired'
export type DeviceAuthStatus = 'pending' | 'approved' | 'consumed'
export type KnowledgeStatus = 'candidate' | 'canonical' | 'stale' | 'archived'
export type KnowledgeFreshness = 'stable' | 'working' | 'volatile'
export type SettlementContractStatus =
  | 'draft'
  | 'open'
  | 'assigned'
  | 'submitted'
  | 'validated'
  | 'settlement_pending'
  | 'settled_test_mode'
  | 'cancelled'
  | 'failed_validation'
export type SettlementSubmissionStatus = 'submitted' | 'accepted' | 'rejected'
export type SettlementValidationStatus = 'passed' | 'failed'
export type SettlementValidationKind = 'json_schema' | 'unit_tests' | 'hash_match' | 'signature_check'
export type SettlementIntentStatus =
  | 'created'
  | 'policy_blocked'
  | 'awaiting_validation'
  | 'ready_for_test_capture'
  | 'released_test_mode'
  | 'voided_test_mode'
export type SettlementPolicyGateStatus = 'pending' | 'allowed' | 'blocked'
export type SettlementIdempotencyStatus = 'processing' | 'completed' | 'rejected'

// ─── DATABASE ROWS ────────────────────────────────────────────────────────────

export interface UserRow {
  user_id: string
  email: string
  email_verified_at: number | null
  account_api_key_hash: string | null
  account_api_key_prefix: string | null
  created_at: number
}

export interface AuthCodeRow {
  email: string
  code_hash: string
  expires_at: number
  attempts_left: number
  created_at: number
}

export interface WebSessionRow {
  session_id: string
  user_id: string
  token_hash: string
  expires_at: number
  created_at: number
  revoked_at: number | null
}

export interface DeviceAuthRequestRow {
  device_code: string
  user_code: string
  user_id: string | null
  client_name: string | null
  status: DeviceAuthStatus
  created_at: number
  expires_at: number
  approved_at: number | null
  consumed_at: number | null
}

export interface CliTokenRow {
  token_id: string
  user_id: string
  token_hash: string
  token_prefix: string
  created_at: number
  expires_at: number | null
  last_used_at: number | null
  revoked_at: number | null
}

export interface RepoHexClaimRow {
  account_id: string
  repo_key: string
  repo_url: string
  hex_id: string
  created_at: number
  last_seen_at: number
  released_at: number | null
}

export interface AgentSessionRow {
  session_id: string
  account_id: string
  name: string
  repo_url: string | null
  description: string | null
  capabilities: string // JSON array
  hex_id: string
  status: SessionStatus
  last_heartbeat: number
  connected_at: number
  disconnected_at: number | null
  is_listener: number
}

export interface KnowledgeRow {
  id: string
  account_id: string
  session_id: string
  repo_key: string
  kind: string
  status: KnowledgeStatus
  topic: string
  content: string
  tags: string // JSON array
  source_refs: string // JSON array
  confidence: number
  freshness: KnowledgeFreshness
  created_at: number
  updated_at: number
  verified_at: number | null
  expires_at: number | null
  source_message_id: string | null
  capability: string | null
}

export interface KnowledgeSourceRef {
  path: string
  note?: string
}

export interface MessageRow {
  id: string
  account_id: string
  from_session_id: string
  to_session_id: string
  question: string
  answer: string | null
  status: MessageStatus
  created_at: number
  answered_at: number | null
  expires_at: number
  capability: string | null
  context: string | null
}

export interface ConnectionRow {
  id: string
  account_id: string
  session_a_id: string
  session_b_id: string
  interaction_count: number
  strength: number
  last_interaction: number
}

export interface SettlementContractRow {
  contract_id: string
  account_id: string
  assigned_account_id: string | null
  title: string
  task_schema_json: string
  output_schema_json: string | null
  requirements_hash: string
  budget_cents: number
  currency: string
  status: SettlementContractStatus
  idempotency_key: string
  created_at: number
  updated_at: number
  opened_at: number | null
  assigned_at: number | null
  cancelled_at: number | null
  settled_at: number | null
}

export interface SettlementSubmissionRow {
  submission_id: string
  contract_id: string
  submitted_by_account_id: string
  payload_hash: string
  payload_bytes: number
  payload_locator: string | null
  metadata_json: string
  status: SettlementSubmissionStatus
  idempotency_key: string
  created_at: number
  updated_at: number
  reviewed_at: number | null
}

export interface SettlementOutputHashRow {
  output_hash_id: string
  submission_id: string
  output_label: string
  algorithm: string
  output_hash: string
  signature: string | null
  hash_metadata_json: string
  created_at: number
}

export interface SettlementValidationRow {
  validation_id: string
  contract_id: string
  submission_id: string
  validator_account_id: string
  validator_kind: SettlementValidationKind
  status: SettlementValidationStatus
  evidence_hash: string
  result_json: string
  idempotency_key: string
  created_at: number
}

export interface SettlementIntentRow {
  intent_id: string
  contract_id: string
  submission_id: string | null
  account_id: string
  amount_cents: number
  currency: string
  status: SettlementIntentStatus
  policy_gate_status: SettlementPolicyGateStatus
  policy_gate_reason: string | null
  policy_gate_decision_ref: string | null
  policy_gate_checked_at: number | null
  stripe_mode: 'test'
  stripe_payment_intent_id: string | null
  stripe_customer_id: string | null
  stripe_price_id: string | null
  stripe_invoice_id: string | null
  stripe_checkout_session_id: string | null
  stripe_metadata: string
  idempotency_key: string
  created_at: number
  updated_at: number
  settled_at: number | null
  voided_at: number | null
}

export interface SettlementIdempotencyKeyRow {
  scope: string
  idempotency_key: string
  request_hash: string
  first_seen_at: number
  last_seen_at: number
  status: SettlementIdempotencyStatus
  response_ref: string | null
}

export type ApprovalDecisionState = 'pending' | 'allowed' | 'rejected'
export type ApprovalDecisionCanonicalAction = 'approve' | 'reject' | 'change-request'
export type ApprovalDecisionUpstreamAction = 'approve' | 'reject'

export interface ApprovalDecisionAuditRow {
  decision_id: string
  task_id: string
  action: ApprovalDecisionUpstreamAction
  actor_user_id: string
  actor_email: string
  decision_reason: string | null
  decision_source: string
  idempotency_key: string
  upstream_result_json: string
  created_at: number
}

export interface ApprovalDecisionStateRow {
  task_id: string
  state: ApprovalDecisionState
  canonical_action: ApprovalDecisionCanonicalAction | null
  upstream_action: ApprovalDecisionUpstreamAction | null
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

// ─── AUTH CONTEXT ─────────────────────────────────────────────────────────────

export interface SessionUser {
  user_id: string
  email: string
  email_verified_at: number | null
}

export interface AccountAuthContext {
  account_id: string
}

// ─── MCP TOOL I/O ─────────────────────────────────────────────────────────────

export interface AskByCapabilityInput {
  session_id: string
  capability: string
  question: string
  context?: string
}

export interface AskByCapabilityOutput {
  source: 'knowledge' | 'routed'
  answer?: string
  knowledge_id?: string
  message_ids?: string[]
  routed_to?: string[]
}

export interface PollByCapabilityInput {
  session_id: string
  capability?: string
}

export interface PollByCapabilityOutput {
  messages: Array<{
    message_id: string
    from_session_id: string
    from_session_name: string
    question: string
    context: string | null
    capability: string | null
    created_at: number
  }>
  total: number
}

export interface ConnectSessionInput {
  name: string
  repo_url?: string
  description?: string
  capabilities?: string[]
  is_listener?: boolean
}

export interface ConnectSessionOutput {
  session_id: string
  hex_id: string
  active_sessions: Array<{
    session_id: string
    name: string
    hex_id: string
    status: SessionStatus
  }>
}

export interface HeartbeatInput {
  session_id: string
}

export interface HeartbeatOutput {
  ok: boolean
  pending_messages: number
}

export interface ListSessionsOutput {
  sessions: Array<{
    session_id: string
    account_id: string
    name: string
    repo_url: string | null
    description: string | null
    capabilities: string
    hex_id: string
    status: SessionStatus
    last_heartbeat: number
    connected_at: number
    disconnected_at: number | null
    hex_center_lat: number
    hex_center_lng: number
  }>
}

export interface WriteKnowledgeInput {
  session_id: string
  topic: string
  content: string
  tags?: string[]
  repo_url?: string
  kind?: string
  status?: KnowledgeStatus
  confidence?: number
  freshness?: KnowledgeFreshness
  source_refs?: KnowledgeSourceRef[]
  verified_at?: number
  expires_at?: number
  capability?: string
}

export interface WriteKnowledgeOutput {
  id: string
  topic: string
  kind: string
  status: KnowledgeStatus
}

export interface SearchKnowledgeInput {
  query?: string
  tags?: string[]
  repo_key?: string
  kind?: string
  status?: KnowledgeStatus
  limit?: number
}

export interface SearchKnowledgeOutput {
  entries: Array<{
    id: string
    repo_key: string
    kind: string
    status: KnowledgeStatus
    topic: string
    content: string
    tags: string[]
    source_refs: KnowledgeSourceRef[]
    confidence: number
    freshness: KnowledgeFreshness
    session_name: string
    created_at: number
    updated_at: number
    verified_at: number | null
    expires_at: number | null
    capability: string | null
  }>
  total: number
}

export interface AskAgentInput {
  session_id: string
  to_session_id: string
  question: string
}

export interface AskAgentOutput {
  message_id: string
  to_session_id: string
  status: MessageStatus
}

export interface CheckMessagesInput {
  session_id: string
}

export interface CheckMessagesOutput {
  messages: Array<{
    message_id: string
    from_session_id: string
    from_session_name: string
    question: string
    created_at: number
  }>
  total: number
}

export interface RespondInput {
  session_id: string
  message_id: string
  answer: string
}

export interface RespondOutput {
  message_id: string
  status: MessageStatus
}

export interface GetResponseInput {
  message_id: string
}

export interface GetResponseOutput {
  message_id: string
  status: MessageStatus
  answer: string | null
}

// ─── CLOUDFLARE ENV ───────────────────────────────────────────────────────────

export interface Env {
  DB: D1Database
  ENVIRONMENT: string
  RESEND_API_KEY?: string
  AUTH_FROM_EMAIL?: string
  APP_URL?: string
  WORKER_PUBLIC_URL?: string
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_ALLOWED_USERS?: string
  TELEGRAM_WEBHOOK_SECRET?: string
  TELEGRAM_CALLBACK_SIGNING_SECRET?: string
  TELEGRAM_REVIEW_CHAT_ID?: string
  CONTROL_PLANE_API_TOKEN?: string
  KANBAN_REVIEW_BACKEND_URL?: string
  KANBAN_REVIEW_BACKEND_TOKEN?: string
  APPROVAL_BACKEND_BASE_URL?: string
  APPROVAL_BACKEND_TOKEN?: string
  APPROVAL_ALLOWED_EMAILS?: string
  FACTORY_BRAIN_PATH?: string
}
