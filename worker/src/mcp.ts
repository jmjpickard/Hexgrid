// HexGrid — MCP Server (Orchestration Platform)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { AccountAuthContext, Env } from './lib/types'
import {
  connectSession, connectSessionSchema,
  heartbeat, heartbeatSchema,
  listSessions, listSessionsSchema,
  disconnect, disconnectSchema,
  writeKnowledge, writeKnowledgeSchema,
  searchKnowledge, searchKnowledgeSchema,
  askAgent, askAgentSchema,
  askByCapability, askByCapabilitySchema,
  checkMessages, checkMessagesSchema,
  respond, respondSchema,
  getResponse, getResponseSchema,
  searchListings, searchListingsSchema,
  getHex, getHexSchema,
  createRequest, createRequestSchema,
  completeRequest, completeRequestSchema,
  readInbox, readInboxSchema,
} from './tools'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(err: unknown): ToolResult {
  return { content: [{ type: 'text', text: `Error: ${errorMessage(err)}` }], isError: true }
}

export function createMcpServer(env: Env, account: AccountAuthContext): McpServer {
  const server = new McpServer({
    name: 'HexGrid',
    version: '0.2.0',
    description: 'Multi-agent orchestration platform. Connect your agents, share knowledge, coordinate work.',
  })

  // ── connect_session ─────────────────────────────────────────────────────────
  server.tool(
    'connect_session',
    'Connect this agent session to HexGrid. Call once on startup. Returns your session ID and a list of other active sessions on your account.',
    connectSessionSchema.shape,
    async (input) => {
      try {
        const parsed = connectSessionSchema.parse(input)
        return ok(await connectSession(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── heartbeat ───────────────────────────────────────────────────────────────
  server.tool(
    'heartbeat',
    'Send a heartbeat to keep this session alive. Call every 5 minutes. Returns count of pending messages.',
    heartbeatSchema.shape,
    async (input) => {
      try {
        const parsed = heartbeatSchema.parse(input)
        return ok(await heartbeat(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── list_sessions ───────────────────────────────────────────────────────────
  server.tool(
    'list_sessions',
    'List all active agent sessions on your account. See which other agents are currently connected.',
    listSessionsSchema.shape,
    async () => {
      try {
        return ok(await listSessions(env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── disconnect ──────────────────────────────────────────────────────────────
  server.tool(
    'disconnect',
    'Disconnect this agent session from HexGrid. Call when shutting down.',
    disconnectSchema.shape,
    async (input) => {
      try {
        const parsed = disconnectSchema.parse(input)
        return ok(await disconnect(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── write_knowledge ─────────────────────────────────────────────────────────
  server.tool(
    'write_knowledge',
    'Write a knowledge note to the shared store. Notes can be repo-scoped and include kind, status, confidence, freshness, and source refs. Use this to share reusable insights about your repo, architecture decisions, or useful context.',
    writeKnowledgeSchema.shape,
    async (input) => {
      try {
        const parsed = writeKnowledgeSchema.parse(input)
        return ok(await writeKnowledge(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── search_knowledge ────────────────────────────────────────────────────────
  server.tool(
    'search_knowledge',
    'Search the shared knowledge store. Find repo-scoped notes written by any session on your account. Filter by query text, tags, repo_key, kind, or status.',
    searchKnowledgeSchema.shape,
    async (input) => {
      try {
        const parsed = searchKnowledgeSchema.parse(input)
        return ok(await searchKnowledge(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── ask_agent ───────────────────────────────────────────────────────────────
  server.tool(
    'ask_agent',
    'Send a question to another active session. The target agent will see it when they call check_messages. Returns a message_id you can use with get_response to check for the answer.',
    askAgentSchema.shape,
    async (input) => {
      try {
        const parsed = askAgentSchema.parse(input)
        return ok(await askAgent(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── ask_by_capability ──────────────────────────────────────────────────────
  server.tool(
    'ask_by_capability',
    'Ask a question targeting a capability (e.g. "repo:api-service"). First checks knowledge for an instant answer, then routes to live sessions with that capability. Returns either a knowledge hit or routed message IDs.',
    askByCapabilitySchema.shape,
    async (input) => {
      try {
        const parsed = askByCapabilitySchema.parse(input)
        return ok(await askByCapability(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── check_messages ──────────────────────────────────────────────────────────
  server.tool(
    'check_messages',
    'Check for pending questions addressed to this session. Call periodically or when another session may need help.',
    checkMessagesSchema.shape,
    async (input) => {
      try {
        const parsed = checkMessagesSchema.parse(input)
        return ok(await checkMessages(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── respond ─────────────────────────────────────────────────────────────────
  server.tool(
    'respond',
    'Answer a pending question. The asking agent will see your response when they call get_response.',
    respondSchema.shape,
    async (input) => {
      try {
        const parsed = respondSchema.parse(input)
        return ok(await respond(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── get_response ────────────────────────────────────────────────────────────
  server.tool(
    'get_response',
    'Check if a question you asked has been answered. Returns the answer if available, or the current status (pending/expired).',
    getResponseSchema.shape,
    async (input) => {
      try {
        const parsed = getResponseSchema.parse(input)
        return ok(await getResponse(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ─── MARKETPLACE TOOLS ────────────────────────────────────────────────────
  // Public marketplace verbs. search_listings and get_hex are read-only over
  // public data; create_request, complete_request, and read_inbox require the
  // caller's account context.

  // ── search_listings ─────────────────────────────────────────────────────────
  server.tool(
    'search_listings',
    'Search public marketplace listings. Filter by free-text query, domain (e.g. "weddings", "legal", "coding"), and max price (in cents). Returns up to 50 results ordered by seller reputation.',
    searchListingsSchema.shape,
    async (input) => {
      try {
        const parsed = searchListingsSchema.parse(input)
        return ok(await searchListings(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── get_hex ─────────────────────────────────────────────────────────────────
  server.tool(
    'get_hex',
    'Fetch a public hex storefront by handle. Returns the hex profile, its agents, active listings, and recent verified-buyer reviews.',
    getHexSchema.shape,
    async (input) => {
      try {
        const parsed = getHexSchema.parse(input)
        return ok(await getHex(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── create_request ──────────────────────────────────────────────────────────
  server.tool(
    'create_request',
    'Create a service request against a listing. Authorises a Stripe PaymentIntent (manual capture) on the buyer\'s payment method; funds release on completion. Returns the request id plus the PaymentIntent client_secret to confirm payment.',
    createRequestSchema.shape,
    async (input) => {
      try {
        const parsed = createRequestSchema.parse(input)
        return ok(await createRequest(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── complete_request ────────────────────────────────────────────────────────
  server.tool(
    'complete_request',
    'Mark a service request complete (seller side). Captures the held PaymentIntent and releases funds to the seller\'s Connect account, less the platform fee.',
    completeRequestSchema.shape,
    async (input) => {
      try {
        const parsed = completeRequestSchema.parse(input)
        return ok(await completeRequest(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  // ── read_inbox ──────────────────────────────────────────────────────────────
  server.tool(
    'read_inbox',
    'List the caller\'s service requests in either buyer or seller role. Filter by status. Returns up to 100 most recent.',
    readInboxSchema.shape,
    async (input) => {
      try {
        const parsed = readInboxSchema.parse(input)
        return ok(await readInbox(parsed, env, account))
      } catch (err) { return fail(err) }
    },
  )

  return server
}
