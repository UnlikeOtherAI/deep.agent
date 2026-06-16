import { randomUUID } from 'node:crypto'

import { rankMemoryRecords, samePrincipal } from './recall.js'
import { MemoryReadSchema, MemoryWriteSchema } from './store.js'
import type {
  MemoryQuery,
  MemoryRead,
  MemoryRecord,
  MemorySearchHit,
  MemoryStore,
  MemoryWrite,
} from './store.js'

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
      freshness: { writtenAt: now, lastVerifiedAt: null },
      importance: parsed.importance ?? 0.5,
      metadata: parsed.metadata ?? {},
    }
    this.records.set(record.id, record)
    return Promise.resolve(record)
  }

  read(input: MemoryRead): Promise<MemoryRecord | null> {
    const parsed = MemoryReadSchema.parse(input)
    const record = this.records.get(parsed.id)
    if (
      !record ||
      record.namespace !== parsed.namespace ||
      !samePrincipal(record.principal, parsed.principal)
    ) {
      return Promise.resolve(null)
    }
    return Promise.resolve(record)
  }

  search(query: MemoryQuery): Promise<MemorySearchHit[]> {
    return Promise.resolve(rankMemoryRecords(this.records.values(), query))
  }
}
