/**
 * Run-lifecycle tests for the ported nessie additions: cooperative
 * cancellation, budget wind-down, the single `finish()` exit constructor, and
 * the unified compaction governor (summarise-into-note primary, trim-and-retry
 * fallback). All stub-driven — no network, no LLM.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runAgenticLoop, type BudgetLimits, type LoopResult } from './agentic-loop.js'
import { COMPACTION_NOTE_FENCE_TAG } from './context-compaction.js'
import { trimConversationToFit } from './context-management.js'
import type {
  InferenceResult,
  InvocationRecord,
  ProviderMessage,
  ProviderToolCall,
} from './model.js'

const BUDGET: BudgetLimits = {
  maxIterations: 12,
  maxToolCalls: 20,
  maxWallclockMs: 60_000,
  toolTimeoutMs: 5_000,
}

const invocation = (id: string, usage: InvocationRecord['usage'] = { totalTokens: 10 }): InvocationRecord => ({
  invocationId: id,
  requestId: id,
  provider: 'stub',
  model: 'stub-model',
  operationType: 'chat',
  usage,
  latencyMs: 1,
})

const result = (
  outputText: string,
  toolCalls: ProviderToolCall[],
  id: string,
): InferenceResult => ({
  outputText,
  toolCalls,
  finishReason: toolCalls.length > 0 ? 'tool-call' : 'stop',
  provider: 'stub',
  model: 'stub-model',
  requestId: id,
  invocations: [invocation(id)],
})

const callbacks = () => ({
  onIterationStart: () => Promise.resolve(),
  onToolCallStart: () => Promise.resolve(),
  onToolCallEnd: () => Promise.resolve(),
  onTextDelta: () => Promise.resolve(),
  onBudgetExhausted: () => Promise.resolve(),
})

const baseInput = () => ({
  budget: { ...BUDGET },
  callbacks: callbacks(),
  executeTool: () =>
    Promise.resolve({ output: 'tool output', success: true, inputSummary: '' }),
  initialMessages: [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'do the task' },
  ] as ProviderMessage[],
  tools: [],
})

// A model that always calls the same tool, forever (never finishes by itself).
const loopingModel = (seen: ProviderMessage[][]) => {
  let turn = 0
  return (messages: ProviderMessage[]): Promise<InferenceResult> => {
    seen.push([...messages])
    turn += 1
    return Promise.resolve(
      result(`step ${turn}`, [{ toolCallId: `c${turn}`, toolName: 'work', arguments: { n: turn } }], `inv-${turn}`),
    )
  }
}

// --- Cooperative cancellation ------------------------------------------------

test('a cancellation probe returning true stops the loop at the next boundary and reports cancelled', async () => {
  const seen: ProviderMessage[][] = []
  let calls = 0
  const run: LoopResult = await runAgenticLoop({
    ...baseInput(),
    checkCancelled: () => {
      calls += 1
      return Promise.resolve(calls > 1)
    },
    runInference: loopingModel(seen),
  })
  assert.equal(run.cancelled, true)
  assert.equal(run.exhaustedBudget, null)
  // Stopped at the iteration boundary: exactly one inference was dispatched.
  assert.equal(seen.length, 1)
  assert.equal(run.iterations, 1)
  // The partial answer is preserved.
  assert.equal(run.finalText, 'step 1')
  assert.equal(run.woundDown, false)
})

test('with no cancellation probe the loop behaves as before (not cancelled)', async () => {
  const run = await runAgenticLoop({
    ...baseInput(),
    runInference: (messages) => {
      void messages
      return Promise.resolve(result('done', [], 'inv-1'))
    },
  })
  assert.equal(run.cancelled, false)
  assert.equal(run.finalText, 'done')
  assert.equal(run.exhaustedBudget, null)
})

// --- Budget wind-down --------------------------------------------------------

test('wind-down injects its instruction once, at the threshold, and the run still terminates', async () => {
  const seen: ProviderMessage[][] = []
  let windDownNotifications = 0
  const run = await runAgenticLoop({
    ...baseInput(),
    // Tiny tool-call budget: the 80% wind-down band (maxToolCalls - 2) is
    // crossed well before the stop reserve, and the looping model overruns it.
    budget: { ...BUDGET, maxToolCalls: 4 },
    onWindDown: () => {
      windDownNotifications += 1
    },
    windDownInstruction: 'Budget nearly exhausted — conclude now with what you have.',
    runInference: loopingModel(seen),
  })

  // The run terminated on the tool-call budget, not by hanging.
  assert.equal(run.exhaustedBudget, 'tool_calls')
  assert.equal(run.woundDown, true)
  assert.equal(run.cancelled, false)
  assert.equal(windDownNotifications, 1)

  // The instruction was injected exactly once across the whole run…
  const injections = seen
    .flat()
    .filter(
      (m) => m.role === 'user' && m.content.startsWith('Budget nearly exhausted'),
    )
  assert.equal(injections.length, 1)
  // …and it is NOT in the system tier.
  assert.ok(
    !seen.flat().some((m) => m.role === 'system' && m.content.includes('Budget nearly exhausted')),
  )
})

test('no windDownInstruction means no wind-down (existing-consumer default)', async () => {
  const seen: ProviderMessage[][] = []
  const run = await runAgenticLoop({
    ...baseInput(),
    budget: { ...BUDGET, maxToolCalls: 4 },
    runInference: loopingModel(seen),
  })
  assert.equal(run.exhaustedBudget, 'tool_calls')
  assert.equal(run.woundDown, false)
})

// --- Org-level budget-block gate ---------------------------------------------

test('the budget-block gate refuses to start and reports org_budget_blocked', async () => {
  let inferences = 0
  const run = await runAgenticLoop({
    ...baseInput(),
    checkBudgetBlocked: () => Promise.resolve(true),
    runInference: () => {
      inferences += 1
      return Promise.resolve(result('never', [], 'inv-x'))
    },
  })
  assert.equal(run.exhaustedBudget, 'org_budget_blocked')
  assert.equal(inferences, 0)
  assert.equal(run.iterations, 0)
})

// --- The single exit constructor ---------------------------------------------

test('finish() carries spend composition, toolMs, and the cancelled/woundDown flags', async () => {
  const run = await runAgenticLoop({
    ...baseInput(),
    cacheReadWeight: 0.25,
    runInference: () =>
      Promise.resolve({
        ...result('done', [], 'inv-1'),
        invocations: [
          invocation('inv-1', {
            inputTokens: 1_000,
            outputTokens: 100,
            cacheReadTokens: 4_000,
            totalTokens: 5_100,
          }),
        ],
      }),
  })
  assert.equal(run.totalTokensUsed, 5_100)
  assert.equal(run.effectiveTokensUsed, 2_100)
  assert.equal(run.cacheReadTokens, 4_000)
  assert.equal(typeof run.toolMs, 'number')
  assert.equal(run.cancelled, false)
  assert.equal(run.woundDown, false)
})

// --- The unified compaction governor ------------------------------------------

test('overflow retry summarises into a note first (primary), not silent trim', async () => {
  const seen: ProviderMessage[][] = []
  const notePrompts: string[] = []
  let calls = 0
  const run = await runAgenticLoop({
    ...baseInput(),
    // The retry target is the smaller of the compaction target (38.5k for the
    // conservative default model) and 60 % of the transcript, so the
    // transcript must be big enough to have an elder turn outside that tail
    // budget — otherwise compaction correctly reports "nothing to fold" and
    // the trim fallback fires — yet under the proactive trigger (57,750), or
    // the note is written before the first inference and the retry has
    // nothing left to fold.
    initialMessages: [
      { role: 'system', content: 'system' },
      { role: 'user', content: `earlier finding: ${'x'.repeat(200_000)}` },
      { role: 'user', content: 'continue the task' },
    ],
    generateNote: (prompt) => {
      notePrompts.push(prompt)
      return Promise.resolve('## State\n- earlier finding was x## Sources\n- none')
    },
    runInference: (messages) => {
      seen.push([...messages])
      calls += 1
      if (calls === 1) {
        return Promise.reject(new Error('context length exceeded: maximum context overflow'))
      }
      return Promise.resolve(result('recovered', [], `inv-${calls}`))
    },
  })
  assert.equal(run.finalText, 'recovered')
  assert.equal(notePrompts.length, 1, 'the note path was attempted before any trim')
  // The retry went out on the compacted conversation.
  const retried = seen[1]!
  assert.ok(retried.some((m) => (m.content ?? '').includes(COMPACTION_NOTE_FENCE_TAG)))
})

test('the trim-and-retry fallback still fires when summarisation is unavailable', async () => {
  const seen: ProviderMessage[][] = []
  const big = 'y'.repeat(4_000)
  let calls = 0
  const run = await runAgenticLoop({
    ...baseInput(),
    // NO generateNote / compactContext: summarisation unavailable.
    // Pin a context plan whose trigger sits above this transcript (so the
    // proactive path does not trim before the first inference) while the
    // trim target sits below it (so the retry's trim actually drops the
    // elder turns). On the default 100k window the whole conversation fits
    // inside the 51k target and there would be nothing to drop.
    contextPlan: { availableTokens: 5_000, targetTokens: 3_000, triggerTokens: 4_000 },
    initialMessages: [
      { role: 'system', content: 'system' },
      { role: 'user', content: `old turn: ${big}` },
      { role: 'assistant', content: `old answer: ${big}` },
      { role: 'user', content: 'the live question' },
    ],
    runInference: (messages) => {
      seen.push([...messages])
      calls += 1
      if (calls <= 2) {
        return Promise.reject(new Error('context length exceeded: maximum context overflow'))
      }
      return Promise.resolve(result('recovered', [], `inv-${calls}`))
    },
  })
  assert.equal(run.finalText, 'recovered')
  const retried = seen[1]!
  // The conversation was trimmed (not summarised): the system tier and the
  // live turn survive, elder turns were dropped, and NO note was fabricated.
  assert.ok(retried.some((m) => m.role === 'system'))
  assert.ok(retried.some((m) => (m.content ?? '').includes('the live question')))
  assert.ok(!retried.some((m) => (m.content ?? '').includes(COMPACTION_NOTE_FENCE_TAG)))
  assert.ok(
    retried.length < seen[0]!.length,
    'the retried context must be smaller than the overflowing one',
  )
})

test('a failing summariser (throws) degrades to trim-and-retry', async () => {
  const seen: ProviderMessage[][] = []
  let calls = 0
  const run = await runAgenticLoop({
    ...baseInput(),
    initialMessages: [
      { role: 'system', content: 'system' },
      { role: 'user', content: `old turn: ${'z'.repeat(4_000)}` },
      { role: 'user', content: 'the live question' },
    ],
    generateNote: () => Promise.reject(new Error('summariser overflowed too')),
    runInference: (messages) => {
      seen.push([...messages])
      calls += 1
      if (calls === 1) {
        return Promise.reject(new Error('context length exceeded: maximum context overflow'))
      }
      return Promise.resolve(result('recovered', [], `inv-${calls}`))
    },
  })
  assert.equal(run.finalText, 'recovered')
  assert.ok(seen[1]!.some((m) => (m.content ?? '').includes('the live question')))
})

// Regression pin. `trimConversationToFit` used to return the caller's own array
// on the under-budget path while every other path returned a fresh one, so the
// retry loop's in-place mutation reached back into the caller's messages. The
// three compaction tests above were what surfaced it. The contract is now
// unconditional: the result is always the caller's to mutate.
test('trimConversationToFit never returns the input array identity', () => {
  const messages: ProviderMessage[] = [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'short' },
  ]

  // Under budget — the path that used to alias.
  const underBudget = trimConversationToFit(messages, 100_000)
  assert.notStrictEqual(underBudget, messages)
  assert.deepEqual(underBudget, messages)

  // Over budget — was already fresh; pinned so both paths stay consistent.
  const overBudget = trimConversationToFit(
    [...messages, { role: 'user', content: 'x'.repeat(40_000) }],
    50,
  )
  assert.notStrictEqual(overBudget, messages)

  // The aliasing bug in its original form: mutating the result must not reach
  // back into the input.
  underBudget.push({ role: 'user', content: 'appended' })
  assert.equal(messages.length, 2)
})
