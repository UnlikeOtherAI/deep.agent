// The sticky tool set: two pure functions over ids and sizes.
//
// A tool array that changes between calls breaks a provider's cached prefix,
// so the set a run holds is fixed before its first call (`seedToolSet`) and
// shrinks only at a conversation boundary, by recency (`shrinkToolSet`). The
// product owns what an id is, how a set is serialized and measured, and which
// ids are never candidates; this module owns the order in which requests are
// admitted and the rule by which a set shrinks.

export type ToolSetBudget = { bytes: number; tokens: number; maxOperations?: number }
export type ToolSetSize = { bytes: number; tokens: number }

const within = (size: ToolSetSize, count: number, budget: ToolSetBudget): boolean =>
  size.bytes <= budget.bytes
  && size.tokens <= budget.tokens
  && (budget.maxOperations === undefined || count <= budget.maxOperations)

export type ToolSetRequest = {
  ids: readonly string[]
  /** Where the request came from; kept per admitted id. */
  source: string
  /** A restored set: admitted first, within the full budget. */
  restore?: boolean
}

export type ToolSetDrop = { id: string; source: string; reason: 'budget' | 'unknown' }

export type SeededToolSet = {
  /** The seeded ids, in admission order. */
  ids: string[]
  bySource: Record<string, string[]>
  /** Every id this call admitted: released only at a boundary, never by the model. */
  pinned: string[]
  dropped: ToolSetDrop[]
}

/**
 * Seed a run's tool set. Restores are admitted first, in request order,
 * within the full budget; every other request follows, in request order,
 * within the seed budget — filling only what the restores left. A set that
 * already holds ids (a crash restore) is returned as it is: seeding is a
 * no-op then. Ids are deduplicated; an id the product does not know is
 * dropped as `unknown`, one the budget refuses as `budget`.
 */
export const seedToolSet = (input: {
  current: ReadonlySet<string>
  requests: ReadonlyArray<ToolSetRequest>
  known: (id: string) => boolean
  sizeOf: (ids: readonly string[]) => ToolSetSize
  fullBudget: ToolSetBudget
  seedBudget: ToolSetBudget
}): SeededToolSet => {
  if (input.current.size > 0) return { bySource: {}, dropped: [], ids: [...input.current], pinned: [] }

  const ids: string[] = []
  const bySource: Record<string, string[]> = {}
  const dropped: ToolSetDrop[] = []
  const admitted = new Set<string>()

  const admit = (request: ToolSetRequest, budget: ToolSetBudget): void => {
    for (const id of request.ids) {
      if (admitted.has(id)) continue
      if (!input.known(id)) {
        dropped.push({ id, reason: 'unknown', source: request.source })
        continue
      }
      const candidate = [...ids, id]
      if (!within(input.sizeOf(candidate), candidate.length, budget)) {
        dropped.push({ id, reason: 'budget', source: request.source })
        continue
      }
      ids.push(id)
      admitted.add(id)
      ;(bySource[request.source] ??= []).push(id)
    }
  }

  for (const request of input.requests) if (request.restore) admit(request, input.fullBudget)
  for (const request of input.requests) if (!request.restore) admit(request, input.seedBudget)

  return { bySource, dropped, ids, pinned: [...ids] }
}

/**
 * Shrink a set at a conversation boundary. Every id with no call since the
 * watermark goes first; then, while the set still exceeds the budget, the
 * least recently called. Ids in `never` are kept whatever their recency and
 * are never dropped. Order is the caller's.
 */
export const shrinkToolSet = (input: {
  ids: readonly string[]
  /** Epoch ms of each id's last call; absent = never called. */
  lastCalledAt: ReadonlyMap<string, number>
  /** The watermark: calls before it do not count. */
  since: number
  budget: ToolSetBudget
  sizeOf: (ids: readonly string[]) => ToolSetSize
  never: ReadonlySet<string>
}): { kept: string[]; dropped: string[] } => {
  const dropped: string[] = []
  const kept = input.ids.filter((id) => {
    if (input.never.has(id)) return true
    const calledAt = input.lastCalledAt.get(id)
    if (calledAt !== undefined && calledAt >= input.since) return true
    dropped.push(id)
    return false
  })

  while (!within(input.sizeOf(kept), kept.length, input.budget)) {
    let oldest: { id: string; index: number; calledAt: number } | null = null
    kept.forEach((id, index) => {
      if (input.never.has(id)) return
      const calledAt = input.lastCalledAt.get(id)!
      if (!oldest || calledAt < oldest.calledAt) oldest = { calledAt, id, index }
    })
    if (!oldest) break
    const { id, index } = oldest as { id: string; index: number }
    kept.splice(index, 1)
    dropped.push(id)
  }

  return { dropped, kept }
}
