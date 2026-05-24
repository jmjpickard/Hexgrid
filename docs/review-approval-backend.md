# Review dashboard + approval backend integration

This document describes the Phase 1.2 HITL review integration shipped in the Hexgrid worker/web apps.

## Scope

- Queue views for `running`, `blocked`, and `review-required` tasks.
- Task detail packet fetch for reviewer context.
- Approve/reject/change-request actions from dashboard and Telegram callback flow.
- Basic access control for decision actions.
- Durable local audit trail for every decision.
- Idempotent decision handling for duplicate dashboard submissions and duplicate Telegram taps.
- Shared D1 decision state (`pending`, `allowed`, `rejected`) consumed by both dashboard and Telegram paths.

No production deploy is performed by this change set.

## Worker environment configuration

Required to enable review APIs:

- `APPROVAL_BACKEND_BASE_URL` (required): base URL for upstream approval backend.
  - Example: `https://approval-backend.internal`
- `APPROVAL_BACKEND_TOKEN` (optional): bearer token sent as `Authorization: Bearer [REDACTED]`

Decision access control:

- `APPROVAL_ALLOWED_EMAILS` (recommended): comma/newline/space separated allowlist.
  - If empty in `ENVIRONMENT=production`, dashboard decision endpoint returns 503 to prevent open approvals.

Telegram control-plane config:

- `TELEGRAM_BOT_TOKEN` (required for Telegram dispatch/webhook).
- `TELEGRAM_WEBHOOK_SECRET` (required): validated against `X-Telegram-Bot-Api-Secret-Token`.
- `TELEGRAM_CALLBACK_SIGNING_SECRET` (required): HMAC signs callback payloads (`hgr1` format).
- `TELEGRAM_ALLOWED_USERS` (required): comma/newline/space list of Telegram numeric user IDs allowed to decide.
- `TELEGRAM_REVIEW_CHAT_ID` (optional): default chat target when dispatch payload omits `chat_id`.
- `CONTROL_PLANE_API_TOKEN` (optional): allows non-session automation to call dispatch route via
  - `X-Control-Plane-Token: <token>` or `Authorization: Bearer [REDACTED]`

## Review API surface (worker)

Read routes (authenticated session required):

- `GET /api/review/queue?statuses=running,blocked,review-required`
  - Each queue item includes normalized `workspace` taxonomy (`hexgrid-factory` | `jmjpickard` | `other`) without exposing raw workspace paths.
  - Each queue item includes `needs_ceo_input`, true for `review-required` tasks and blocked tasks whose reason indicates CEO approval/review is awaited.
- `GET /api/review/tasks/:task_id`
  - Task details include the same normalized `workspace`, `review_required`, and `needs_ceo_input` fields for dashboard/Telegram consumers.
- `GET /api/review/tasks/:task_id/decisions`

Dashboard decision route (authenticated + approver allowlist gate, or trusted factory proxy token + explicit actor fields):

- `POST /api/review/tasks/:task_id/decision`
  - Session dashboard body:
    - `action`: `approve` | `reject` | `change-request`
    - `reason` (required for `reject` and `change-request`)
    - `idempotency_key` (optional; generated if omitted)
  - Trusted `factory.jmjpickard.com` proxy body, accepted only with `X-Control-Plane-Token` / bearer `CONTROL_PLANE_API_TOKEN`:
    - `action`, `reason`, and `idempotency_key` as above
    - `actor_user_id` (required)
    - `actor_email` (required; checked against `APPROVAL_ALLOWED_EMAILS`)
    - `source`: `dashboard`
    - `audit_context` (optional; e.g. `{ "surface": "factory.jmjpickard.com" }`)
  - Response includes both:
    - `action` (canonical action, may be `change-request`)
    - `upstream_action` (current backend contract: `approve` | `reject`)
    - `state` (`allowed` for approvals, `rejected` for reject/change-request)
    - `kanban_semantics` (shared comment + unblock/block plan, headed by `approval_decision_v1`)

Shared decision semantics:

- Both dashboard and Telegram call the same `applyReviewDecision` service and `ReviewDecisionStore`.
- `approve` maps to upstream `approve`, writes an `approval_decision_v1` audit/comment payload, and carries `kanban_action: "unblock"`.
- `reject` maps to upstream `reject`, preserves the reviewer reason, and carries `kanban_action: "block"`.
- `change-request` maps to upstream `reject` for the current backend contract, but the canonical `change-request` action remains in audit payloads, terminal state, API responses, and the `approval_decision_v1` kanban comment.
- Idempotent replays from either the audit table or terminal state return the same shared `kanban_semantics` surface so duplicate Telegram taps and duplicate dashboard submissions do not lose comment/unblock/block context.

Telegram review routes:

- `POST /api/review/telegram/dispatch`
  - Auth: session approver OR control-plane token.
  - Body:
    - `task_id` (required)
    - `chat_id` (optional; defaults to `TELEGRAM_REVIEW_CHAT_ID`)
  - Behavior:
    - fetches compact review packet (summary / changed files / verification / residual risk)
    - sends Telegram message with inline `Approve ✅` / `Reject ❌` callbacks
- `POST /api/review/telegram/webhook`
  - Auth: Telegram webhook secret header.
  - Behavior:
    - validates signer (`TELEGRAM_CALLBACK_SIGNING_SECRET`)
    - checks `TELEGRAM_ALLOWED_USERS`
    - resolves idempotency key from callback payload hash
    - submits decision to shared approval backend
    - writes local audit row in `approval_decisions`
  - updates shared terminal state in `approval_decision_states`

## Decision idempotency

Dashboard idempotency key resolution order:

1. `body.idempotency_key`
2. `Idempotency-Key` request header
3. server-generated UUID

Telegram idempotency:

- key: `telegram:<sha256(callback_data)[0:24]>`
- if `(task_id, idempotency_key)` already exists in local audit table:
  - worker returns replay response
  - no second upstream decision call
  - duplicate Telegram taps stay safe
- if a different interface later submits a different idempotency key after the task reaches `allowed`/`rejected`:
  - worker replays the terminal row from `approval_decision_states`
  - no second upstream decision call
  - the first terminal decision remains authoritative

## Decision state + audit persistence (D1)

Tables:

- `approval_decision_states`
  - primary key: `task_id`
  - stores the shared source of truth for current review state: `pending`, `allowed`, or `rejected`
  - persists actor, time, task, decision, reason, source, and idempotency key for the terminal transition
  - initialized idempotently when a dashboard task detail/audit route is opened or a Telegram review packet is dispatched
- `approval_decisions`
  - primary key: `decision_id`
  - unique: `(task_id, idempotency_key)`
  - stores actor, action, reason, source, serialized upstream result, created timestamp

Telegram-specific audit payload stores callback metadata (`callback_query_id`, `callback_payload_hash`, Telegram user info) inside `upstream_result_json`.

Files:

- `worker/src/db/schema.sql`
- `worker/src/db/migration-005-approval-decisions.sql`
- query helpers in `worker/src/db/queries.ts`

## End-to-end demo (review-required task)

1) Dispatch a real review-required task to Telegram:

`curl -X POST "$WORKER_URL/api/review/telegram/dispatch" \
  -H "Content-Type: application/json" \
  -H "X-Control-Plane-Token: $CONTROL_PLANE_API_TOKEN" \
  -d '{"task_id":"t_<review_required_task_id>"}'`

2) Tap `Approve ✅` or `Reject ❌` in Telegram.

3) Verify decision landed and is auditable:

`curl "$WORKER_URL/api/review/tasks/t_<review_required_task_id>/decisions" \
  -H "Cookie: hg_session=<session_cookie>"`

Expected:

- `decision_source` = `telegram`
- `idempotency_key` prefixed with `telegram:`
- actor fields mapped to Telegram identity
- upstream payload includes callback metadata

4) Duplicate-tap check: tap the same button again.

Expected:

- webhook returns idempotent replay
- no duplicate state transition upstream
- no duplicate local audit row for same `(task_id, idempotency_key)`

## Local verification commands

Run from `/apps/Hexgrid`:

- `npm --workspace worker run typecheck`
- `npm --workspace worker run test:control-plane`
- `npm --workspace web run typecheck`
- `npm --workspace web run build`
