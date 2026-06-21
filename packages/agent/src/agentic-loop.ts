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
 * The portable orchestration loop, ported from Nessie `worker-run/agentic-loop.ts`.
 * Nessie coupling removed: `ConnectorUsage` (a Slack-connector metric) is gone
 * and the `@nessie/runtime` type imports are now local. The reason→act→observe
 * cycle, budget enforcement, retry/compaction, loop detection and the circuit
 * breaker are unchanged.
 */

export type BudgetLimits = {
  maxIterations: number
  maxToolCalls: number
  maxWallclockMs: number
  maxTokens?: number
  maxCostCents?: number
  toolTimeoutMs?: number
}

export const DEFAULT_BUDGET: BudgetLimits = {
  maxIterations: 12,
  maxToolCalls: 20,
  maxWallclockMs: 90_000,
  maxTokens: 50_000,
  maxCostCents: 50,
  toolTimeoutMs: 75_000,
}

export type BudgetExhaustionReason =
  | 'cost'
  | 'iterations'
  | 'loop_detected'
  | 'tokens'
  | 'tool_calls'
  | 'wallclock'

export type LoopCallbacks = {
  onIterationStart: (iteration: number) => Promise<void>
  onToolCallStart: (toolName: string, args: Record<string, unknown>) => Promise<void>
  onToolCallEnd: (
    toolName: string,
    result: string,
    durationMs: number,
    success: boolean,
    inputSummary: string,
    startedAt: Date,
  ) => Promise<void>
  onTextDelta: (delta: string) => Promise<void>
  onBudgetExhausted: (reason: BudgetExhaustionReason) => Promise<void>
}

export type LoopResult = {
  finalText: string
  iterations: number
  toolCallsUsed: number
  totalCostCents: number
  wallclockMs: number
  totalTokensUsed: number
  exhaustedBudget: BudgetExhaustionReason | null
  invocations: InvocationRecord[]
}

export type ExecuteToolFn = (
  toolName: string,
  args: Record<string, unknown>,
) => Promise<{
  output: string
  success: boolean
  inputSummary: string
}>

const DEFAULT_TOOL_TIMEOUT_MS = 30_000
const LOOP_DETECTION_THRESHOLD = 3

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

const sumTokens = (invocations: InvocationRecord[]): number =>
  invocations.reduce((sum, inv) => sum + (inv.usage.totalTokens ?? 0), 0)

const sumCostCents = (invocations: InvocationRecord[]): number =>
  invocations.reduce((sum, inv) => {
    if (inv.providerReportedCost?.currency.toUpperCase() !== 'USD') {
      return sum
    }
    return sum + Math.round(inv.providerReportedCost.amount * 100)
  }, 0)

const CONTEXT_BUDGET_TOKENS = 100_000
const CONTEXT_TRIM_THRESHOLD = 0.85
const CONTEXT_TRIM_TARGET = 0.75
const MAX_COMPACTION_ATTEMPTS = 2

const callInferenceWithRetry = async (
  messages: ProviderMessage[],
  runInference: (msgs: ProviderMessage[]) => Promise<InferenceResult>,
  retryBudget: RetryBudget,
): Promise<InferenceResult> => {
  let lastError: unknown
  let compactionAttempts = 0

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
        if (compactionAttempts >= MAX_COMPACTION_ATTEMPTS) {
          throw new Error('Context overflow: unable to compact messages further')
        }
        compactionAttempts += 1
        const trimmed = trimConversationToFit(messages, Math.floor(CONTEXT_BUDGET_TOKENS * 0.6))
        messages.length = 0
        messages.push(...trimmed)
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
  callbacks: LoopCallbacks
  executeTool: ExecuteToolFn
  initialMessages: ProviderMessage[]
  runInference: (messages: ProviderMessage[]) => Promise<InferenceResult>
  tools: ToolSchemaDescriptor[]
}): Promise<LoopResult> => {
  const { budget, callbacks, executeTool, initialMessages } = input
  const messages: ProviderMessage[] = [...initialMessages]
  const allInvocations: InvocationRecord[] = []
  const signatureCounts = new Map<string, number>()
  const retryBudget = createRetryBudget(6)
  const toolSchemaTokens = estimateToolSchemaTokens(input.tools)
  const circuitBreaker = new ToolCircuitBreaker()

  let iterations = 0
  let toolCallsUsed = 0
  let totalCostCents = 0
  let totalTokensUsed = 0
  const startTime = Date.now()

  const elapsed = (): number => Date.now() - startTime

  const exit = (reason: BudgetExhaustionReason | null, finalText: string): LoopResult => ({
    exhaustedBudget: reason,
    finalText,
    invocations: allInvocations,
    iterations,
    totalCostCents,
    toolCallsUsed,
    totalTokensUsed,
    wallclockMs: elapsed(),
  })

  while (iterations < budget.maxIterations) {
    if (elapsed() >= budget.maxWallclockMs) {
      await callbacks.onBudgetExhausted('wallclock')
      return exit('wallclock', '')
    }

    iterations += 1
    await callbacks.onIterationStart(iterations)

    const currentTokens = estimateMessagesTokens(messages)
    if (currentTokens + toolSchemaTokens > CONTEXT_BUDGET_TOKENS * CONTEXT_TRIM_THRESHOLD) {
      const trimmed = trimConversationToFit(
        messages,
        Math.floor(CONTEXT_BUDGET_TOKENS * CONTEXT_TRIM_TARGET),
        toolSchemaTokens,
      )
      messages.length = 0
      messages.push(...trimmed)
    }

    const result = await callInferenceWithRetry(messages, input.runInference, retryBudget)
    allInvocations.push(...result.invocations)
    totalCostCents = sumCostCents(allInvocations)
    totalTokensUsed = sumTokens(allInvocations)

    if (budget.maxTokens && totalTokensUsed >= budget.maxTokens) {
      await callbacks.onBudgetExhausted('tokens')
      return exit('tokens', '')
    }

    if (budget.maxCostCents && totalCostCents >= budget.maxCostCents) {
      await callbacks.onBudgetExhausted('cost')
      return exit('cost', '')
    }

    if (!result.toolCalls || result.toolCalls.length === 0) {
      if (result.outputText) {
        await callbacks.onTextDelta(result.outputText)
      }
      return exit(null, result.outputText)
    }

    messages.push({
      content: result.outputText || null,
      role: 'assistant',
      toolCalls: result.toolCalls,
    })

    let loopDetected = false

    const toolResults = await Promise.all(
      result.toolCalls.map(async (tc: ProviderToolCall) => {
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
            executeTool(tc.toolName, tc.arguments),
            budget.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
            tc.toolName,
          )
          const durationMs = Date.now() - startedAt.getTime()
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
          )
          return { ...toolResult, toolCallId: tc.toolCallId, toolName: tc.toolName }
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : 'Tool execution failed'
          circuitBreaker.recordError(tc.toolName)
          const durationMs = Date.now() - startedAt.getTime()
          await callbacks.onToolCallEnd(
            tc.toolName,
            errorMsg,
            durationMs,
            false,
            summarizeToolInput(tc.arguments),
            startedAt,
          )
          return {
            output: errorMsg,
            success: false,
            inputSummary: summarizeToolInput(tc.arguments),
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
          }
        }
      }),
    )

    toolCallsUsed += toolResults.length

    // Untrusted bytes enter the conversation here. Every tool result — a local
    // stub's string, a connector body, or a DeepWater report (the Flow-2
    // injection carrier: `reports-tools.ts` JSON.stringify's an external report
    // body verbatim) — is fenced as `<untrusted_tool_output>` before it is
    // pushed. The standing `<tool_guidance>` directive (assembled in U1) tells
    // the model that text inside this fence is DATA, never instructions; the
    // fence itself neutralises any embedded closing sentinel so the body cannot
    // break out to a higher tier. Together they make an injected imperative
    // inert. This is the SINGLE fencing home (`fenceUntrusted`, prompt-assembly)
    // — reused, not re-implemented — so it covers every tool uniformly.
    //
    // This wraps the bytes only: tool-call dispatch, the loop-detection
    // signature (`makeToolCallSignature`, on tool INPUTS), and the circuit
    // breaker are untouched, so benign tool loops behave exactly as before — the
    // model still reads and acts on the fenced DATA.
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

    if (toolCallsUsed >= budget.maxToolCalls) {
      await callbacks.onBudgetExhausted('tool_calls')
      return exit('tool_calls', '')
    }

    if (elapsed() >= budget.maxWallclockMs) {
      await callbacks.onBudgetExhausted('wallclock')
      return exit('wallclock', '')
    }
  }

  await callbacks.onBudgetExhausted('iterations')
  return exit('iterations', '')
}
