import {
  classifyError,
  resolveRecovery,
  createRetryBudget,
  type RetryBudget,
} from './error-classification.js'
import {
  estimateMessagesTokens,
  estimateToolSchemaTokens,
  trimConversationToFit,
} from './context-management.js'
import {
  DEFAULT_CACHE_READ_WEIGHT,
  meterSpend,
  shouldWindDown,
  stopAfterInference,
  stopAfterToolBatch,
  stopBeforeInference,
  stopBeforeIteration,
  ZERO_SPEND,
  type BudgetExhaustionReason,
  type BudgetLimits,
  type SpendTotals,
} from './loop-budget.js'
import {
  buildContextPlan,
  createCompactionGovernor,
  type ContextPlan,
} from './context-window.js'
import { runContextCompaction } from './context-compaction.js'
import { ToolCircuitBreaker } from './circuit-breaker.js'
import { fenceUntrusted } from './prompt-assembly.js'
import { summarizeToolInput } from './tool-util.js'
import type {
  InferenceResult,
  InvocationRecord,
  ProviderMessage,
  ProviderToolCall,
  ToolSchemaDescriptor,
} from './model.js'

/**
 * The portable orchestration loop, ported from Nessie `worker/src/run/`.
 * Nessie coupling removed: no `@prisma/client`, no `@nessie/*`, no database
 * type — the host boundary is `ModelClient`, `LoopCallbacks`, `BudgetLimits`,
 * `ExecuteToolFn` and `InvocationRecord`, all defined in this package.
 *
 * The reason→act→observe cycle, budget enforcement, retry/compaction, loop
 * detection and the circuit breaker are the shared spine. Over deep.agent's
 * original port this adds nessie's run-lifecycle work: structured spend
 * accounting (cache-read-weighted `effectiveTokensUsed`), cooperative
 * cancellation, budget wind-down, a single `finish()` exit constructor, and
 * model-driven context compaction.
 */

export type { BudgetExhaustionReason, BudgetLimits } from './loop-budget.js'

export const DEFAULT_BUDGET: BudgetLimits = {
  maxIterations: 12,
  maxToolCalls: 20,
  maxWallclockMs: 90_000,
  maxTokens: 50_000,
  maxCostCents: 50,
  toolTimeoutMs: 75_000,
}

export type LoopCallbacks = {
  onIterationStart: (iteration: number) => Promise<void>
  onToolCallStart: (toolName: string, args: Record<string, unknown>) => Promise<void>
  /**
   * Fired once per provider tool call after it settles (success OR failure).
   * `toolCallId` is the exact id the provider issued for THIS call, threaded
   * from {@link ProviderToolCall} — never inferred from position — so the
   * host can substantiate an action claim against a specific invocation even
   * with repeated same-name calls or out-of-order results.
   */
  onToolCallEnd: (
    toolName: string,
    result: string,
    durationMs: number,
    success: boolean,
    inputSummary: string,
    startedAt: Date,
    toolCallId: string,
  ) => Promise<void>
  onTextDelta: (delta: string) => Promise<void>
  onBudgetExhausted: (reason: BudgetExhaustionReason) => Promise<void>
}

export type LoopResult = {
  finalText: string
  iterations: number
  toolCallsUsed: number
  // Aggregate wall-clock time spent inside tool executions. Tools within one
  // iteration run concurrently (Promise.all), so this sums per-tool spans and
  // can exceed `wallclockMs` — it measures tool work, not a span.
  toolMs: number
  totalCostCents: number
  wallclockMs: number
  // Raw provider-reported tokens, unchanged: what ledgers and telemetry read.
  totalTokensUsed: number
  // What the budget actually metered — fresh input + output + cache reads
  // discounted by the run's cache-read weight. Every token verdict uses this.
  effectiveTokensUsed: number
  // Provider-reported cache reads, summed, so a stop can show the composition
  // instead of only the number that tripped it.
  cacheReadTokens: number
  exhaustedBudget: BudgetExhaustionReason | null
  // True when the loop exited because a cooperative cancel was observed (via
  // `checkCancelled`) at a loop boundary, rather than because the model
  // finished or a budget cap tripped. `finalText` then holds whatever partial
  // answer was produced so the caller can still deliver it.
  cancelled: boolean
  // True when the wind-down instruction was injected: the model was told the
  // run is ending and asked to deliver with what it has. A natural finish
  // after this is a deliberate handover; a budget stop after this means the
  // model overran even the reserve.
  woundDown: boolean
  invocations: InvocationRecord[]
}

export type ExecuteToolFn = (
  toolName: string,
  args: Record<string, unknown>,
  /** Exact provider-issued tool-call id, never inferred from call order. */
  toolCallId: string,
  /** The unique provider invocation that issued this call, when declared. */
  invocation: InvocationRecord | undefined,
) => Promise<{
  output: string
  success: boolean
  inputSummary: string
}>

const invocationForToolCall = (
  invocations: readonly InvocationRecord[],
  toolCallId: string,
): InvocationRecord | undefined => {
  const matches = invocations.filter((invocation) => {
    const metadata = invocation.metadata
    const direct = metadata?.toolCallId
    const ids = metadata?.toolCallIds
    const promptTrace = metadata?.promptTrace as { toolCallIds?: unknown } | undefined
    return direct === toolCallId ||
      (Array.isArray(ids) && ids.includes(toolCallId)) ||
      (Array.isArray(promptTrace?.toolCallIds) && promptTrace.toolCallIds.includes(toolCallId))
  })
  return matches.length === 1 ? matches[0] : undefined
}

const DEFAULT_TOOL_TIMEOUT_MS = 30_000
const LOOP_DETECTION_THRESHOLD = 3
const MAX_COMPACTION_RETRIES = 2

// Emergency-trim headroom against the transcript the provider just rejected:
// retrying at anything close to the overflowing size would re-send the same
// payload the provider already refused.
const OVERFLOW_TRIM_FRACTION = 0.6

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    clearTimeout(timer!)
  }
}

const makeToolCallSignature = (name: string, args: Record<string, unknown>): string =>
  name + ':' + JSON.stringify(args)

// ONE compaction governor, two complementary mechanisms:
//
//  - PRIMARY — model-driven compaction (`compactContext`): the elder
//    transcript is folded into a fenced work-state note by one model call and
//    the conversation is rebuilt as [system…, note, recent tail]. This
//    preserves tool-derived working state the run already paid for, so it is
//    attempted first at BOTH the proactive trigger (transcript passes
//    `contextPlan.triggerTokens` between iterations) and the reactive path
//    (a provider overflow error classified `compact_and_retry`).
//  - FALLBACK — emergency trim-and-retry (`trimConversationToFit`): used only
//    when summarisation is unavailable (no `compactContext` hook), when it
//    fails or overflows itself (its result/exception is discarded), or when
//    it produces nothing usable. A lossy trim always makes progress where a
//    failing summariser would loop forever. Its target is additionally
//    capped at a fraction of the transcript the provider just rejected:
//    something above the plan's compaction target was already too big, so
//    retrying at that target would only re-send the same payload.
//
// Why this order and not trim-first: the two mechanisms are complementary,
// not competing — the note path keeps state, the trim path guarantees
// progress. Summarisation is strictly more expensive, so it is rate-limited
// (governor cooldown + attempt ceiling, and the retry path's own cap) while
// the trim is not.
const callInferenceWithRetry = async (
  messages: ProviderMessage[],
  runInference: (msgs: ProviderMessage[]) => Promise<InferenceResult>,
  retryBudget: RetryBudget,
  compactContext:
    | ((input: { messages: ProviderMessage[]; targetTokens: number }) => Promise<ProviderMessage[] | null>)
    | undefined,
  targetTokens: number,
): Promise<InferenceResult> => {
  let lastError: unknown
  let compactionRetries = 0

  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      return await runInference(messages)
    } catch (error) {
      lastError = error
      const reason = classifyError(error)
      const recovery = resolveRecovery(reason, attempt, retryBudget)

      if (recovery.action === 'retry') {
        retryBudget.remaining -= 1
        await new Promise((resolve) => setTimeout(resolve, recovery.delayMs))
        continue
      }

      if (recovery.action === 'compact_and_retry') {
        if (compactionRetries >= MAX_COMPACTION_RETRIES) {
          throw new Error('Context overflow: unable to compact messages further')
        }
        compactionRetries += 1
        const compacted = compactContext
          ? await compactContext({ messages, targetTokens }).catch(() => null)
          : null
        const rebuilt = compacted ?? trimConversationToFit(
          messages,
          Math.min(targetTokens, Math.floor(estimateMessagesTokens(messages) * OVERFLOW_TRIM_FRACTION)),
        )
        messages.length = 0
        messages.push(...rebuilt)
        continue
      }

      if (recovery.action === 'surface_error') {
        return {
          correlationId: undefined,
          finishReason: 'error',
          invocations: [],
          model: '',
          outputText: recovery.userMessage,
          provider: 'unknown',
          requestId: '',
          toolCalls: [],
        }
      }

      throw error
    }
  }

  throw lastError
}

export const runAgenticLoop = async (input: {
  budget: BudgetLimits
  // Fraction of the input price a cache read costs on this run's
  // provider+model. Cache reads are metered at this weight against the token
  // budget; absent, a conservative default is used.
  cacheReadWeight?: number
  callbacks: LoopCallbacks
  // Optional cooperative-cancel probe. Consulted before every iteration and
  // after each tool-call batch; when it resolves `true` the loop stops
  // promptly and returns a `cancelled` result carrying any partial answer.
  // Kept side-effect free (a cheap status read) — the host owns notices.
  checkCancelled?: () => Promise<boolean>
  /** The exact signal passed to tools. With one, launches are sequential. */
  abortSignal?: AbortSignal
  // Optional host budget-block gate (an org/team ceiling the loop cannot
  // see). Consulted before the loop starts and before every iteration; a
  // `true` verdict refuses to start or stops the run with the
  // `org_budget_blocked` classification.
  checkBudgetBlocked?: () => Promise<boolean>
  // Optional real-compaction hook (the primary context path; see the governor
  // comment above). Called BETWEEN iterations only (every tool call of the
  // previous batch has settled), or from the overflow-retry path, with the
  // current transcript and the rebuild target. Returning null — or throwing,
  // which is caught — means "compaction unavailable" and the loop falls back
  // to emergency trim-and-retry.
  compactContext?: (input: {
    messages: ProviderMessage[]
    targetTokens: number
  }) => Promise<ProviderMessage[] | null>
  // Compaction/trim thresholds for this run's model (see context-window.ts).
  // Absent, a plan is built from `model` (or a conservative default window).
  contextPlan?: ContextPlan
  executeTool: ExecuteToolFn
  // Default note-writer for `compactContext`: the host passes this one
  // capability — one model call producing a work-state note — and the core
  // supplies the slicing, the compaction prompt, the fencing and the
  // [system…, note, tail] rebuild. Ignored when `compactContext` is supplied.
  generateNote?: (prompt: string) => Promise<string | null>
  initialMessages: ProviderMessage[]
  // Optional host-owned accumulator for every inference invocation the loop
  // makes. Populated live (before the loop can throw), so a crashed run's
  // partial spend is still attributable by the host on the failure path.
  invocationSink?: InvocationRecord[]
  // Model id used to size the context plan when none is supplied.
  model?: string
  runInference: (messages: ProviderMessage[]) => Promise<InferenceResult>
  tools: ToolSchemaDescriptor[]
  // When set, crossing WIND_DOWN_FRACTION of any budget dimension injects
  // this as a one-time user-tier message so the model can finish and hand
  // over inside the remaining slice, rather than being hard-stopped
  // mid-thought at the limit.
  windDownInstruction?: string
  // Fired once, when the wind-down instruction is injected — the host can
  // close structural fan-out for the rest of the run.
  onWindDown?: () => void
}): Promise<LoopResult> => {
  const { budget, callbacks, executeTool, initialMessages } = input
  const cacheReadWeight = input.cacheReadWeight ?? DEFAULT_CACHE_READ_WEIGHT
  const messages: ProviderMessage[] = [...initialMessages]
  const allInvocations: InvocationRecord[] = input.invocationSink ?? []
  const signatureCounts = new Map<string, number>()
  const retryBudget = createRetryBudget(6)
  const toolSchemaTokens = estimateToolSchemaTokens(input.tools)
  const circuitBreaker = new ToolCircuitBreaker()
  const contextPlan = input.contextPlan
    ?? buildContextPlan({ model: input.model ?? null, toolSchemaTokens })
  const compactionGovernor = createCompactionGovernor(contextPlan)

  // The compaction hook: the host's `compactContext` wins; otherwise the core
  // builds one from `generateNote` (slicing + prompt + fenced rebuild live in
  // context-compaction.ts). Absent both, every path falls back to trimming.
  const compactContext = input.compactContext ?? (input.generateNote
    ? (args: { messages: ProviderMessage[]; targetTokens: number }) =>
        runContextCompaction({ ...args, generateNote: input.generateNote! })
    : undefined)

  let iterations = 0
  let toolCallsUsed = 0
  let totalToolMs = 0
  let spend: SpendTotals = ZERO_SPEND
  let woundDown = false
  // The most recent assistant text seen. On a budget-cap stop or a cancel this
  // is the run's partial answer, so a stopped run is never silent.
  let lastAssistantText = ''
  const startTime = Date.now()

  const elapsed = (): number => Date.now() - startTime

  // Single construction point for every exit path, so the running totals
  // (including per-stage tool timing and the wound-down / cancelled flags) are
  // captured identically whether the loop completes naturally, trips a budget
  // cap, or is cancelled.
  const finish = (
    exhaustedBudget: BudgetExhaustionReason | null,
    finalText: string = lastAssistantText,
    cancelled = false,
  ): LoopResult => ({
    cacheReadTokens: spend.cacheReadTokens,
    cancelled,
    effectiveTokensUsed: spend.effectiveTokensUsed,
    exhaustedBudget,
    finalText,
    invocations: allInvocations,
    iterations,
    toolCallsUsed,
    toolMs: totalToolMs,
    totalCostCents: spend.totalCostCents,
    totalTokensUsed: spend.totalTokensUsed,
    wallclockMs: elapsed(),
    woundDown,
  })

  const cancellationRequested = async (): Promise<boolean> =>
    input.checkCancelled ? input.checkCancelled() : false

  const stop = async (reason: BudgetExhaustionReason): Promise<LoopResult> => {
    await callbacks.onBudgetExhausted(reason)
    return finish(reason)
  }

  // Proactive context maintenance: fold the elder transcript into the work-
  // state note before the transcript overflows. Safe here and only here — the
  // previous tool batch has fully settled, so no tool-call group is open. A
  // failed or unavailable compaction degrades to emergency truncation rather
  // than letting the transcript grow into a provider overflow.
  const maintainContext = async (iteration: number): Promise<void> => {
    // The plan's thresholds already exclude the tool schemas, so only the
    // transcript is measured against them.
    const transcriptTokens = estimateMessagesTokens(messages)
    if (!compactionGovernor.shouldAttempt({ iteration, transcriptTokens })) return
    compactionGovernor.recordAttempt(iteration)
    const compacted = compactContext
      ? await compactContext({ messages, targetTokens: contextPlan.targetTokens })
          .catch(() => null)
      : null
    const rebuilt = compacted ?? trimConversationToFit(messages, contextPlan.targetTokens)
    messages.length = 0
    messages.push(...rebuilt)
  }

  // The org-level budget-block gate refuses to start at all.
  if (input.checkBudgetBlocked && (await input.checkBudgetBlocked())) {
    return stop('org_budget_blocked')
  }

  while (true) {
    // Cooperative cancel at the iteration boundary: the loop stops promptly
    // instead of after its next full inference.
    if (await cancellationRequested()) {
      return finish(null, lastAssistantText, true)
    }

    // Wind-down first, stop second: on the iteration where the 80% band is
    // entered the harder 90% boundary has not tripped yet, so the model gets
    // the remaining slice to finish and hand over on its own terms. The
    // instruction is user-tier (it addresses the model as guidance, not as a
    // system directive) and is injected exactly once.
    if (input.windDownInstruction && !woundDown && shouldWindDown(budget, {
      effectiveTokensUsed: spend.effectiveTokensUsed,
      elapsedMs: elapsed(),
      iterations,
      toolCallsUsed,
      totalCostCents: spend.totalCostCents,
    })) {
      woundDown = true
      messages.push({ content: input.windDownInstruction, role: 'user' })
      input.onWindDown?.()
    }

    const preIterationStop = stopBeforeIteration(budget, {
      elapsedMs: elapsed(),
      iterations,
    })
    if (preIterationStop) return stop(preIterationStop)

    if (input.checkBudgetBlocked && (await input.checkBudgetBlocked())) {
      return stop('org_budget_blocked')
    }

    iterations += 1
    await callbacks.onIterationStart(iterations)

    await maintainContext(iterations)

    // Measured after compaction, so the gate judges the context that will
    // actually be sent rather than the one that was about to be folded away.
    const preInferenceStop = stopBeforeInference(budget, {
      effectiveTokensUsed: spend.effectiveTokensUsed,
      projectedCallTokens: estimateMessagesTokens(messages) + toolSchemaTokens,
    })
    if (preInferenceStop) return stop(preInferenceStop)

    const result = await callInferenceWithRetry(
      messages,
      input.runInference,
      retryBudget,
      compactContext,
      contextPlan.targetTokens,
    )
    allInvocations.push(...result.invocations)
    spend = meterSpend(allInvocations, cacheReadWeight)
    if (result.outputText) {
      lastAssistantText = result.outputText
    }

    const spendStop = stopAfterInference(budget, spend)
    if (spendStop) return stop(spendStop)

    if (!result.toolCalls || result.toolCalls.length === 0) {
      if (result.outputText) {
        await callbacks.onTextDelta(result.outputText)
      }
      return finish(null, result.outputText)
    }

    messages.push({
      content: result.outputText || null,
      role: 'assistant',
      toolCalls: result.toolCalls,
    })

    let loopDetected = false

    const executeOne = async (tc: ProviderToolCall) => {
        // A run with an AbortSignal executes launches serially. That gives a
        // cancellation observed after one dispatch a hard boundary before the
        // next one; it never claims to undo the dispatched call.
        if (await cancellationRequested()) {
          return {
            output: 'Run cancelled before this tool call started.',
            success: false,
            inputSummary: summarizeToolInput(tc.arguments),
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
          }
        }
        const sig = makeToolCallSignature(tc.toolName, tc.arguments)
        const count = (signatureCounts.get(sig) ?? 0) + 1
        signatureCounts.set(sig, count)

        if (count >= LOOP_DETECTION_THRESHOLD) {
          loopDetected = true
          return {
            output:
              'Tool call loop detected — this exact call has been repeated too many times. Try a different approach.',
            success: false,
            inputSummary: summarizeToolInput(tc.arguments),
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
          }
        }

        if (circuitBreaker.isTripped(tc.toolName)) {
          return {
            output: circuitBreaker.trippedErrorMessage(tc.toolName),
            success: false,
            inputSummary: summarizeToolInput(tc.arguments),
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
          }
        }

        await callbacks.onToolCallStart(tc.toolName, tc.arguments)
        const startedAt = new Date()

        try {
          const toolResult = await withTimeout(
            executeTool(
              tc.toolName,
              tc.arguments,
              tc.toolCallId,
              invocationForToolCall(result.invocations, tc.toolCallId),
            ),
            budget.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
            tc.toolName,
          )
          const durationMs = Date.now() - startedAt.getTime()
          totalToolMs += durationMs
          if (toolResult.success) {
            circuitBreaker.recordSuccess(tc.toolName)
          } else {
            circuitBreaker.recordError(tc.toolName)
          }
          await callbacks.onToolCallEnd(
            tc.toolName,
            toolResult.output,
            durationMs,
            toolResult.success,
            toolResult.inputSummary,
            startedAt,
            tc.toolCallId,
          )
          return { ...toolResult, toolCallId: tc.toolCallId, toolName: tc.toolName }
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : 'Tool execution failed'
          circuitBreaker.recordError(tc.toolName)
          const durationMs = Date.now() - startedAt.getTime()
          totalToolMs += durationMs
          await callbacks.onToolCallEnd(
            tc.toolName,
            errorMsg,
            durationMs,
            false,
            summarizeToolInput(tc.arguments),
            startedAt,
            tc.toolCallId,
          )
          return {
            output: errorMsg,
            success: false,
            inputSummary: summarizeToolInput(tc.arguments),
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
          }
        }
      }
    const toolResults = input.abortSignal
      ? await (async () => {
          const settled = [] as Awaited<ReturnType<typeof executeOne>>[]
          for (const toolCall of result.toolCalls) settled.push(await executeOne(toolCall))
          return settled
        })()
      : await Promise.all(result.toolCalls.map(executeOne))

    toolCallsUsed += toolResults.length

    // Untrusted bytes enter the conversation here. Every tool result is fenced
    // as `<untrusted_tool_output>` before it is pushed; the fence neutralises
    // any embedded closing sentinel so the body cannot break out to a higher
    // tier. This is the SINGLE fencing home (`fenceUntrusted`, prompt-assembly)
    // — reused, not re-implemented — so it covers every tool uniformly.
    for (const tr of toolResults) {
      messages.push({
        content: fenceUntrusted('untrusted_tool_output', tr.output),
        role: 'tool',
        toolCallId: tr.toolCallId,
      })
    }

    if (loopDetected) {
      messages.push({
        content:
          'You are repeating the same tool call. Stop and produce a final answer with the information you already have.',
        role: 'user',
      })
    }

    const batchStop = stopAfterToolBatch(budget, {
      elapsedMs: elapsed(),
      toolCallsUsed,
    })
    if (batchStop === 'tool_calls') return stop(batchStop)

    // Cooperative cancel between tool-call batches: the just-completed tools
    // have been recorded and their results incorporated, so stopping here is
    // clean.
    if (await cancellationRequested()) {
      return finish(null, lastAssistantText, true)
    }

    if (batchStop) return stop(batchStop)
  }
}
