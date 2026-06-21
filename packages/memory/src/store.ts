import { z } from 'zod'

import {
  ClassificationSchema,
  MemorySourceSchema,
  ProvenanceSchema,
  isTaintedSource,
  type Classification,
  type MemorySource,
  type Provenance,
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

/**
 * A taint-trail reference: which run / tool-call / report a memory was distilled
 * from. Carried so a poisoned memory can be traced to its source and bulk-revoked,
 * and so recall can down-rank memory derived from untrusted bodies.
 */
export const MemoryDerivationSchema = z.object({
  /** The run that produced this memory, if known. */
  runId: z.string().min(1).optional(),
  /** Tool-call ids whose (untrusted) output fed this memory. */
  toolCallIds: z.array(z.string().min(1)).optional(),
  /** Free-form source ids (e.g. DeepWater report ids) this memory absorbed. */
  sourceRefs: z.array(z.string().min(1)).optional(),
})
export type MemoryDerivation = z.infer<typeof MemoryDerivationSchema>

/**
 * A write into memory. Every write MUST carry classification + provenance, and a
 * `source` trust label (the U6 write-provenance taint marker). `source` defaults
 * to the safe (`untrusted-derived`) class when the caller cannot prove the
 * content is first-party — so an omitted label can never silently become a
 * verified observation.
 */
export const MemoryWriteSchema = z.object({
  namespace: z.string().min(1),
  principal: MemoryPrincipalSchema,
  content: z.string().min(1),
  classification: ClassificationSchema,
  provenance: ProvenanceSchema,
  /** Trust label of the content (fail-safe default: `untrusted-derived`). */
  source: MemorySourceSchema.default('untrusted-derived'),
  /** Taint trail back to the untrusted inputs this memory was distilled from. */
  derivedFrom: MemoryDerivationSchema.optional(),
  importance: z.number().min(0).max(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})
export type MemoryWrite = z.input<typeof MemoryWriteSchema>
/** The write after defaults are applied (`source` always present). */
export type ParsedMemoryWrite = z.output<typeof MemoryWriteSchema>

/** A stored, retrievable memory record. */
export type MemoryRecord = {
  id: string
  namespace: string
  principal: MemoryPrincipal
  content: string
  classification: Classification
  provenance: Provenance
  /** The trust label of the content this memory was distilled from. */
  source: MemorySource
  /**
   * Derived from `source`: `true` when the content came from untrusted input.
   * The recall fence (U1) reads this to down-rank / fence tainted memory. Not
   * caller-asserted — computed at write time so it cannot be spoofed.
   */
  tainted: boolean
  /** Taint trail back to the untrusted inputs this memory was distilled from. */
  derivedFrom: MemoryDerivation | null
  freshness: Freshness
  importance: number
  metadata: Record<string, unknown>
}

/** Build the stored fields a record derives from a parsed write (taint marker). */
export const recordTrustFields = (
  write: ParsedMemoryWrite,
): { source: MemorySource; tainted: boolean; derivedFrom: MemoryDerivation | null } => ({
  source: write.source,
  tainted: isTaintedSource(write.source),
  derivedFrom: write.derivedFrom ?? null,
})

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
 * by `{namespace, principal}`. The concrete backing is remember.ninja's API; the
 * `@deep/memory` package wraps it with the namespacing + classification rules.
 */
export interface MemoryStore {
  /** Persist a classified, provenanced memory. Returns the stored record. */
  write(write: MemoryWrite): Promise<MemoryRecord>
  /** Fetch a single memory by id within a namespace, or null. */
  read(input: { namespace: string; id: string }): Promise<MemoryRecord | null>
  /** Ranked, classification-scoped recall. */
  search(query: MemoryQuery): Promise<MemorySearchHit[]>
}
