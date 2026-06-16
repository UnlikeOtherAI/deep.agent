import { MemoryQuerySchema } from './store.js'
import type {
  MemoryPrincipal,
  MemoryQuery,
  MemoryRecord,
  MemorySearchHit,
} from './store.js'

/** A scope key isolating one principal's memory inside a namespace. */
export const principalKey = (principal: MemoryPrincipal): string =>
  [principal.organization ?? 'none', principal.team ?? 'none', principal.user].join('/')

export const samePrincipal = (
  left: MemoryPrincipal,
  right: MemoryPrincipal,
): boolean => principalKey(left) === principalKey(right)

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0)

/**
 * Lexical-overlap score in [0, 1]: the share of distinct query tokens that
 * appear in the record. This keeps local memory deterministic and testable.
 */
const overlapScore = (queryTokens: string[], content: string): number => {
  if (queryTokens.length === 0) return 0
  const haystack = new Set(tokenize(content))
  const distinctQuery = new Set(queryTokens)
  let hits = 0
  for (const token of distinctQuery) {
    if (haystack.has(token)) hits += 1
  }
  return hits / distinctQuery.size
}

export const rankMemoryRecords = (
  records: Iterable<MemoryRecord>,
  query: MemoryQuery,
): MemorySearchHit[] => {
  const parsed = MemoryQuerySchema.parse(query)
  const allowed = parsed.allowedClassifications
    ? new Set(parsed.allowedClassifications)
    : null
  const queryTokens = tokenize(parsed.query)
  const limit = parsed.limit ?? 10

  const hits: MemorySearchHit[] = []
  for (const record of records) {
    if (record.namespace !== parsed.namespace) continue
    if (!samePrincipal(record.principal, parsed.principal)) continue
    if (allowed && !allowed.has(record.classification)) continue

    const lexical = overlapScore(queryTokens, record.content)
    if (lexical <= 0) continue
    // Blend lexical match with importance so outcome-weighted records rank up.
    const score = lexical * 0.8 + record.importance * 0.2
    hits.push({ record, score })
  }

  hits.sort((left, right) => right.score - left.score)
  return hits.slice(0, limit)
}
