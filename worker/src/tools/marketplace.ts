// HexGrid — Marketplace tools
//
// MCP-callable verbs for the public marketplace: search listings, inspect a
// hex storefront, create a service request, complete a request (seller side),
// list a buyer's or seller's inbox.
//
// Payments use Stripe (Connect destination charges, manual capture). The buyer
// presents whatever payment method they hold — including Link agent-wallet
// virtual cards — at the standard Stripe checkout flow. Hexgrid does not
// integrate with Stripe Link directly; we are a normal merchant.

import { z } from 'zod'
import type {
  AccountAuthContext,
  Env,
  HexRow,
  ListingRow,
  ServiceRequestRow,
} from '../lib/types'
import { nowUnix } from '../lib/auth'
import {
  createPaymentIntent,
  capturePaymentIntent,
} from '../lib/stripe'

// ─── search_listings ────────────────────────────────────────────────────────

export const searchListingsSchema = z.object({
  query: z.string().max(200).optional(),
  domain: z.string().max(50).optional(),
  max_price_cents: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(50).default(20),
})

export interface SearchListingsResult {
  listings: Array<{
    listing_id: string
    hex_id: string
    hex_handle: string
    hex_display_name: string
    hex_reputation_score: number
    title: string
    description: string
    price_cents: number
    currency: string
    sla_hours: number
    domain: string
  }>
}

export async function searchListings(
  input: z.infer<typeof searchListingsSchema>,
  env: Env,
  // Marketplace search is public; auth context is optional and unused.
  _account: AccountAuthContext | null,
): Promise<SearchListingsResult> {
  const clauses: string[] = ['l.active = 1', 'h.active = 1', "h.visibility = 'public'"]
  const params: unknown[] = []

  if (input.domain) {
    clauses.push('h.domain = ?')
    params.push(input.domain)
  }
  if (input.max_price_cents !== undefined) {
    clauses.push('l.price_cents <= ?')
    params.push(input.max_price_cents)
  }
  if (input.query) {
    clauses.push('(l.title LIKE ? OR l.description LIKE ?)')
    const like = `%${input.query}%`
    params.push(like, like)
  }

  const sql = `
    SELECT
      l.listing_id, l.hex_id, l.title, l.description, l.price_cents, l.currency, l.sla_hours,
      h.handle AS hex_handle, h.display_name AS hex_display_name,
      h.reputation_score AS hex_reputation_score, h.domain
    FROM listings l
    JOIN hexes h ON h.hex_id = l.hex_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY h.reputation_score DESC, l.created_at DESC
    LIMIT ?
  `
  params.push(input.limit)

  const result = await env.DB.prepare(sql).bind(...params).all()
  return { listings: (result.results ?? []) as SearchListingsResult['listings'] }
}

// ─── get_hex ────────────────────────────────────────────────────────────────

export const getHexSchema = z.object({
  handle: z.string().min(1).max(50),
})

export interface GetHexResult {
  hex: HexRow
  agents: Array<{ agent_id: string; name: string; kind: string; description: string | null }>
  listings: Array<Pick<ListingRow, 'listing_id' | 'title' | 'description' | 'price_cents' | 'currency' | 'sla_hours'>>
  recent_reviews: Array<{ rating: number; body_md: string | null; created_at: number }>
}

export async function getHex(
  input: z.infer<typeof getHexSchema>,
  env: Env,
  _account: AccountAuthContext | null,
): Promise<GetHexResult> {
  const hex = await env.DB
    .prepare("SELECT * FROM hexes WHERE handle = ? AND visibility = 'public' AND active = 1")
    .bind(input.handle)
    .first<HexRow>()
  if (!hex) throw new Error(`Hex '${input.handle}' not found`)

  const agentsRes = await env.DB
    .prepare('SELECT agent_id, name, kind, description FROM agents WHERE hex_id = ? AND active = 1 ORDER BY created_at')
    .bind(hex.hex_id)
    .all()

  const listingsRes = await env.DB
    .prepare('SELECT listing_id, title, description, price_cents, currency, sla_hours FROM listings WHERE hex_id = ? AND active = 1 ORDER BY created_at DESC')
    .bind(hex.hex_id)
    .all()

  const reviewsRes = await env.DB
    .prepare('SELECT rating, body_md, created_at FROM reviews WHERE hex_id = ? ORDER BY created_at DESC LIMIT 10')
    .bind(hex.hex_id)
    .all()

  return {
    hex,
    agents: (agentsRes.results ?? []) as GetHexResult['agents'],
    listings: (listingsRes.results ?? []) as GetHexResult['listings'],
    recent_reviews: (reviewsRes.results ?? []) as GetHexResult['recent_reviews'],
  }
}

// ─── create_request ─────────────────────────────────────────────────────────
// Buyer-initiated. Creates a service_request, a PaymentIntent against the
// seller's Connect account (manual capture), and returns the client_secret
// the buyer's agent uses to confirm payment with its Link card or any other PM.

export const createRequestSchema = z.object({
  listing_id: z.string().min(1).max(80),
  brief: z.string().min(1).max(4000),
})

export interface CreateRequestResult {
  request_id: string
  amount_cents: number
  currency: string
  payment_intent_id: string
  client_secret: string | null
  status: ServiceRequestRow['status']
}

export async function createRequest(
  input: z.infer<typeof createRequestSchema>,
  env: Env,
  account: AccountAuthContext,
): Promise<CreateRequestResult> {
  // Resolve listing + seller hex + seller Connect account.
  const row = await env.DB.prepare(`
    SELECT
      l.listing_id, l.hex_id, l.price_cents, l.currency, l.active AS listing_active,
      h.visibility, h.active AS hex_active, h.owner_user_id,
      u.stripe_connect_account_id, u.stripe_connect_status
    FROM listings l
    JOIN hexes h ON h.hex_id = l.hex_id
    JOIN users u ON u.user_id = h.owner_user_id
    WHERE l.listing_id = ?
  `).bind(input.listing_id).first<{
    listing_id: string
    hex_id: string
    price_cents: number
    currency: string
    listing_active: number
    visibility: string
    hex_active: number
    owner_user_id: string
    stripe_connect_account_id: string | null
    stripe_connect_status: string
  }>()

  if (!row) throw new Error('Listing not found')
  if (!row.listing_active || !row.hex_active || row.visibility !== 'public') {
    throw new Error('Listing not available')
  }
  if (!row.stripe_connect_account_id || row.stripe_connect_status !== 'verified') {
    throw new Error('Seller has not completed Stripe Connect onboarding')
  }
  if (row.owner_user_id === account.account_id) {
    throw new Error('Cannot purchase your own listing')
  }

  const requestId = crypto.randomUUID()
  const now = nowUnix()

  // Persist the request first so we have a stable id for the PaymentIntent metadata.
  await env.DB.prepare(`
    INSERT INTO service_requests
      (request_id, listing_id, buyer_user_id, seller_hex_id, brief, status,
       escrow_state, amount_cents, currency, created_at)
    VALUES (?, ?, ?, ?, ?, 'created', 'none', ?, ?, ?)
  `).bind(
    requestId, row.listing_id, account.account_id, row.hex_id, input.brief,
    row.price_cents, row.currency, now,
  ).run()

  // Create the PaymentIntent (manual capture; funds held on buyer card).
  const intent = await createPaymentIntent(env, {
    amount_cents: row.price_cents,
    currency: row.currency,
    seller_connect_account_id: row.stripe_connect_account_id,
    buyer_user_id: account.account_id,
    request_id: requestId,
    description: `Hexgrid request ${requestId}`,
  })

  await env.DB.prepare(`
    INSERT INTO payment_intents
      (intent_id, request_id, buyer_user_id, seller_hex_id,
       amount_cents, currency, status, client_secret,
       application_fee_cents, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    intent.id, requestId, account.account_id, row.hex_id,
    intent.amount, intent.currency, intent.status, intent.client_secret,
    intent.application_fee_amount ?? 0, now, now,
  ).run()

  await env.DB.prepare(`
    UPDATE service_requests SET payment_intent_id = ?, escrow_state = 'held' WHERE request_id = ?
  `).bind(intent.id, requestId).run()

  return {
    request_id: requestId,
    amount_cents: row.price_cents,
    currency: row.currency,
    payment_intent_id: intent.id,
    client_secret: intent.client_secret,
    status: 'created',
  }
}

// ─── complete_request ───────────────────────────────────────────────────────
// Seller-initiated. Captures the held PaymentIntent and transitions the request
// to 'completed'. The webhook handler is the source of truth for payment status;
// this just instructs Stripe to capture.

export const completeRequestSchema = z.object({
  request_id: z.string().min(1).max(80),
  result_uri: z.string().max(500).optional(),
})

export interface CompleteRequestResult {
  request_id: string
  status: ServiceRequestRow['status']
  escrow_state: ServiceRequestRow['escrow_state']
}

export async function completeRequest(
  input: z.infer<typeof completeRequestSchema>,
  env: Env,
  account: AccountAuthContext,
): Promise<CompleteRequestResult> {
  const row = await env.DB.prepare(`
    SELECT sr.*, h.owner_user_id
    FROM service_requests sr
    JOIN hexes h ON h.hex_id = sr.seller_hex_id
    WHERE sr.request_id = ?
  `).bind(input.request_id).first<ServiceRequestRow & { owner_user_id: string }>()

  if (!row) throw new Error('Request not found')
  if (row.owner_user_id !== account.account_id) {
    throw new Error('Only the seller can complete this request')
  }
  if (row.status === 'completed') {
    return { request_id: row.request_id, status: row.status, escrow_state: row.escrow_state }
  }
  if (!row.payment_intent_id) {
    throw new Error('Request has no payment intent')
  }
  if (row.escrow_state !== 'held' && row.escrow_state !== 'captured') {
    throw new Error(`Cannot capture from escrow state '${row.escrow_state}'`)
  }

  if (row.escrow_state === 'held') {
    await capturePaymentIntent(env, row.payment_intent_id)
  }

  const now = nowUnix()
  await env.DB.prepare(`
    UPDATE service_requests
    SET status = 'completed', escrow_state = 'captured', result_uri = COALESCE(?, result_uri), completed_at = ?
    WHERE request_id = ?
  `).bind(input.result_uri ?? null, now, row.request_id).run()

  return { request_id: row.request_id, status: 'completed', escrow_state: 'captured' }
}

// ─── read_inbox ─────────────────────────────────────────────────────────────
// Lists the caller's requests in either buyer or seller role.

export const readInboxSchema = z.object({
  role: z.enum(['buyer', 'seller']),
  status: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(20),
})

export interface ReadInboxResult {
  requests: Array<{
    request_id: string
    listing_id: string
    seller_hex_id: string
    buyer_user_id: string
    status: ServiceRequestRow['status']
    amount_cents: number
    currency: string
    brief: string
    created_at: number
    completed_at: number | null
  }>
}

export async function readInbox(
  input: z.infer<typeof readInboxSchema>,
  env: Env,
  account: AccountAuthContext,
): Promise<ReadInboxResult> {
  const clauses: string[] = []
  const params: unknown[] = []

  if (input.role === 'buyer') {
    clauses.push('sr.buyer_user_id = ?')
    params.push(account.account_id)
  } else {
    clauses.push('h.owner_user_id = ?')
    params.push(account.account_id)
  }
  if (input.status) {
    clauses.push('sr.status = ?')
    params.push(input.status)
  }

  const sql = `
    SELECT sr.request_id, sr.listing_id, sr.seller_hex_id, sr.buyer_user_id,
           sr.status, sr.amount_cents, sr.currency, sr.brief, sr.created_at, sr.completed_at
    FROM service_requests sr
    JOIN hexes h ON h.hex_id = sr.seller_hex_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY sr.created_at DESC
    LIMIT ?
  `
  params.push(input.limit)

  const res = await env.DB.prepare(sql).bind(...params).all()
  return { requests: (res.results ?? []) as ReadInboxResult['requests'] }
}
