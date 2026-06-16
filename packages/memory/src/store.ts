import { z } from 'zod'

import {
  ClassificationSchema,
  ProvenanceSchema,
} from './classification.js'

/**
 * The principal a memory belongs to, in remember.ninja's namespacing terms
 * (docs/memory.md): memory is keyed `{product}/{org|team|user}`. `@deep/identity`
 * owns the full Principal; the store only needs the scope tuple to namespace and
 * to scope reads by `(allowed classifications ∩ principal)`.
 */
export const MemoryPrincipalSchema = z.object({
  organization: z.string().nullable().optional(),
  team: z.string().nullable().optional(),
  user: z.string(),
})
export type MemoryPrincipal = z.infer<typeof MemoryPrincipalSchema>

/** Freshness metadata (docs/memory.md): written-at + last-verified → staleness. */
export const FreshnessSchema = z.object({
  writtenAt: z.string(),
  lastVerifiedAt: z.string().nullable().optional(),
})
export type Freshness = z.infer<typeof FreshnessSchema>

/** A write into memory. Every write MUST carry classification + provenance. */
export const MemoryWriteSchema = z.object({
  namespace: z.string().min(1),
  principal: MemoryPrincipalSchema,
  content: z.string().min(1),
  classification: ClassificationSchema,
  provenance: ProvenanceSchema,
  importance: z.number().min(0).max(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})
export type MemoryWrite = z.infer<typeof MemoryWriteSchema>

/** A stored, retrievable memory record. */
export const MemoryRecordSchema = z.object({
  id: z.string().min(1),
  namespace: z.string().min(1),
  principal: MemoryPrincipalSchema,
  content: z.string().min(1),
  classification: ClassificationSchema,
  provenance: ProvenanceSchema,
  freshness: FreshnessSchema,
  importance: z.number().min(0).max(1),
  metadata: z.record(z.string(), z.unknown()).default({}),
})
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>

/** A read request. Reads are always scoped by namespace + principal. */
export const MemoryReadSchema = z.object({
  namespace: z.string().min(1),
  principal: MemoryPrincipalSchema,
  id: z.string().min(1),
})
export type MemoryRead = z.infer<typeof MemoryReadSchema>

/** A search query, scoped by namespace + principal and allowed classifications. */
export const MemoryQuerySchema = z.object({
  namespace: z.string().min(1),
  principal: MemoryPrincipalSchema,
  query: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional(),
  /**
   * The classifications the caller is allowed to read. Reads are scoped by
   * `(allowed classifications ∩ principal)`; omit to allow all.
   */
  allowedClassifications: z.array(ClassificationSchema).optional(),
})
export type MemoryQuery = z.infer<typeof MemoryQuerySchema>

/** A ranked search hit. */
export type MemorySearchHit = {
  record: MemoryRecord
  score: number
}

/**
 * The deep.agent memory contract (docs/memory.md): `read` / `write` / `search`
 * by `{namespace, principal}`. Stores may be local JSON today or hosted later,
 * but they must preserve namespacing, classification and provenance rules.
 */
export interface MemoryStore {
  /** Persist a classified, provenanced memory. Returns the stored record. */
  write(write: MemoryWrite): Promise<MemoryRecord>
  /** Fetch a single memory by id within a namespace and principal, or null. */
  read(input: MemoryRead): Promise<MemoryRecord | null>
  /** Ranked, classification-scoped recall. */
  search(query: MemoryQuery): Promise<MemorySearchHit[]>
}
