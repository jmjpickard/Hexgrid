import { describe, expect, test } from 'bun:test'
import {
  assertStripeTestModeOnly,
  createSettlementIntentSchema,
  evaluateSettlementIntentPolicyGate,
  evaluateSettlementIntentReadiness,
  recordValidationSchema,
} from '../../src/settlement/service'

describe('settlement intent policy gates', () => {
  test('keeps non-validated contracts in pending policy state', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'awaiting_validation',
      controlPlaneApproved: false,
    })

    expect(gate.intent_status).toBe('awaiting_validation')
    expect(gate.policy_gate_status).toBe('pending')
    expect(gate.policy_gate_reason).toBe('awaiting_contract_validation')
    expect(gate.should_transition_contract_to_settlement_pending).toBe(false)
  })

  test('blocks ready-for-capture intents when control-plane approval is missing', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'ready_for_test_capture',
      controlPlaneApproved: false,
    })

    expect(gate.intent_status).toBe('policy_blocked')
    expect(gate.policy_gate_status).toBe('blocked')
    expect(gate.policy_gate_reason).toBe('control_plane_approval_required')
    expect(gate.should_transition_contract_to_settlement_pending).toBe(false)
  })

  test('blocks ready-for-capture intents without decision reference', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'ready_for_test_capture',
      controlPlaneApproved: true,
      decisionRef: '   ',
    })

    expect(gate.intent_status).toBe('policy_blocked')
    expect(gate.policy_gate_status).toBe('blocked')
    expect(gate.policy_gate_reason).toBe('missing_policy_gate_decision_ref')
    expect(gate.should_transition_contract_to_settlement_pending).toBe(false)
  })

  test('allows ready-for-capture intents with control-plane approval + decision ref', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'ready_for_test_capture',
      controlPlaneApproved: true,
      decisionRef: 'intent-approval-2026-05-17T17:45:00Z',
    })

    expect(gate.intent_status).toBe('ready_for_test_capture')
    expect(gate.policy_gate_status).toBe('allowed')
    expect(gate.policy_gate_reason).toBeNull()
    expect(gate.policy_gate_decision_ref).toBe('intent-approval-2026-05-17T17:45:00Z')
    expect(gate.should_transition_contract_to_settlement_pending).toBe(true)
  })

  test('normalizes non-boolean control-plane approval values to false', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'ready_for_test_capture',
      controlPlaneApproved: 'true' as unknown as boolean,
      decisionRef: 'intent-approval-2026-05-17T17:45:00Z',
    })

    expect(gate.intent_status).toBe('policy_blocked')
    expect(gate.policy_gate_status).toBe('blocked')
    expect(gate.policy_gate_reason).toBe('control_plane_approval_required')
    expect(gate.policy_gate_decision_ref).toBeNull()
    expect(gate.should_transition_contract_to_settlement_pending).toBe(false)
  })

  test('normalizes approved decision references before storing policy state', () => {
    const gate = evaluateSettlementIntentPolicyGate({
      intentStatus: 'ready_for_test_capture',
      controlPlaneApproved: true,
      decisionRef: '  intent-approval-trimmed  ',
    })

    expect(gate.intent_status).toBe('ready_for_test_capture')
    expect(gate.policy_gate_status).toBe('allowed')
    expect(gate.policy_gate_reason).toBeNull()
    expect(gate.policy_gate_decision_ref).toBe('intent-approval-trimmed')
    expect(gate.should_transition_contract_to_settlement_pending).toBe(true)
  })
})

describe('deterministic settlement validation guards', () => {
  test('marks intents ready only after a passed deterministic validation', () => {
    const readiness = evaluateSettlementIntentReadiness({
      latestValidationStatus: 'passed',
    })

    expect(readiness.intent_status).toBe('ready_for_test_capture')
    expect(readiness.policy_gate_reason).toBeNull()
  })

  test('keeps intents awaiting validation when validation is missing or failed', () => {
    const missing = evaluateSettlementIntentReadiness({ latestValidationStatus: null })
    const failed = evaluateSettlementIntentReadiness({ latestValidationStatus: 'failed' })

    expect(missing.intent_status).toBe('awaiting_validation')
    expect(missing.policy_gate_reason).toBe('deterministic_validation_required')
    expect(failed.intent_status).toBe('awaiting_validation')
    expect(failed.policy_gate_reason).toBe('deterministic_validation_failed')
  })

  test('accepts deterministic validation records only', () => {
    const accepted = recordValidationSchema.parse({
      validator_kind: 'unit_tests',
      status: 'passed',
      evidence_hash: 'a'.repeat(64),
      result: { tests_passed: 14 },
    })

    expect(accepted.validator_kind).toBe('unit_tests')
    expect(accepted.status).toBe('passed')
    expect(() => recordValidationSchema.parse({
      validator_kind: 'llm_judgment',
      status: 'passed',
      evidence_hash: 'b'.repeat(64),
    })).toThrow()
  })
})

describe('stripe test-mode enforcement', () => {
  test('hard-fails explicit stripe live mode', () => {
    const input = createSettlementIntentSchema.parse({ stripe_mode: 'live' })
    expect(() => assertStripeTestModeOnly(input)).toThrow('Stripe live-mode settlement is blocked')
  })

  test('hard-fails references that appear to target live mode', () => {
    const input = createSettlementIntentSchema.parse({
      stripe_payment_intent_id: 'pi_live_abc123',
    })
    expect(() => assertStripeTestModeOnly(input)).toThrow('stripe_payment_intent_id appears to target live mode')
  })

  test('accepts clean test-mode references', () => {
    const input = createSettlementIntentSchema.parse({
      stripe_payment_intent_id: 'pi_test_abc123',
      stripe_customer_id: 'cus_test_abc123',
      stripe_price_id: 'price_test_abc123',
      stripe_invoice_id: 'in_test_abc123',
      stripe_checkout_session_id: 'cs_test_abc123',
    })

    expect(() => assertStripeTestModeOnly(input)).not.toThrow()
  })
})
