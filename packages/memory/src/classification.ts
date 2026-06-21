import { z } from 'zod'

/**
 * The classification wall (docs/identity-and-data-separation.md). Every stored
 * fact carries a classification, assigned at ingestion from its origin. The wall
 * is a one-way membrane: data flows only toward *more* restriction, never
 * auto-loosened, and any derived artifact inherits the most restrictive
 * classification of its inputs (taint propagation).
 *
 * The Nessie origin used a channel/team/project `visibility` enum; per the
 * EXTRACTION plan that channel tier is collapsed into this four-level wall.
 */
export const ClassificationSchema = z.enum([
  'PUBLIC',
  'LICENSED',
  'TENANT',
  'RESTRICTED',
])
export type Classification = z.infer<typeof ClassificationSchema>

/** Ordering from least to most restrictive — used to enforce the membrane. */
const CLASSIFICATION_ORDER: Record<Classification, number> = {
  PUBLIC: 0,
  LICENSED: 1,
  TENANT: 2,
  RESTRICTED: 3,
}

/** The most restrictive of a set of classifications (taint propagation). */
export const mostRestrictive = (
  classifications: readonly Classification[],
): Classification => {
  let winner: Classification = 'PUBLIC'
  for (const current of classifications) {
    if (CLASSIFICATION_ORDER[current] > CLASSIFICATION_ORDER[winner]) {
      winner = current
    }
  }
  return winner
}

/** True when `candidate` is at least as restrictive as `floor`. */
export const isAtLeastAsRestrictive = (
  candidate: Classification,
  floor: Classification,
): boolean => CLASSIFICATION_ORDER[candidate] >= CLASSIFICATION_ORDER[floor]

/**
 * Provenance of a stored memory (docs/memory.md). Agent-written memory is the
 * dangerous class: an `inferred-by-model` item must never be treated as a
 * confirmed fact, so provenance travels with every write and is surfaced on
 * recall.
 */
export const ProvenanceSchema = z.enum([
  'observed-from-source',
  'inferred-by-model',
  'confirmed-by-user',
  'imported',
])
export type Provenance = z.infer<typeof ProvenanceSchema>

/**
 * The trust label of the content that produced a memory — the WRITE-side taint
 * marker that the recall fence honours (U6 write-provenance gate; pairs with
 * U1's recall relocation). It records *where the content came from*, not what
 * the caller asserts about it:
 *
 * - `first-party-trusted` — content originated from a first-party trusted source
 *   (the system itself, or text the user literally confirmed). Only such a write
 *   may carry a verified-observation provenance.
 * - `untrusted-derived` — content was derived from untrusted input (tool / report
 *   / connector / world data the run consumed). It is **tainted**: it can never
 *   be persisted as a verified observation, and recall treats it at lower
 *   authority.
 *
 * Fail-safe: when the source cannot be proven first-party, it defaults to
 * `untrusted-derived` (the lower-trust class).
 */
export const MemorySourceSchema = z.enum(['first-party-trusted', 'untrusted-derived'])
export type MemorySource = z.infer<typeof MemorySourceSchema>

/** The safe default when a write's source cannot be proven first-party. */
export const DEFAULT_MEMORY_SOURCE: MemorySource = 'untrusted-derived'

/** True when a memory's source makes it tainted (untrusted-derived). */
export const isTaintedSource = (source: MemorySource): boolean =>
  source === 'untrusted-derived'

/**
 * Provenance classes that assert a *verified observation* — a claim the model
 * may not self-authorize. A model-inferred claim derived from untrusted content
 * must never be persisted as one of these; the write gate downgrades or rejects.
 */
const VERIFIED_OBSERVATION_PROVENANCES: ReadonlySet<Provenance> = new Set<Provenance>([
  'observed-from-source',
  'confirmed-by-user',
])

/** True when a provenance asserts a verified observation (vs. an inference). */
export const isVerifiedObservationProvenance = (provenance: Provenance): boolean =>
  VERIFIED_OBSERVATION_PROVENANCES.has(provenance)
