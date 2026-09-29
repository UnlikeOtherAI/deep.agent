// Per-model context budget: three budgets from one arithmetic.
//
// A flat context budget is wrong in both directions: it truncates a large
// window's run far too early and would overflow a small one. The window is
// looked up per model (or discovered by the product), discounted by a safety
// factor because the token count is a chars/4 estimate (see
// context-management.ts) that under-counts code, JSON, and CJK, and then split
// once into the answer's reserve, the input budget and what the transcript may
// take. A product that reserves the answer's room itself would otherwise
// subtract it from the same number twice.

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 100_000

// Discount applied to every window: the chars/4 estimator is approximate and a
// provider-side overflow costs a whole inference call to discover.
export const CONTEXT_ESTIMATE_SAFETY_FACTOR = 0.85

// One boundary has one number: compaction fires at the trigger and rebuilds to
// the target, within a run and between runs alike.
export const CONTEXT_TRIGGER_FRACTION = 0.75
export const CONTEXT_TARGET_FRACTION = 0.5

// The answer's room: a share of the window, never more than a fixed ceiling.
export const OUTPUT_RESERVE_FRACTION = 0.08
export const MAX_OUTPUT_RESERVE_TOKENS = 16_384

// A schema payload past this share of the input budget is a bug the caller
// must see, not a case to floor over.
export const MAX_SCHEMA_SHARE_OF_INPUT = 0.75

// Deliberately small and conservative: an under-stated window only compacts
// earlier, an over-stated one overflows. Matched by longest prefix.
const KNOWN_MODEL_WINDOWS: Array<[string, number]> = [
  ['gpt-4.1', 1_000_000],
  ['gpt-4o', 128_000],
  ['gpt-5', 400_000],
  ['o1', 200_000],
  ['o3', 200_000],
  ['o4', 200_000],
  ['claude', 200_000],
  ['deepseek', 128_000],
  ['kimi', 128_000],
  ['minimax', 128_000],
]

export const contextWindowForModel = (model: string | null | undefined): number => {
  const normalized = model?.trim().toLowerCase() ?? ''
  if (!normalized) return DEFAULT_CONTEXT_WINDOW_TOKENS
  let best: { prefix: string; window: number } | null = null
  for (const [prefix, window] of KNOWN_MODEL_WINDOWS) {
    if (!normalized.startsWith(prefix)) continue
    if (!best || prefix.length > best.prefix.length) best = { prefix, window }
  }
  return best?.window ?? DEFAULT_CONTEXT_WINDOW_TOKENS
}

/** The plan cannot be built: the input describes a request no model can read. */
export class ContextPlanError extends Error {
  override readonly name = 'ContextPlanError'
}

export type ContextPlanInput = {
  model?: string | null
  /** A window the product discovered for this model; wins over the table. */
  windowTokens?: number
  toolSchemaTokens: number
  /** Room kept for the answer; default `min(16_384, floor(window × 0.08))`. */
  outputReserveTokens?: number
  /** The most conversation ever accumulated across runs; default none. */
  accumulationCapTokens?: number
}

/**
 * What a compaction reads from a plan. A consumer that pins its own numbers
 * supplies exactly these three; `buildContextPlan` returns them inside a full
 * {@link ContextPlan}.
 */
export type ContextThresholds = {
  /** Tokens available to the transcript once tool schemas are accounted for. */
  availableTokens: number
  /** Compaction fires when the transcript passes this. */
  triggerTokens: number
  /** Rebuild target for a compaction pass. */
  targetTokens: number
}

export type ContextPlan = ContextThresholds & {
  /** U: the usable window after the estimate margin. */
  totalTokens: number
  /** R: the answer's room. */
  outputReserveTokens: number
  /** I = U − R: what the request may hold, schemas included. */
  inputTokens: number
  /** The boundary between runs: the trigger, capped by the accumulation cap. */
  conversationTriggerTokens: number
  /** The boundary between runs: the target, capped by half the accumulation cap. */
  conversationTargetTokens: number
}

const isCount = (value: number): boolean => Number.isFinite(value) && value >= 0

export const defaultOutputReserveTokens = (windowTokens: number): number =>
  Math.min(MAX_OUTPUT_RESERVE_TOKENS, Math.floor(windowTokens * OUTPUT_RESERVE_FRACTION))

/**
 * One arithmetic for the window: U = floor(W × 0.85), I = U − R, A = I − S,
 * trigger = floor(A × 0.75), target = floor(A × 0.5); the conversation's
 * boundary is the same pair under the accumulation cap. Throws
 * {@link ContextPlanError} when the schemas take more than three quarters of
 * the input budget, or when a number makes no sense — never floors over it.
 */
export const buildContextPlan = (input: ContextPlanInput): ContextPlan => {
  const window = input.windowTokens ?? contextWindowForModel(input.model)
  if (!isCount(window) || window <= 0) {
    throw new ContextPlanError(`context window must be a positive number, got ${String(window)}`)
  }
  if (!isCount(input.toolSchemaTokens)) {
    throw new ContextPlanError(`toolSchemaTokens must be a non-negative number, got ${String(input.toolSchemaTokens)}`)
  }
  const totalTokens = Math.floor(window * CONTEXT_ESTIMATE_SAFETY_FACTOR)
  const outputReserveTokens = input.outputReserveTokens ?? defaultOutputReserveTokens(window)
  if (!isCount(outputReserveTokens) || outputReserveTokens >= totalTokens) {
    throw new ContextPlanError(
      `outputReserveTokens must be between 0 and the usable window (${totalTokens}), got ${String(outputReserveTokens)}`,
    )
  }
  const inputTokens = totalTokens - outputReserveTokens
  if (input.toolSchemaTokens > inputTokens * MAX_SCHEMA_SHARE_OF_INPUT) {
    throw new ContextPlanError(
      `tool schemas (${input.toolSchemaTokens} tokens) exceed ${MAX_SCHEMA_SHARE_OF_INPUT * 100}% of the input budget (${inputTokens})`,
    )
  }
  const availableTokens = inputTokens - input.toolSchemaTokens
  const triggerTokens = Math.floor(availableTokens * CONTEXT_TRIGGER_FRACTION)
  const targetTokens = Math.floor(availableTokens * CONTEXT_TARGET_FRACTION)
  const cap = input.accumulationCapTokens
  if (cap !== undefined && (!isCount(cap) || cap <= 0)) {
    throw new ContextPlanError(`accumulationCapTokens must be a positive number, got ${String(cap)}`)
  }
  return {
    availableTokens,
    conversationTargetTokens: cap === undefined ? targetTokens : Math.min(targetTokens, Math.floor(cap / 2)),
    conversationTriggerTokens: cap === undefined ? triggerTokens : Math.min(triggerTokens, cap),
    inputTokens,
    outputReserveTokens,
    targetTokens,
    totalTokens,
    triggerTokens,
  }
}

// Compaction costs a model call, so it is rate-limited within a run: at least
// two iterations between attempts, and a hard attempt ceiling.
export const COMPACTION_ITERATION_COOLDOWN = 2
export const MAX_COMPACTIONS_PER_RUN = 6

export type CompactionGovernor = {
  shouldAttempt: (input: { iteration: number; transcriptTokens: number }) => boolean
  recordAttempt: (iteration: number) => void
}

export const createCompactionGovernor = (plan: Pick<ContextThresholds, 'triggerTokens'>): CompactionGovernor => {
  let attempts = 0
  let lastAttemptIteration = -Infinity
  return {
    recordAttempt: (iteration) => {
      attempts += 1
      lastAttemptIteration = iteration
    },
    shouldAttempt: ({ iteration, transcriptTokens }) =>
      transcriptTokens > plan.triggerTokens
      && attempts < MAX_COMPACTIONS_PER_RUN
      && iteration - lastAttemptIteration >= COMPACTION_ITERATION_COOLDOWN,
  }
}
