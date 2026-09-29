import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildContextPlan,
  ContextPlanError,
  contextWindowForModel,
  createCompactionGovernor,
  defaultOutputReserveTokens,
  MAX_OUTPUT_RESERVE_TOKENS,
} from './context-window.js'

const SCHEMAS = 10_000

// The worked table from docs/context-caching.md, S = 10,000.
const table: Array<{
  window: number
  total: number
  reserve: number
  input: number
  available: number
  trigger: number
  target: number
}> = [
  { window: 100_000, total: 85_000, reserve: 8_000, input: 77_000, available: 67_000, trigger: 50_250, target: 33_500 },
  { window: 128_000, total: 108_800, reserve: 10_240, input: 98_560, available: 88_560, trigger: 66_420, target: 44_280 },
  { window: 200_000, total: 170_000, reserve: 16_000, input: 154_000, available: 144_000, trigger: 108_000, target: 72_000 },
  { window: 400_000, total: 340_000, reserve: 16_384, input: 323_616, available: 313_616, trigger: 235_212, target: 156_808 },
  { window: 1_000_000, total: 850_000, reserve: 16_384, input: 833_616, available: 823_616, trigger: 617_712, target: 411_808 },
]

test('the three budgets match the worked table', () => {
  for (const row of table) {
    const plan = buildContextPlan({ windowTokens: row.window, toolSchemaTokens: SCHEMAS })
    assert.equal(plan.totalTokens, row.total, `U at ${row.window}`)
    assert.equal(plan.outputReserveTokens, row.reserve, `R at ${row.window}`)
    assert.equal(plan.inputTokens, row.input, `I at ${row.window}`)
    assert.equal(plan.availableTokens, row.available, `A at ${row.window}`)
    assert.equal(plan.triggerTokens, row.trigger, `trigger at ${row.window}`)
    assert.equal(plan.targetTokens, row.target, `target at ${row.window}`)
    // Without a cap the conversation boundary is the transcript boundary.
    assert.equal(plan.conversationTriggerTokens, row.trigger)
    assert.equal(plan.conversationTargetTokens, row.target)
  }
})

test('the accumulation cap binds only above 200k', () => {
  const cap = 200_000
  for (const row of table) {
    const plan = buildContextPlan({ windowTokens: row.window, toolSchemaTokens: SCHEMAS, accumulationCapTokens: cap })
    if (row.window <= 200_000) {
      assert.equal(plan.conversationTriggerTokens, row.trigger, `uncapped trigger at ${row.window}`)
      assert.equal(plan.conversationTargetTokens, row.target, `uncapped target at ${row.window}`)
    } else {
      assert.equal(plan.conversationTriggerTokens, 200_000, `capped trigger at ${row.window}`)
      assert.equal(plan.conversationTargetTokens, 100_000, `capped target at ${row.window}`)
    }
    // The transcript boundary is never capped.
    assert.equal(plan.triggerTokens, row.trigger)
    assert.equal(plan.targetTokens, row.target)
  }
})

test('the reserve follows the window until the ceiling, and a caller may set it', () => {
  assert.equal(defaultOutputReserveTokens(100_000), 8_000)
  assert.equal(defaultOutputReserveTokens(204_800), MAX_OUTPUT_RESERVE_TOKENS)
  assert.equal(defaultOutputReserveTokens(204_799), 16_383)
  assert.equal(defaultOutputReserveTokens(1_000_000), MAX_OUTPUT_RESERVE_TOKENS)
  const explicit = buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: 0, outputReserveTokens: 20_000 })
  assert.equal(explicit.outputReserveTokens, 20_000)
  assert.equal(explicit.inputTokens, 65_000)
  assert.equal(explicit.availableTokens, 65_000)
})

test('a discovered window wins over the table', () => {
  assert.equal(contextWindowForModel('claude-3-7'), 200_000)
  const fromTable = buildContextPlan({ model: 'claude-3-7', toolSchemaTokens: 0 })
  assert.equal(fromTable.totalTokens, 170_000)
  const discovered = buildContextPlan({ model: 'claude-3-7', windowTokens: 1_000_000, toolSchemaTokens: 0 })
  assert.equal(discovered.totalTokens, 850_000)
  const unknown = buildContextPlan({ model: 'custom-model', toolSchemaTokens: 0 })
  assert.equal(unknown.totalTokens, 85_000, 'an unknown model gets the conservative default')
})

test('schemas past three quarters of the input budget refuse the plan at the boundary', () => {
  // W = 100,000 → I = 77,000 → the boundary is 57,750 tokens of schemas.
  const atBoundary = buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: 57_750 })
  assert.equal(atBoundary.availableTokens, 19_250)
  assert.throws(
    () => buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: 57_751 }),
    ContextPlanError,
  )
  assert.throws(() => buildContextPlan({ windowTokens: 0, toolSchemaTokens: 0 }), ContextPlanError)
  assert.throws(() => buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: -1 }), ContextPlanError)
  assert.throws(
    () => buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: 0, outputReserveTokens: 85_000 }),
    ContextPlanError,
  )
  assert.throws(
    () => buildContextPlan({ windowTokens: 100_000, toolSchemaTokens: 0, accumulationCapTokens: 0 }),
    ContextPlanError,
  )
})

test('the default plan keeps the shape the loop reads and the governor accepts the thresholds alone', () => {
  const plan = buildContextPlan({ model: null, toolSchemaTokens: 1_000 })
  assert.equal(plan.availableTokens, 76_000)
  assert.equal(plan.triggerTokens, 57_000)
  assert.equal(plan.targetTokens, 38_000)
  const governor = createCompactionGovernor({ triggerTokens: 4_000 })
  assert.equal(governor.shouldAttempt({ iteration: 1, transcriptTokens: 4_000 }), false)
  assert.equal(governor.shouldAttempt({ iteration: 1, transcriptTokens: 4_001 }), true)
  governor.recordAttempt(1)
  assert.equal(governor.shouldAttempt({ iteration: 2, transcriptTokens: 9_000 }), false, 'cooldown')
  assert.equal(governor.shouldAttempt({ iteration: 3, transcriptTokens: 9_000 }), true)
})
