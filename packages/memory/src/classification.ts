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
