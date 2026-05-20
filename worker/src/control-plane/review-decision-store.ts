import {
  ensureApprovalDecisionPending,
  getApprovalDecisionByTaskAndIdempotency,
  getApprovalDecisionState,
  insertApprovalDecisionAudit,
  listApprovalDecisionsForTask,
  recordApprovalDecisionState,
} from '../db/queries'
import type { ApprovalDecisionAuditRow, ApprovalDecisionStateRow } from '../lib/types'
import type { ReviewDecisionAuditStore } from './review-approval-core'

export function createReviewAuditStore(db: D1Database): ReviewDecisionAuditStore {
  return {
    async getByTaskAndIdempotency(taskId: string, idempotencyKey: string): Promise<ApprovalDecisionAuditRow | null> {
      return await getApprovalDecisionByTaskAndIdempotency(db, taskId, idempotencyKey)
    },
    async getStateByTask(taskId: string): Promise<ApprovalDecisionStateRow | null> {
      return await getApprovalDecisionState(db, taskId)
    },
    async insert(row: ApprovalDecisionAuditRow): Promise<void> {
      await insertApprovalDecisionAudit(db, row)
    },
    async recordState(row: ApprovalDecisionStateRow): Promise<void> {
      await recordApprovalDecisionState(db, row)
    },
  }
}

export async function ensureReviewDecisionPending(
  db: D1Database,
  taskId: string,
  now = currentUnix(),
): Promise<ApprovalDecisionStateRow> {
  return await ensureApprovalDecisionPending(db, taskId, now)
}

export async function getReviewDecisionState(
  db: D1Database,
  taskId: string,
): Promise<ApprovalDecisionStateRow | null> {
  return await getApprovalDecisionState(db, taskId)
}

export async function listReviewDecisionAudit(
  db: D1Database,
  taskId: string,
  limit = 50,
): Promise<ApprovalDecisionAuditRow[]> {
  return await listApprovalDecisionsForTask(db, taskId, limit)
}

function currentUnix(): number {
  return Math.floor(Date.now() / 1000)
}
