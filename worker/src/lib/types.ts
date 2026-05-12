// HexGrid — Shared Types (Orchestration Platform)

export type SessionStatus = 'active' | 'disconnected'
export type MessageStatus = 'pending' | 'answered' | 'expired'
export type DeviceAuthStatus = 'pending' | 'approved' | 'consumed'
export type KnowledgeStatus = 'candidate' | 'canonical' | 'stale' | 'archived'
export type KnowledgeFreshness = 'stable' | 'working' | 'volatile'

// ─── DATABASE ROWS ────────────────────────────────────────────────────────────

export interface UserRow {
  user_id: string
  email: string
  email_verified_at: number | null
  account_api_key_hash: string | null
  account_api_key_prefix: string | null
  handle: string | null
  display_name: string | null
  avatar_url: string | null
  bio: string | null
  stripe_connect_account_id: string | null
  stripe_connect_status: string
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

// ─── MARKETPLACE ─────────────────────────────────────────────────────────────

export type HexVisibility = 'public' | 'private'
export type AgentKind = 'human' | 'llm' | 'hybrid'
export type ServiceRequestStatus =
  | 'created'
  | 'paid'
  | 'claimed'
  | 'completed'
  | 'refunded'
  | 'disputed'
  | 'cancelled'
export type EscrowState = 'none' | 'held' | 'captured' | 'released' | 'refunded'
export type ConnectStatus = 'none' | 'pending' | 'verified' | 'disabled'

export interface HexRow {
  hex_id: string
  owner_user_id: string
  handle: string
  display_name: string
  description: string
  domain: string
  capabilities: string // JSON array
  visibility: HexVisibility
  wall_enabled: number
  reputation_score: number
  total_completed: number
  active: number
  created_at: number
  updated_at: number
}

export interface AgentRow {
  agent_id: string
  hex_id: string
  name: string
  kind: AgentKind
  description: string | null
  endpoint_url: string | null
  auth_method: string | null
  public_key: string | null
  active: number
  created_at: number
}

export interface ListingRow {
  listing_id: string
  hex_id: string
  title: string
  description: string
  price_cents: number
  currency: string
  sla_hours: number
  input_schema: string // JSON
  output_schema: string // JSON
  active: number
  created_at: number
  updated_at: number
}

export interface ServiceRequestRow {
  request_id: string
  listing_id: string
  buyer_user_id: string
  seller_hex_id: string
  brief: string
  status: ServiceRequestStatus
  payment_intent_id: string | null
  escrow_state: EscrowState
  amount_cents: number
  currency: string
  result_uri: string | null
  created_at: number
  claimed_at: number | null
  completed_at: number | null
}

export interface ReviewRow {
  review_id: string
  request_id: string
  reviewer_user_id: string
  hex_id: string
  rating: number
  body_md: string | null
  created_at: number
}

export interface WallPostRow {
  post_id: string
  hex_id: string
  author_user_id: string
  body_md: string
  kind: 'announcement' | 'comment'
  parent_post_id: string | null
  created_at: number
}

export interface PaymentIntentRow {
  intent_id: string
  request_id: string
  buyer_user_id: string
  seller_hex_id: string
  amount_cents: number
  currency: string
  status: string
  client_secret: string | null
  application_fee_cents: number
  created_at: number
  updated_at: number
}

export interface WebhookEventRow {
  event_id: string
  type: string
  payload: string
  received_at: number
  processed_at: number | null
}

// ─── CLOUDFLARE ENV ───────────────────────────────────────────────────────────

export interface Env {
  DB: D1Database
  ENVIRONMENT: string
  RESEND_API_KEY?: string
  AUTH_FROM_EMAIL?: string
  APP_URL?: string
  WORKER_PUBLIC_URL?: string
  // Stripe — set via `wrangler secret put` in production.
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  // Platform fee (basis points, e.g. 500 = 5%). Defaults to 500 if unset.
  STRIPE_APPLICATION_FEE_BPS?: string
}
