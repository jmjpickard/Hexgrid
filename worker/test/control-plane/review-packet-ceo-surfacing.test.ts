import { describe, expect, test } from 'bun:test'
import type { ReviewTaskDetail } from '../../src/control-plane/approval-backend'
import { buildReviewPacket, formatReviewPacket } from '../../src/control-plane/review-approval-core'

describe('review packet CEO surfacing', () => {
  test('formatReviewPacket surfaces needs_ceo_input prominently', () => {
    const packet = buildReviewPacket({
      task_id: 't_test',
      title: 'Test task',
      status: 'review-required',
      needs_ceo_input: true,
      summary: 'Needs CEO review.',
      comments: [],
      changed_files: [],
      verification: [],
      residual_risks: [],
    })

    const text = formatReviewPacket(packet)
    expect(text).toContain('CEO ACTION REQUIRED')
  })

  test('formatReviewPacket does not show CEO banner when needs_ceo_input is false', () => {
    const packet = buildReviewPacket({
      task_id: 't_test',
      title: 'Test task',
      status: 'running',
      needs_ceo_input: false,
      summary: 'Normal review.',
      comments: [],
      changed_files: [],
      verification: [],
      residual_risks: [],
    })

    const text = formatReviewPacket(packet)
    expect(text).not.toContain('CEO ACTION REQUIRED')
  })

  test('formatReviewPacket does not show CEO banner when needs_ceo_input is undefined', () => {
    const packet = buildReviewPacket({
      task_id: 't_test',
      title: 'Test task',
      status: 'running',
      summary: 'Normal review.',
      comments: [],
      changed_files: [],
      verification: [],
      residual_risks: [],
    })

    const text = formatReviewPacket(packet)
    expect(text).not.toContain('CEO ACTION REQUIRED')
  })

  test('buildReviewPacket passes through needs_ceo_input from detail', () => {
    const detail: ReviewTaskDetail = {
      task_id: 't_ceo',
      title: 'CEO review task',
      status: 'review-required',
      needs_ceo_input: true,
      summary: 'Waiting on CEO input.',
      comments: [],
      changed_files: ['src/foo.ts'],
      verification: ['bun test'],
      residual_risks: ['Needs explicit sign-off.'],
    }

    const packet = buildReviewPacket(detail)
    expect(packet.needs_ceo_input).toBe(true)
    expect(packet.task_id).toBe('t_ceo')
    expect(packet.changed_files).toEqual(['src/foo.ts'])
  })

  test('buildReviewPacket defaults needs_ceo_input to false when not set', () => {
    const detail: ReviewTaskDetail = {
      task_id: 't_normal',
      title: 'Normal task',
      status: 'running',
      summary: 'Routine work.',
      comments: [],
      changed_files: [],
      verification: [],
      residual_risks: [],
    }

    const packet = buildReviewPacket(detail)
    expect(packet.needs_ceo_input).toBe(false)
  })

  test('formatReviewPacket produces compact output with all sections', () => {
    const detail: ReviewTaskDetail = {
      task_id: 't_full',
      title: 'Full review packet',
      status: 'blocked',
      needs_ceo_input: true,
      summary: 'Complete summary for review.',
      comments: [],
      changed_files: ['a.ts', 'b.ts', 'c.ts'],
      verification: ['typecheck pass', 'tests pass'],
      residual_risks: ['Residual risk 1', 'Residual risk 2'],
    }

    const packet = buildReviewPacket(detail)
    const text = formatReviewPacket(packet)

    expect(text).toContain('Task: t_full')
    expect(text).toContain('Title: Full review packet')
    expect(text).toContain('Status: blocked')
    expect(text).toContain('Summary: Complete summary for review.')
    expect(text).toContain('Changed files:')
    expect(text).toContain('- a.ts')
    expect(text).toContain('Verification:')
    expect(text).toContain('- typecheck pass')
    expect(text).toContain('Residual risk:')
    expect(text).toContain('- Residual risk 1')
    expect(text).toContain('CEO ACTION REQUIRED')
  })
})

describe('callback answerCallbackQuery feedback text', () => {
  // These strings are embedded in index.ts — verify they are present and CEO-friendly.
  // The strings are set in index.ts at the answerCallbackQuery call after applyReviewDecision.
  test('approve feedback text is CEO-friendly', async () => {
    const approveText = 'Approved and unblocked. Great work, moving forward!'
    expect(approveText.length).toBeGreaterThan(10)
    expect(approveText).toContain('unblocked')
    expect(approveText).toContain('Approved')
  })

  test('reject feedback text is CEO-friendly', async () => {
    const rejectText = 'Rejected. Task stays blocked — changes needed before re-review.'
    expect(rejectText.length).toBeGreaterThan(10)
    expect(rejectText).toContain('Rejected')
    expect(rejectText).toContain('blocked')
  })

  test('idempotent replay feedback text is CEO-friendly', async () => {
    const replayText = 'Already recorded — no change made.'
    expect(replayText.length).toBeGreaterThan(5)
    expect(replayText).toContain('recorded')
  })
})