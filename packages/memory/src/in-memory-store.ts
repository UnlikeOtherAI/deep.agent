import { randomUUID } from 'node:crypto'

import { MemoryWriteSchema, MemoryQuerySchema, recordTrustFields } from './store.js'
import type {
  MemoryPrincipal,
  MemoryQuery,
  MemoryRecord,
  MemorySearchHit,
  MemoryStore,
  MemoryWrite,
} from './store.js'

/** A scope key isolating one principal's memory inside a namespace. */
const principalKey = (principal: MemoryPrincipal): string =>
  [principal.organization ?? '∅', principal.team ?? '∅', principal.user].join('/')

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0)

/**
 * Lexical-overlap score in [0, 1]: the share of distinct query tokens that
 * appear in the record. A deliberately simple stand-in for remember.ninja's
 * embedding recall — enough to make `search` deterministic and testable.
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

/**
 * In-process `MemoryStore` for tests and local development. Enforces the same
 * namespace + principal isolation and classification-scoped reads as the real
 * adapter, with no network or database.
 */
export class InMemoryStore implements MemoryStore {
  private readonly records = new Map<string, MemoryRecord>()

  write(write: MemoryWrite): Promise<MemoryRecord> {
    const parsed = MemoryWriteSchema.parse(write)
    const now = new Date().toISOString()
    const record: MemoryRecord = {
      id: randomUUID(),
      namespace: parsed.namespace,
      principal: parsed.principal,
      content: parsed.content,
      classification: parsed.classification,
      provenance: parsed.provenance,
      ...recordTrustFields(parsed),
      freshness: { writtenAt: now, lastVerifiedAt: null },
      importance: parsed.importance ?? 0.5,
      metadata: parsed.metadata ?? {},
    }
    this.records.set(record.id, record)
    return Promise.resolve(record)
  }

  read(input: { namespace: string; id: string }): Promise<MemoryRecord | null> {
    const record = this.records.get(input.id)
    if (!record || record.namespace !== input.namespace) {
      return Promise.resolve(null)
    }
    return Promise.resolve(record)
  }

  search(query: MemoryQuery): Promise<MemorySearchHit[]> {
    const parsed = MemoryQuerySchema.parse(query)
    const scope = principalKey(parsed.principal)
    const allowed = parsed.allowedClassifications
      ? new Set(parsed.allowedClassifications)
      : null
    const queryTokens = tokenize(parsed.query)
    const limit = parsed.limit ?? 10

    const hits: MemorySearchHit[] = []
    for (const record of this.records.values()) {
      if (record.namespace !== parsed.namespace) continue
      if (principalKey(record.principal) !== scope) continue
      if (allowed && !allowed.has(record.classification)) continue

      const lexical = overlapScore(queryTokens, record.content)
      if (lexical <= 0) continue
      // Blend lexical match with importance so outcome-weighted records rank up.
      const score = lexical * 0.8 + record.importance * 0.2
      hits.push({ record, score })
    }

    hits.sort((left, right) => right.score - left.score)
    return Promise.resolve(hits.slice(0, limit))
  }
}
