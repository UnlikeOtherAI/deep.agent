/**
 * The learning-evaluation engine: fixture schema, deterministic world engine,
 * sealed assertion interpreter and result-record schemas. Product-free: a
 * product supplies its fixtures, their transition rules and an adapter that
 * runs its own agent against the world. See docs/self-improving.md.
 */

export {
  learningFixtureSchema,
  verifierAssertionSchema,
  knownAssertionSchema,
  KNOWN_ASSERTION_TYPES,
  type LearningFixture,
  type FixtureTool,
  type LearningEpisode,
  type HeldoutTask,
  type TranscriptStep,
  type EventMatcher,
  type VerifierAssertion,
  type KnownVerifierAssertion,
} from './fixture-schema.js'

export { validateArguments, type ArgumentSchema } from './argument-schema.js'

export {
  createWorld,
  errorResponse,
  type World,
  type WorldState,
  type WorldRules,
  type ToolRule,
  type ToolRuleContext,
  type ToolResponse,
  type WorldLogEntry,
  type WorldEvidence,
  type CreateWorldOptions,
} from './world-engine.js'

export { evaluateAssertions } from './assertion-interpreter.js'
export type { TaskEvidence, MemoryStoreScan } from './evidence.js'

export {
  assertionResultSchema,
  learningResultRecordSchema,
  learningRunManifestSchema,
  learningCostsSchema,
  ASSERTION_VERDICTS,
  EXECUTION_STATUSES,
  type AssertionResult,
  type AssertionVerdict,
  type LearningResultRecord,
  type LearningRunManifest,
} from './result-record.js'
