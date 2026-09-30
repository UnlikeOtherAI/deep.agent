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

// Canonical service contract; request-bound authority is supplied by the product.
// This is deliberately not an adapter to the local MemoryStore interface.
export {
  RememberLearningClient,
  RememberLearningError,
  type LearningEndpoint,
  type LearningInput,
  type LearningOutput,
} from '@remember-ninja/learning'
