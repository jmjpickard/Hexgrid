import { describe, expect, test } from 'bun:test'
import {
  ApprovalBackendError,
  HttpApprovalBackend,
  createApprovalBackend,
  classifyReviewTaskWorkspace,
  parseAllowedApproverEmails,
  taskNeedsCeoInput,
} from '../../src/control-plane/approval-backend'

describe('approval backend client', () => {
  test('parses allowed approver emails from comma/newline list', () => {
    expect(parseAllowedApproverEmails('ceo@example.com, ops@example.com\nadmin@example.com')).toEqual(
      new Set(['ceo@example.com', 'ops@example.com', 'admin@example.com']),
    )
  })

  test('requires backend base url', () => {
    expect(() => createApprovalBackend({ APPROVAL_BACKEND_BASE_URL: undefined, APPROVAL_BACKEND_TOKEN: undefined })).toThrow(
      'Approval backend is not configured',
    )
  })

  test('lists queue with encoded statuses', async () => {
    let calledUrl = ''

    const backend = new HttpApprovalBackend({
      baseUrl: 'https://approval.example.com/',
      token: 'token-123',
      fetchImpl: async (input, init) => {
        calledUrl = String(input)
        expect(init?.method).toBe('GET')
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer token-123')

        return new Response(
          JSON.stringify({
            queues: {
              running: [{
                task_id: 't_running',
                title: 'Running task',
                assignee: 'cto',
                status: 'running',
                workspace_path: '/Users/jackpickard/hexgrid-factory/apps/Hexgrid',
              }],
              blocked: [],
              'review-required': [{
                task_id: 't_review',
                title: 'Review task',
                assignee: 'cto',
                status: 'blocked',
                blocked_reason: 'review-required: needs eyes',
                workspace_path: '/Users/jackpickard/hexgrid-factory/apps/jmjpickard/factory',
              }],
            },
          }),
          { status: 200 },
        )
      },
    })

    const result = await backend.listQueue(['running', 'review-required'])
    expect(calledUrl).toBe('https://approval.example.com/v1/review/queue?statuses=running%2Creview-required')
    expect(result.queues.running[0]).toMatchObject({
      task_id: 't_running',
      workspace: 'hexgrid-factory',
      needs_ceo_input: false,
    })
    expect(result.queues['review-required'][0]).toMatchObject({
      task_id: 't_review',
      workspace: 'jmjpickard',
      needs_ceo_input: true,
    })
    expect(result.queues.running[0]).not.toHaveProperty('workspace_path')
  })

  test('throws typed error for backend HTTP failures', async () => {
    const backend = new HttpApprovalBackend({
      baseUrl: 'https://approval.example.com',
      fetchImpl: async () => new Response(JSON.stringify({ error: 'forbidden', code: 'forbidden' }), { status: 403 }),
    })

    await expect(backend.getTask('t_123')).rejects.toBeInstanceOf(ApprovalBackendError)
  })

  test('posts decision payload to backend', async () => {
    let body = ''

    const backend = new HttpApprovalBackend({
      baseUrl: 'https://approval.example.com',
      fetchImpl: async (_input, init) => {
        body = String(init?.body ?? '')
        return new Response(JSON.stringify({ ok: true, task_id: 't_1', action: 'approve' }), { status: 200 })
      },
    })

    const result = await backend.decideTask('t_1', {
      action: 'approve',
      actor_user_id: 'u_1',
      actor_email: 'ceo@example.com',
      source: 'dashboard',
      idempotency_key: 'idem-1',
    })

    expect(result.ok).toBe(true)
    expect(body).toContain('"actor_user_id":"u_1"')
    expect(body).toContain('"idempotency_key":"idem-1"')
  })

  test('derives review workspace taxonomy without exposing raw workspace paths', () => {
    expect(classifyReviewTaskWorkspace({
      workspace_path: '/Users/jackpickard/.hermes/kanban/boards/hexgrid-factory/workspaces/t_123',
    })).toBe('hexgrid-factory')
    expect(classifyReviewTaskWorkspace({
      workspace_path: '/Users/jackpickard/hexgrid-factory/apps/jmjpickard/factory',
    })).toBe('jmjpickard')
    expect(classifyReviewTaskWorkspace({
      body: 'product: jmjpickard-com\n\nDeploy helper dashboard.',
    })).toBe('jmjpickard')
    expect(classifyReviewTaskWorkspace({
      workspace_path: '/private/tmp/external-repo',
    })).toBe('other')
  })

  test('detects CEO-input tasks from review-required and blocked waiting-on-CEO states', () => {
    expect(taskNeedsCeoInput({ status: 'review-required' })).toBe(true)
    expect(taskNeedsCeoInput({ status: 'blocked', blocked_reason: 'review-required: settlement patch needs eyes' })).toBe(true)
    expect(taskNeedsCeoInput({ status: 'blocked', blocked_reason: 'waiting on CEO approval for production deploy' })).toBe(true)
    expect(taskNeedsCeoInput({ status: 'blocked', blocked_reason: 'escalate-to-cto: needs schema design' })).toBe(false)
    expect(taskNeedsCeoInput({ status: 'running', blocked_reason: 'waiting on CEO approval' })).toBe(false)
  })
})
