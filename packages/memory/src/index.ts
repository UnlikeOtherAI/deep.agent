// Re-export `z` so consumers share this package's exact zod copy (one brand).
// Schemas built with this `z` validate against the same runtime classes the
// SDK uses; mixing a second zod install yields "two zod brands" failures.
export { z } from 'zod'

export {
  ClassificationSchema,
  ProvenanceSchema,
  MemorySourceSchema,
  DEFAULT_MEMORY_SOURCE,
  mostRestrictive,
  isAtLeastAsRestrictive,
  isTaintedSource,
  isVerifiedObservationProvenance,
  type Classification,
  type Provenance,
  type MemorySource,
} from './classification.js'

export {
  MemoryPrincipalSchema,
  MemoryWriteSchema,
  MemoryDerivationSchema,
  MemoryQuerySchema,
  FreshnessSchema,
  recordTrustFields,
  type MemoryStore,
  type MemoryPrincipal,
  type MemoryWrite,
  type ParsedMemoryWrite,
  type MemoryDerivation,
  type MemoryRecord,
  type MemoryQuery,
  type MemorySearchHit,
  type Freshness,
} from './store.js'

export { InMemoryStore } from './in-memory-store.js'

// Products that use Remember import its canonical @remember-ninja/learning
// client directly. A pure memory/context consumer must not fetch a service SDK.
