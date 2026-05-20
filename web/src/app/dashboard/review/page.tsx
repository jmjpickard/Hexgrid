'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchMe,
  fetchReviewQueue,
  fetchReviewTask,
  fetchReviewTaskDecisionHistory,
  submitReviewDecision,
  type ReviewDecisionAuditEntry,
  type ReviewDecisionState,
  type ReviewQueueResponse,
  type ReviewTaskDetail,
} from '@/lib/api'

const QUEUE_STATUS_ORDER = ['running', 'blocked', 'review-required'] as const

type QueueStatus = (typeof QUEUE_STATUS_ORDER)[number]

function summarizeTask(item: {
  status?: string
  blocked_reason?: string | null
  review_required?: boolean
}) {
  if (item.review_required) return 'review-required'
  if (item.status === 'blocked' && item.blocked_reason) return item.blocked_reason
  return item.status ?? 'unknown'
}

function formatDecisionTimestamp(value: number): string {
  const millis = value < 10_000_000_000 ? value * 1000 : value
  return new Date(millis).toISOString()
}

export default function ReviewDashboardPage() {
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [decisionError, setDecisionError] = useState<string | null>(null)
  const [decisionNotice, setDecisionNotice] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')

  const [user, setUser] = useState<{ user_id: string; email: string } | null>(null)
  const [queue, setQueue] = useState<ReviewQueueResponse | null>(null)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedTask, setSelectedTask] = useState<ReviewTaskDetail | null>(null)
  const [taskDecisionState, setTaskDecisionState] = useState<ReviewDecisionState | null>(null)
  const [taskDecisions, setTaskDecisions] = useState<ReviewDecisionAuditEntry[]>([])

  const allTaskIds = useMemo(() => {
    if (!queue) return []
    return QUEUE_STATUS_ORDER.flatMap(status => queue.queues[status].map(task => task.task_id))
  }, [queue])

  const loadQueue = useCallback(async () => {
    setRefreshing(true)
    setError(null)
    try {
      const nextQueue = await fetchReviewQueue()
      setQueue(nextQueue)
      if (nextQueue) {
        const preferred = nextQueue.queues['review-required'][0]?.task_id
          ?? nextQueue.queues.blocked[0]?.task_id
          ?? nextQueue.queues.running[0]?.task_id
        setSelectedTaskId(current => current ?? preferred ?? null)
      }
    } catch {
      setError('Failed to load review queue')
    } finally {
      setRefreshing(false)
    }
  }, [])

  const loadSelectedTask = useCallback(async (taskId: string | null) => {
    if (!taskId) {
      setSelectedTask(null)
      setTaskDecisionState(null)
      setTaskDecisions([])
      return
    }

    setError(null)
    try {
      const [task, decisions] = await Promise.all([
        fetchReviewTask(taskId),
        fetchReviewTaskDecisionHistory(taskId),
      ])
      setSelectedTask(task)
      setTaskDecisionState(decisions.state ?? task?.review_decision_state ?? null)
      setTaskDecisions(decisions.decisions)
    } catch {
      setError(`Failed to load task ${taskId}`)
    }
  }, [])

  useEffect(() => {
    Promise.all([fetchMe(), fetchReviewQueue()])
      .then(([me, nextQueue]) => {
        setUser(me)
        setQueue(nextQueue)
        if (nextQueue) {
          const preferred = nextQueue.queues['review-required'][0]?.task_id
            ?? nextQueue.queues.blocked[0]?.task_id
            ?? nextQueue.queues.running[0]?.task_id
          setSelectedTaskId(preferred ?? null)
        }
      })
      .catch(() => {
        setError('Failed to initialize review dashboard')
      })
      .finally(() => {
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    loadSelectedTask(selectedTaskId)
  }, [loadSelectedTask, selectedTaskId])

  useEffect(() => {
    if (!queue || !selectedTaskId) return
    if (!allTaskIds.includes(selectedTaskId)) {
      const fallback = queue.queues['review-required'][0]?.task_id
        ?? queue.queues.blocked[0]?.task_id
        ?? queue.queues.running[0]?.task_id
      setSelectedTaskId(fallback ?? null)
    }
  }, [allTaskIds, queue, selectedTaskId])

  async function handleDecision(action: 'approve' | 'reject') {
    if (!selectedTaskId) return

    const reason = rejectReason.trim()
    if (action === 'reject' && reason.length === 0) {
      setDecisionError('Reject requires a reason')
      return
    }

    setSubmitting(true)
    setDecisionError(null)
    setDecisionNotice(null)

    try {
      const result = await submitReviewDecision(selectedTaskId, {
        action,
        reason: action === 'reject' ? reason : undefined,
        source: 'dashboard',
      })
      setDecisionNotice(
        result.idempotent_replay
          ? `Decision already recorded (${result.decision_id}; state: ${result.state})`
          : `${result.action} recorded (${result.decision_id}; state: ${result.state})`,
      )
      setRejectReason('')
      await loadQueue()
      await loadSelectedTask(selectedTaskId)
    } catch (err) {
      const message = err instanceof Error ? err.message : `Failed to ${action}`
      setDecisionError(message)
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center" style={{ background: '#060a13' }}>
        <p className="text-slate-500 text-xs font-mono tracking-wider">LOADING REVIEW QUEUE</p>
      </div>
    )
  }

  if (!user) {
    return (
      <div className="h-screen flex items-center justify-center" style={{ background: '#060a13' }}>
        <div className="text-center space-y-4">
          <p className="text-slate-400 text-sm font-mono">Sign in to access review queue</p>
          <a
            href="/"
            className="text-xs font-mono font-medium text-slate-900 bg-slate-300 hover:bg-white px-4 py-2 transition-colors"
          >
            go to login
          </a>
        </div>
      </div>
    )
  }

  return (
    <main className="h-screen flex flex-col" style={{ background: '#060a13' }}>
      <header className="flex-shrink-0 h-12 px-4 flex items-center justify-between border-b border-white/[0.04]">
        <div className="flex items-center gap-2">
          <svg width="18" height="20" viewBox="0 0 18 20" fill="none" className="text-slate-400">
            <path d="M9 0L17.66 4.5V13.5L9 18L0.34 13.5V4.5L9 0Z" fill="currentColor" fillOpacity="0.5" stroke="currentColor" strokeWidth="0.5"/>
          </svg>
          <span className="font-mono text-sm font-semibold text-slate-300 tracking-tight">HEXGRID</span>
          <span className="text-slate-700 text-xs font-mono hidden sm:block ml-2">review queue</span>
        </div>
        <div className="flex items-center gap-3">
          <a href="/dashboard" className="text-xs font-mono text-slate-500 hover:text-slate-300">dashboard</a>
          <button
            onClick={loadQueue}
            disabled={refreshing}
            className="text-xs font-mono px-2 py-1 text-slate-900 bg-slate-300 hover:bg-white disabled:opacity-50"
          >
            {refreshing ? 'refreshing...' : 'refresh'}
          </button>
          <span className="text-xs font-mono text-slate-600">{user.email}</span>
        </div>
      </header>

      {error && (
        <div className="flex-shrink-0 px-4 py-2 border-b border-red-500/20 bg-red-900/10 text-xs font-mono text-red-300">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 grid grid-cols-[420px_1fr]">
        <aside className="border-r border-white/[0.04] overflow-y-auto p-4 space-y-4">
          {QUEUE_STATUS_ORDER.map(status => (
            <section key={status} className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] tracking-widest uppercase text-slate-500 font-mono">{status}</h2>
                <span className="text-[10px] text-slate-700 font-mono">{queue?.queues[status].length ?? 0}</span>
              </div>
              <div className="space-y-1">
                {(queue?.queues[status] ?? []).map(item => {
                  const isSelected = item.task_id === selectedTaskId
                  return (
                    <button
                      key={item.task_id}
                      onClick={() => {
                        setSelectedTaskId(item.task_id)
                        setDecisionNotice(null)
                        setDecisionError(null)
                      }}
                      className={`w-full text-left px-3 py-2 border transition-colors ${
                        isSelected
                          ? 'border-slate-400 bg-white/[0.06]'
                          : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="text-xs text-slate-200 font-mono truncate">{item.title || item.task_id}</div>
                      <div className="mt-1 text-[10px] text-slate-500 font-mono truncate">{item.task_id}</div>
                      <div className="mt-1 text-[10px] text-slate-600 font-mono truncate">{summarizeTask(item)}</div>
                      {item.assignee && (
                        <div className="mt-1 text-[10px] text-slate-700 font-mono truncate">assignee: {item.assignee}</div>
                      )}
                    </button>
                  )
                })}
                {(queue?.queues[status].length ?? 0) === 0 && (
                  <div className="px-3 py-2 border border-white/[0.04] text-[10px] font-mono text-slate-700">empty</div>
                )}
              </div>
            </section>
          ))}
        </aside>

        <section className="min-h-0 overflow-y-auto p-4">
          {!selectedTaskId && (
            <div className="h-full flex items-center justify-center text-slate-600 text-xs font-mono">
              No tasks in review queue.
            </div>
          )}

          {selectedTaskId && (
            <div className="space-y-4">
              <div className="border border-white/[0.06] bg-white/[0.02] p-4 space-y-2">
                <div className="text-[10px] text-slate-600 font-mono">TASK</div>
                <h1 className="text-sm font-mono text-slate-200">{selectedTask?.title ?? selectedTaskId}</h1>
                <div className="text-[11px] text-slate-500 font-mono">{selectedTaskId}</div>
                <div className="text-xs text-slate-400 font-mono">status: {selectedTask?.status ?? 'unknown'}</div>
                <div className="text-xs text-slate-400 font-mono">review decision: {taskDecisionState?.state ?? selectedTask?.review_decision_state?.state ?? 'pending'}</div>
                {selectedTask?.summary && (
                  <p className="text-xs text-slate-400 whitespace-pre-wrap">{selectedTask.summary}</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="border border-white/[0.06] bg-white/[0.02] p-4 space-y-2">
                  <h2 className="text-[10px] text-slate-600 font-mono tracking-widest uppercase">comments</h2>
                  <div className="space-y-2 max-h-80 overflow-y-auto">
                    {(selectedTask?.comments ?? []).map((comment, index) => (
                      <div key={`${comment.created_at ?? index}-${index}`} className="border border-white/[0.05] p-2 bg-black/20">
                        <div className="text-[10px] text-slate-600 font-mono">{comment.author ?? 'unknown'} • {String(comment.created_at ?? '')}</div>
                        <div className="text-xs text-slate-300 whitespace-pre-wrap">{comment.body}</div>
                      </div>
                    ))}
                    {(selectedTask?.comments?.length ?? 0) === 0 && (
                      <div className="text-[11px] text-slate-700 font-mono">No comments</div>
                    )}
                  </div>
                </div>

                <div className="border border-white/[0.06] bg-white/[0.02] p-4 space-y-2">
                  <h2 className="text-[10px] text-slate-600 font-mono tracking-widest uppercase">decision audit</h2>
                  <div className="space-y-2 max-h-80 overflow-y-auto">
                    {taskDecisions.map(entry => (
                      <div key={entry.decision_id} className="border border-white/[0.05] p-2 bg-black/20">
                        <div className="text-[10px] text-slate-600 font-mono">{entry.action.toUpperCase()} • {entry.actor_email}</div>
                        <div className="text-[10px] text-slate-700 font-mono">{formatDecisionTimestamp(entry.created_at)} • {entry.decision_source}</div>
                        {entry.decision_reason && <div className="text-xs text-slate-300 mt-1">{entry.decision_reason}</div>}
                      </div>
                    ))}
                    {taskDecisions.length === 0 && (
                      <div className="text-[11px] text-slate-700 font-mono">No decisions recorded</div>
                    )}
                  </div>
                </div>
              </div>

              <div className="border border-white/[0.06] bg-white/[0.02] p-4 space-y-3">
                <h2 className="text-[10px] text-slate-600 font-mono tracking-widest uppercase">decision controls</h2>
                <textarea
                  value={rejectReason}
                  onChange={event => setRejectReason(event.target.value)}
                  rows={3}
                  placeholder="Reject reason (required for reject)."
                  className="w-full text-xs font-mono bg-black/30 border border-white/[0.08] text-slate-300 placeholder:text-slate-700 px-3 py-2 outline-none focus:border-slate-500"
                />
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleDecision('approve')}
                    disabled={submitting}
                    className="text-xs font-mono px-3 py-1.5 text-slate-900 bg-emerald-300 hover:bg-emerald-200 disabled:opacity-50"
                  >
                    {submitting ? 'submitting...' : 'approve'}
                  </button>
                  <button
                    onClick={() => handleDecision('reject')}
                    disabled={submitting}
                    className="text-xs font-mono px-3 py-1.5 text-slate-100 bg-red-700 hover:bg-red-600 disabled:opacity-50"
                  >
                    {submitting ? 'submitting...' : 'reject'}
                  </button>
                </div>
                {decisionError && <div className="text-xs text-red-300 font-mono">{decisionError}</div>}
                {decisionNotice && <div className="text-xs text-emerald-300 font-mono">{decisionNotice}</div>}
              </div>

              <div className="border border-white/[0.06] bg-white/[0.02] p-4 space-y-2">
                <h2 className="text-[10px] text-slate-600 font-mono tracking-widest uppercase">metadata snapshot</h2>
                <pre className="text-[11px] text-slate-400 whitespace-pre-wrap break-words">
                  {JSON.stringify(selectedTask?.metadata ?? selectedTask ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
