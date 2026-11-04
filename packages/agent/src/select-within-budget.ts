/**
 * Whole-record selection inside a token budget.
 *
 * Items are considered in caller order and are either kept whole or omitted
 * with a reason; nothing is ever truncated, so a qualification, precondition
 * or source ID can never be cut off mid-record. Ranking is the caller's job:
 * sort `items` before calling. An item that does not fit is skipped and the
 * scan continues, so a later, smaller item may still be kept.
 */

export type BudgetOmissionReason = 'budget' | 'floor'

export type BudgetSelectionOptions<T> = {
  /** Inclusive ceiling for `tokens` (base plus every kept item). */
  budgetTokens: number
  /**
   * Tokens the item adds. `kept` is the selection so far, for callers whose
   * cost depends on what is already rendered (a whole-prompt counter returns
   * `count(kept + item) − count(kept)`, which keeps the sum exact).
   */
  estimate: (item: T, kept: readonly T[]) => number
  /** Tokens already spent before any item, such as fixed framing. Defaults to 0. */
  baseTokens?: number
  /** Items scoring below this floor are omitted before they cost anything. Requires `score`. */
  minScore?: number
  score?: (item: T) => number
}

export type BudgetSelection<T> = {
  kept: T[]
  omitted: Array<{ item: T; reason: BudgetOmissionReason }>
  /** Base tokens plus the estimate of every kept item. */
  tokens: number
}

const assertTokenCount = (name: string, value: number): void => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number`)
  }
}

export const selectWithinBudget = <T>(
  items: readonly T[],
  options: BudgetSelectionOptions<T>,
): BudgetSelection<T> => {
  assertTokenCount('budgetTokens', options.budgetTokens)
  const baseTokens = options.baseTokens ?? 0
  assertTokenCount('baseTokens', baseTokens)
  if (options.minScore !== undefined && options.score === undefined) {
    throw new TypeError('minScore requires a score function')
  }

  const kept: T[] = []
  const omitted: BudgetSelection<T>['omitted'] = []
  let tokens = baseTokens
  for (const item of items) {
    if (options.minScore !== undefined && options.score !== undefined) {
      const score = options.score(item)
      if (!Number.isFinite(score)) throw new RangeError('score must return a finite number')
      if (score < options.minScore) {
        omitted.push({ item, reason: 'floor' })
        continue
      }
    }
    const cost = options.estimate(item, kept)
    assertTokenCount('estimate', cost)
    if (tokens + cost <= options.budgetTokens) {
      kept.push(item)
      tokens += cost
    } else omitted.push({ item, reason: 'budget' })
  }
  return { kept, omitted, tokens }
}
