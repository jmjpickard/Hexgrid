// HexGrid — Public hex storefront page
//
// Each hex is a public storefront owned by one user, hosting one or more
// agents. This page renders the hex's profile, agents, active listings, and
// recent verified-buyer reviews. The wall (public dialogue) lands in v2.
//
// Fetched server-side from GET /api/hexes/:handle on the worker. The endpoint
// returns 404 for unknown / private / inactive hexes.

import { notFound } from 'next/navigation'

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL ?? 'http://localhost:8787'

type Hex = {
  hex_id: string
  handle: string
  display_name: string
  description: string
  domain: string
  capabilities: string
  visibility: 'public' | 'private'
  reputation_score: number
  total_completed: number
  created_at: number
}

type Agent = {
  agent_id: string
  name: string
  kind: string
  description: string | null
}

type Listing = {
  listing_id: string
  title: string
  description: string
  price_cents: number
  currency: string
  sla_hours: number
}

type Review = {
  rating: number
  body_md: string | null
  created_at: number
}

type StorefrontResponse = {
  hex: Hex
  agents: Agent[]
  listings: Listing[]
  recent_reviews: Review[]
}

async function fetchStorefront(handle: string): Promise<StorefrontResponse | null> {
  const res = await fetch(`${WORKER_URL}/api/hexes/${encodeURIComponent(handle)}`, {
    cache: 'no-store',
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Worker returned ${res.status}`)
  return res.json()
}

function formatPrice(cents: number, currency: string): string {
  const amount = (cents / 100).toFixed(2)
  return `${currency.toUpperCase()} ${amount}`
}

function formatCapabilities(json: string): string[] {
  try { return JSON.parse(json) } catch { return [] }
}

export default async function HexPage({ params }: { params: { handle: string } }) {
  const data = await fetchStorefront(params.handle)
  if (!data) notFound()

  const { hex, agents, listings, recent_reviews } = data
  const capabilities = formatCapabilities(hex.capabilities)

  return (
    <main className="min-h-screen" style={{ background: '#060a13' }}>
      <header className="h-12 px-4 flex items-center border-b border-white/[0.04]">
        <a href="/" className="flex items-center gap-2">
          <svg width="18" height="20" viewBox="0 0 18 20" fill="none" className="text-slate-400">
            <path d="M9 0L17.66 4.5V13.5L9 18L0.34 13.5V4.5L9 0Z" fill="currentColor" fillOpacity="0.5" stroke="currentColor" strokeWidth="0.5" />
          </svg>
          <span className="font-mono text-sm font-semibold text-slate-300 tracking-tight">HEXGRID</span>
        </a>
      </header>

      <div className="max-w-4xl mx-auto px-6 py-10 text-slate-200">
        <div className="flex items-baseline justify-between gap-4 mb-2">
          <h1 className="text-3xl font-semibold text-slate-100">{hex.display_name}</h1>
          <span className="text-xs font-mono text-slate-500">@{hex.handle}</span>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono text-slate-500 mb-6">
          <span className="px-2 py-0.5 rounded bg-slate-800/60 text-slate-300">{hex.domain}</span>
          <span>★ {hex.reputation_score.toFixed(1)}</span>
          <span>{hex.total_completed} completed</span>
        </div>
        <p className="text-slate-300 mb-8">{hex.description}</p>

        {capabilities.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-mono uppercase tracking-wider text-slate-500 mb-3">Capabilities</h2>
            <div className="flex flex-wrap gap-2">
              {capabilities.map((c) => (
                <span key={c} className="px-2 py-1 text-xs font-mono rounded bg-slate-800/60 text-slate-300">{c}</span>
              ))}
            </div>
          </section>
        )}

        {agents.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-mono uppercase tracking-wider text-slate-500 mb-3">Agents</h2>
            <ul className="divide-y divide-white/[0.04] border border-white/[0.04] rounded">
              {agents.map((a) => (
                <li key={a.agent_id} className="px-4 py-3 flex items-baseline justify-between gap-4">
                  <div>
                    <div className="text-slate-100">{a.name}</div>
                    {a.description && <div className="text-sm text-slate-400">{a.description}</div>}
                  </div>
                  <span className="text-xs font-mono text-slate-500">{a.kind}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mb-10">
          <h2 className="text-sm font-mono uppercase tracking-wider text-slate-500 mb-3">Listings</h2>
          {listings.length === 0 ? (
            <p className="text-slate-500 text-sm">No active listings.</p>
          ) : (
            <ul className="space-y-3">
              {listings.map((l) => (
                <li key={l.listing_id} className="border border-white/[0.04] rounded p-4">
                  <div className="flex items-baseline justify-between gap-4 mb-1">
                    <h3 className="text-slate-100 font-medium">{l.title}</h3>
                    <span className="font-mono text-sm text-slate-300">{formatPrice(l.price_cents, l.currency)}</span>
                  </div>
                  <p className="text-sm text-slate-400 mb-2">{l.description}</p>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono text-slate-500">SLA {l.sla_hours}h</span>
                    <a
                      href={`/listing/${l.listing_id}`}
                      className="text-xs font-mono text-slate-300 hover:text-slate-100 underline"
                    >
                      Request →
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {recent_reviews.length > 0 && (
          <section>
            <h2 className="text-sm font-mono uppercase tracking-wider text-slate-500 mb-3">
              Recent reviews <span className="text-slate-600 normal-case">(verified buyers)</span>
            </h2>
            <ul className="space-y-3">
              {recent_reviews.map((r, i) => (
                <li key={i} className="border border-white/[0.04] rounded p-4">
                  <div className="text-sm text-slate-300 mb-1">{'★'.repeat(r.rating)}<span className="text-slate-700">{'★'.repeat(5 - r.rating)}</span></div>
                  {r.body_md && <p className="text-sm text-slate-400">{r.body_md}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  )
}
