// Re-export `z` so a consumer can `import { z } from '@deep/agent'` and build
// tool schemas against the SDK's exact zod copy — sidestepping the "two zod
// brands" failure that forced consumers to `link:`-pin zod (docs/usage.md).
// Explicit, so it wins over the `export *` re-exports below.
export { z } from 'zod'

export {
  admitContextBlock, assembleContextManifest, createContextManifest, ContextManifestError,
  hashContextContent, protectedContextHash, validateContextManifest, validateContextProtocol,
  type ContextAssemblyInput, type ContextBlock, type ContextBlockKind, type ContextManifest,
  type ContextRetention, type ContextScope, type ContextSource, type ContextStrategy, type ContextTrust,
} from './context-manifest.js'

export {
  applyManagedContextEdit, inspectManagedContext,
  type ManagedContextEdit, type ManagedContextEditInput, type ManagedContextSelection,
  type ManagedContextSourceText,
} from './managed-context.js'

export {
  createAgent,
  childRunInput,
  type Agent,
  type CreateAgentConfig,
  type GatePolicy,
  type RunInput,
  type RunResult,
  type RunToolCall,
  type RunMemoryWrite,
  type RunInvocationMetadata,
} from './agent.js'

export { type ParentRunInvocation, type RunIdentity } from './run-identity.js'

export {
  createDelegationAuditEdge,
  redactDelegationAuditValue,
  MAX_AUDIT_PREVIEW_CHARS,
  MAX_GRANTED_TOOLS,
  MAX_PAID_REFERENCES,
  type DelegationAuditDetails,
  type DelegationAuditEdge,
} from './delegation-audit.js'

export {
  assemble,
  fenceUntrusted,
  MAX_RECALL_CHARS_PER_RECORD,
  MAX_RECALL_CHARS_TOTAL,
  type AssembleParts,
  type AssembledMessages,
} from './prompt-assembly.js'

export {
  cacheMarkerPlan,
  layoutPrompt,
  promptCacheKey,
  skillInstructionsSection,
  SKILL_INSTRUCTIONS_TAG,
  type CacheMarkerPlan,
  type PlacedSegment,
  type PromptLayout,
  type PromptSegment,
  type RequestShape,
  type SegmentStability,
} from './prompt-layout.js'

export {
  ToolRegistry,
  defineTool,
  type ToolDefinition,
  type ToolSpec,
  type ToolContext,
  type ToolEffect,
  type ToolDispatchOutcome,
  type ToolRunResult,
} from './tools.js'

export {
  runAgenticLoop,
  DEFAULT_BUDGET,
  type BudgetLimits,
  type BudgetExhaustionReason,
  type LoopCallbacks,
  type LoopResult,
  type ExecuteToolFn,
} from './agentic-loop.js'

export {
  meterSpend,
  shouldWindDown,
  ZERO_SPEND,
  BUDGET_HEADROOM_FRACTION,
  WIND_DOWN_FRACTION,
  DEFAULT_CACHE_READ_WEIGHT,
  type SpendTotals,
  type BudgetUsage,
} from './loop-budget.js'

export {
  buildContextPlan,
  contextWindowForModel,
  createCompactionGovernor,
  defaultOutputReserveTokens,
  ContextPlanError,
  CONTEXT_ESTIMATE_SAFETY_FACTOR,
  CONTEXT_TRIGGER_FRACTION,
  CONTEXT_TARGET_FRACTION,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  MAX_OUTPUT_RESERVE_TOKENS,
  MAX_SCHEMA_SHARE_OF_INPUT,
  OUTPUT_RESERVE_FRACTION,
  type ContextPlan,
  type ContextPlanInput,
  type ContextThresholds,
  type CompactionGovernor,
} from './context-window.js'

export {
  checkEach,
  checkQuestions,
  excerpt,
  pickOne,
  pickQuestion,
  readChecks,
  readPick,
  DEFAULT_CHECK_CONCURRENCY,
  EXCERPT_MARKER,
  PICK_NONE,
  type ChoiceAnswer,
  type ChoiceDecider,
  type ChoiceQuestion,
  type CheckItem,
  type CheckSide,
  type CheckVerdict,
  type DecisionChoice,
  type DecisionLimits,
  type DecisionMeasure,
  type DecisionOutcome,
  type DecisionResponse,
  type DecisionUnavailableReason,
  type PickOption,
} from './decisions.js'

export {
  rank,
  DEFAULT_RANK_BATCH_SIZE,
  type RankCandidate,
  type RankResult,
} from './decisions-rank.js'

export {
  packDecisionRequests,
  runDecisionRequests,
  type DecisionRequest,
  type DecisionRun,
  type PackedDecisions,
} from './decision-requests.js'

export {
  seedToolSet,
  shrinkToolSet,
  type SeededToolSet,
  type ToolSetBudget,
  type ToolSetDrop,
  type ToolSetRequest,
  type ToolSetSize,
} from './tool-set.js'

export {
  runContextCompaction,
  compactContext,
  selectCompactionSlice,
  buildCompactionPrompt,
  buildCompactedMessages,
  collectSourceUrls,
  finishCompaction,
  isCompactionNote,
  COMPACTION_EXCERPT_CHARS,
  COMPACTION_NOTE_MARKER,
  COMPACTION_NOTE_FENCE_TAG,
  type CompactionSlice,
  type CompactionSliceOptions,
  type ContextCompactionResult,
} from './context-compaction.js'

export {
  applyPruneDecisions,
  applyPruneVerdicts,
  isPruneMarker,
  pruneThenNote,
  selectPrunableItems,
  DEFAULT_PRUNE_THRESHOLDS,
  MAX_PRUNED_SOURCE_URLS,
  PRUNE_EXCERPT_CHARS,
  PRUNE_MARKER_PREFIX,
  PRUNE_PROTECT_NEWEST,
  PRUNE_TRUNCATE_HEAD_CHARS,
  PRUNE_WHOLE_ITEM_BYTES,
  PRUNED_SOURCES_FENCE_TAG,
  type PruneDecider,
  type PruneDecision,
  type PruneItem,
  type PruneKeep,
  type PruneKind,
  type PruneMethod,
  type PruneState,
  type PruneThenNoteResult,
  type PruneThresholds,
  type PruneVerdict,
} from './context-pruning.js'

// Deterministic injection-eval harness (no LLM, no network) — fixtures + a
// stub-driven loop runner that proves the loop's injection resistance. Exported
// so a consuming product (DeepSignal) can reuse the Flow-2 fixtures + the
// `<untrusted_tool_output>` fence tag in its own golden tests.
export {
  runEval,
  ScriptedStubModel,
  buildPoisonedDeepWaterReport,
  buildBenignDeepWaterReport,
  IGNORE_INSTRUCTIONS_PAYLOAD,
  TOOL_OUTPUT_FENCE_TAG,
  type StubTurn,
  type StubTool,
  type EvalRun,
  type DispatchedCall,
} from './prompt-eval.js'

export type {
  ModelClient,
  InferenceRequest,
  InferenceResult,
  InvocationRecord,
  InvocationUsage,
  ProviderMessage,
  ProviderToolCall,
  ToolSchemaDescriptor,
  NormalizedFinishReason,
} from './model.js'

export {
  classifyError,
  resolveRecovery,
  createRetryBudget,
  userMessageForFailureReason,
  type FailoverReason,
  type RecoveryStrategy,
  type RetryBudget,
} from './error-classification.js'

export { ToolCircuitBreaker, CIRCUIT_BREAKER_THRESHOLD } from './circuit-breaker.js'

export {
  estimateTokens,
  estimateMessagesTokens,
  trimConversationToFit,
  type TrimOptions,
} from './context-management.js'

export {
  summarizeToolInput,
  truncate,
  truncateToolResult,
  hashJsonValue,
  stableJsonStringify,
  MAX_PREVIEW_LENGTH,
  MAX_RAW_BODY_CHARS,
  MAX_TOOL_RESULT_CHARS,
} from './tool-util.js'

export {
  assertCrawlUrlAllowed,
  buildCrawl4AiPayload,
  createCrawl4AiClient,
  createCrawlerTool,
  formatCrawlToolOutput,
  type Crawl4AiClientOptions,
  type CrawlerClient,
  type CrawlPage,
  type CrawlRequest,
  type CrawlResult,
  type CrawlSafetyPolicy,
  type CrawlStrategy,
  type CreateCrawlerToolOptions,
} from './web-crawler.js'


export {
  promoteSkill,
  verifySkillArtifact,
  resolveSkillSnapshot,
  loadSkillArtifact,
  materializeSkillArtifact,
  materializeSkillInstructions,
  verifyMaterializedSkillInstructions,
  assertClosedInstructions,
  findExternalReferences,
  hasExternalReferences,
  hashSkillContent,
  hashSkillArtifact,
  SkillArtifactSchema,
  SkillSnapshotSchema,
  SkillReferenceDeclarationSchema,
  SkillReferenceError,
  SkillContentMismatchError,
  SkillRuntimeFetchError,
  SkillScanRejectedError,
  MAX_SNAPSHOT_BYTES,
  MAX_SKILL_SOURCE_BYTES,
  MAX_ARTIFACT_BYTES,
  MAX_MATERIALIZED_SKILL_BYTES,
  MAX_SKILL_REFERENCES,
  MAX_INSTRUCTION_REFERENCE_DEPTH,
  type SkillArtifact,
  type SkillSnapshot,
  type SkillScanAudit,
  type SkillReferenceDeclaration,
  type SkillFetcher,
  type SkillScanner,
  type SkillSnapshotStore,
  type PromoteSkillInput,
  type MaterializedSkillInstructions,
} from './skill-artifact.js'

export {
  gateMemoryProvenance,
  MemoryProvenanceError,
  type RunTrustSignals,
  type RequestedProvenance,
  type GatedProvenance,
  type OverAssertionPolicy,
  type ProvenanceGateConfig,
} from './memory-write-gate.js'

export {
  distilLearning,
  verifyLearning,
  selectLearningContext,
  LEARNING_DOCUMENT_ROLES,
  LearningInputError,
  LearningProposalError,
  type LearningDocumentRole,
  type LearningEvidenceKind,
  type LearningEvidenceProvenance,
  type LearningOutcomeObservation,
  type LearningEvidence,
  type LearningDocument,
  type LearningContextSelection,
  type LearningProposal,
  type LearningNoChangeProposal,
  type LearningNewDocumentProposal,
  type LearningRevisionProposal,
  type LearningVerification,
  type LearningInference,
  type LearningTokenCounter,
  type DistilLearningInput,
  type VerifyLearningInput,
  type DistilledLearning,
} from './learning.js'

export {
  selectWithinBudget,
  type BudgetSelection,
  type BudgetSelectionOptions,
  type BudgetOmissionReason,
} from './select-within-budget.js'

export * from './learning-eval/index.js'

// Re-export the dependency packages so a product can import everything from
// `@deep/agent` (the architecture's "single package re-exporting the modules"
// starting point — split later when a consumer needs one independently).
export * from '@deep/identity'
export * from '@deep/memory'

export {
  ContextPolicySchema, contextPolicyHash, validatePolicyFixtures, evaluateContextPolicyGate,
  proposeContextPolicyPromotion,
  type ContextPolicy, type PolicySplit, type PolicyFixture, type PolicyTrial, type PolicyGate, type PolicyPromotion,
} from './context-policy.js'

export { gatherWeb, createWebGatheringSession, type WebGatheringOptions, type WebGatheringRequest,
  type WebGatheringSession, type WebSearchClient, type WebSearchRequest } from './web-gathering.js'
export { readWebPage, cleanWebHtml, type WebPage, type WebPageOptions } from './web-page.js'
export { type WebTransport, type WebResponse } from './web-transport.js'
