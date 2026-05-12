// HexGrid — Stripe wrapper (fetch-based, Workers-compatible)
//
// Hexgrid is a normal Stripe merchant + Connect platform. Buyers pay with
// whatever card they bring (Stripe Link agent wallets issue one-time-use cards
// that look like normal cards to us). Sellers onboard via Connect Express;
// charges are destination charges with manual capture, captured when the seller
// marks the service complete.
//
// No Node SDK — Stripe's Workers-compatible path is the raw REST API over
// fetch with application/x-www-form-urlencoded bodies. See:
//   https://docs.stripe.com/api
//   https://docs.stripe.com/connect/destination-charges
//   https://docs.stripe.com/payments/place-a-hold-on-a-payment-method
//   https://docs.stripe.com/webhooks/signatures

import type { Env } from './types'

const STRIPE_API_BASE = 'https://api.stripe.com/v1'
const STRIPE_API_VERSION = '2024-12-18.acacia'

export class StripeError extends Error {
  status: number
  code?: string
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function requireSecretKey(env: Env): string {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError(500, 'STRIPE_SECRET_KEY not configured')
  }
  return env.STRIPE_SECRET_KEY
}

function applicationFeeBps(env: Env): number {
  const raw = env.STRIPE_APPLICATION_FEE_BPS
  if (!raw) return 500 // 5% default
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n >= 0 ? n : 500
}

// Stripe accepts form-encoded bodies with bracket notation for nested fields,
// e.g. `transfer_data[destination]=acct_…`.
function encodeForm(params: Record<string, unknown>, prefix?: string): string {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    const name = prefix ? `${prefix}[${key}]` : key
    if (typeof value === 'object' && !Array.isArray(value)) {
      pairs.push(encodeForm(value as Record<string, unknown>, name))
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (typeof item === 'object' && item !== null) {
          pairs.push(encodeForm(item as Record<string, unknown>, `${name}[${i}]`))
        } else {
          pairs.push(`${encodeURIComponent(`${name}[${i}]`)}=${encodeURIComponent(String(item))}`)
        }
      })
    } else {
      pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)
    }
  }
  return pairs.filter(Boolean).join('&')
}

async function stripeRequest<T = unknown>(
  env: Env,
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${requireSecretKey(env)}`,
    'Stripe-Version': STRIPE_API_VERSION,
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  let url = `${STRIPE_API_BASE}${path}`
  let payload: string | undefined

  if (method === 'GET' && body) {
    url += `?${encodeForm(body)}`
  } else if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    payload = encodeForm(body)
  }

  const res = await fetch(url, { method, headers, body: payload })
  const text = await res.text()
  let json: unknown
  try { json = text ? JSON.parse(text) : {} } catch { json = { raw: text } }

  if (!res.ok) {
    const err = (json as { error?: { message?: string; code?: string } })?.error
    throw new StripeError(res.status, err?.message ?? `Stripe ${res.status}`, err?.code)
  }
  return json as T
}

// ─── Stripe Connect: seller onboarding ──────────────────────────────────────
// Connect Express keeps KYC + payout details with Stripe.

export interface StripeAccount {
  id: string
  charges_enabled: boolean
  payouts_enabled: boolean
  details_submitted: boolean
}

export async function createConnectAccount(env: Env, email: string): Promise<StripeAccount> {
  return stripeRequest<StripeAccount>(env, '/accounts', 'POST', {
    type: 'express',
    email,
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
  })
}

export interface AccountLink {
  url: string
  expires_at: number
}

export async function createAccountOnboardingLink(
  env: Env,
  accountId: string,
  refreshUrl: string,
  returnUrl: string,
): Promise<AccountLink> {
  return stripeRequest<AccountLink>(env, '/account_links', 'POST', {
    account: accountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  })
}

export async function retrieveConnectAccount(env: Env, accountId: string): Promise<StripeAccount> {
  return stripeRequest<StripeAccount>(env, `/accounts/${accountId}`, 'GET')
}

// ─── PaymentIntents: destination charges with manual capture ────────────────
// Funds are authorised on the buyer's card and held; we capture on completion.

export interface StripePaymentIntent {
  id: string
  amount: number
  currency: string
  status: string
  client_secret: string | null
  application_fee_amount: number | null
  transfer_data?: { destination: string }
}

export interface CreatePaymentIntentInput {
  amount_cents: number
  currency: string
  seller_connect_account_id: string
  buyer_user_id: string
  request_id: string
  description?: string
}

export async function createPaymentIntent(
  env: Env,
  input: CreatePaymentIntentInput,
): Promise<StripePaymentIntent> {
  const fee = Math.floor((input.amount_cents * applicationFeeBps(env)) / 10_000)
  return stripeRequest<StripePaymentIntent>(env, '/payment_intents', 'POST', {
    amount: input.amount_cents,
    currency: input.currency,
    capture_method: 'manual',
    application_fee_amount: fee,
    transfer_data: { destination: input.seller_connect_account_id },
    description: input.description,
    metadata: {
      request_id: input.request_id,
      buyer_user_id: input.buyer_user_id,
    },
  }, /* idempotencyKey */ `req_${input.request_id}_create`)
}

export async function capturePaymentIntent(env: Env, intentId: string): Promise<StripePaymentIntent> {
  return stripeRequest<StripePaymentIntent>(env, `/payment_intents/${intentId}/capture`, 'POST', {})
}

export async function cancelPaymentIntent(env: Env, intentId: string): Promise<StripePaymentIntent> {
  return stripeRequest<StripePaymentIntent>(env, `/payment_intents/${intentId}/cancel`, 'POST', {})
}

export async function retrievePaymentIntent(env: Env, intentId: string): Promise<StripePaymentIntent> {
  return stripeRequest<StripePaymentIntent>(env, `/payment_intents/${intentId}`, 'GET')
}

// ─── Webhook signature verification ─────────────────────────────────────────
// Stripe signs webhook payloads with HMAC-SHA256. Verify against
// STRIPE_WEBHOOK_SECRET; reject if signature missing, malformed, or stale.

const WEBHOOK_TOLERANCE_SECONDS = 5 * 60

export interface StripeEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
  created: number
}

export async function constructWebhookEvent(
  env: Env,
  payload: string,
  signatureHeader: string | null,
): Promise<StripeEvent> {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new StripeError(500, 'STRIPE_WEBHOOK_SECRET not configured')
  }
  if (!signatureHeader) {
    throw new StripeError(400, 'Missing Stripe-Signature header')
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map(p => p.split('=') as [string, string]),
  )
  const timestamp = parts['t']
  const signature = parts['v1']
  if (!timestamp || !signature) {
    throw new StripeError(400, 'Malformed Stripe-Signature header')
  }

  const ts = Number.parseInt(timestamp, 10)
  if (!Number.isFinite(ts)) {
    throw new StripeError(400, 'Invalid timestamp in Stripe-Signature')
  }
  const now = Math.floor(Date.now() / 1000)
  if (Math.abs(now - ts) > WEBHOOK_TOLERANCE_SECONDS) {
    throw new StripeError(400, 'Stripe-Signature timestamp outside tolerance')
  }

  const signedPayload = `${timestamp}.${payload}`
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const macBytes = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedPayload)),
  )
  const expected = Array.from(macBytes, b => b.toString(16).padStart(2, '0')).join('')

  if (!timingSafeEqual(expected, signature)) {
    throw new StripeError(400, 'Stripe-Signature does not match')
  }

  return JSON.parse(payload) as StripeEvent
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return mismatch === 0
}
