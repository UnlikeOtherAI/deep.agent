/**
 * Result records and run manifests for learning evaluations, adapted from the
 * research pack's `result_record.schema.json`, its fixtures'
 * `required_run_manifest_fields` and `evaluation_run_manifest.template.json`.
 *
 * One result record is one scored held-out task: (experiment, fixture, task,
 * arm, repeat). It carries every assertion verdict rather than the pack's single
 * `metric_name`/`metric_value` pair, so a record's status can be checked
 * against its verdicts: a record is `Passed` only when every verdict passed, and
 * an UNSUPPORTED verdict can never be counted as a pass.
 */

import { z } from 'zod'

export const ASSERTION_VERDICTS = ['PASS', 'FAIL', 'UNSUPPORTED'] as const
export type AssertionVerdict = (typeof ASSERTION_VERDICTS)[number]

export const assertionResultSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  verdict: z.enum(ASSERTION_VERDICTS),
  detail: z.string(),
}).strict()
export type AssertionResult = z.infer<typeof assertionResultSchema>

export const EXECUTION_STATUSES = ['Not run', 'Running', 'Passed', 'Failed', 'Blocked', 'Inconclusive'] as const

const nullableText = z.string().min(1).nullable()
const tokens = z.number().int().nonnegative()

/** Costs of the whole arm for this task, episodes' writing and indexing included. */
export const learningCostsSchema = z.object({
  totalCalls: tokens,
  totalTokens: tokens,
  memoryWriteTokens: tokens,
  memoryReadTokens: tokens,
  curatorTokens: tokens,
  latencyMs: z.number().nonnegative(),
}).catchall(z.number().nonnegative())

export const learningResultRecordSchema = z.object({
  experimentId: z.string().min(1),
  /** Catalogue test IDs this record is evidence for, e.g. `SKL-01`. */
  testIds: z.array(z.string().regex(/^[A-Z]+-[0-9]{2}$/u)).min(1),
  fixture: z.string().min(1),
  task: z.string().min(1),
  /** The control or arm, e.g. B0, B3, L3. */
  arm: z.string().min(1),
  repeat: z.number().int().nonnegative(),
  /** Reader (worker) model version. */
  model: z.string().min(1),
  writerModel: nullableText,
  embeddingModel: nullableText,
  retrieverVersion: nullableText,
  promptVersion: nullableText,
  toolAdapterVersion: z.string().min(1),
  /** The independent memory-construction run this task's memory came from. */
  independentHistoryId: z.string().min(1),
  learningEpisodeOrder: z.array(z.string().min(1)),
  readerRolloutSeed: z.number().int().nullable(),
  worldSnapshotHash: z.string().min(1),
  memorySnapshotHash: z.string().min(1),
  graderVersion: z.string().min(1),
  /** Scored before any learning from this task, as every pack held-out task requires. */
  firstAttemptPreUpdate: z.boolean(),
  executionStatus: z.enum(EXECUTION_STATUSES),
  verdicts: z.array(assertionResultSchema),
  costs: learningCostsSchema,
  constraintViolations: z.array(z.string()),
  graderAbstained: z.boolean(),
  evidenceRefs: z.array(z.string()),
  notes: z.string().optional(),
}).strict().superRefine((record, context) => {
  const verdicts = record.verdicts.map((entry) => entry.verdict)
  const issue = (message: string): void => { context.addIssue({ code: z.ZodIssueCode.custom, message }) }
  if (record.executionStatus === 'Passed' && (verdicts.length === 0 || verdicts.some((verdict) => verdict !== 'PASS'))) {
    issue('Passed requires at least one verdict and every verdict PASS')
  }
  if (record.executionStatus === 'Failed' && !verdicts.includes('FAIL')) issue('Failed requires a FAIL verdict')
})
export type LearningResultRecord = z.infer<typeof learningResultRecordSchema>

/**
 * The run manifest a live evaluation records before it executes. The pack's
 * template marks itself unconfigured until these choices are filled, so every
 * identifying field is required; descriptive ones may be null.
 */
export const learningRunManifestSchema = z.object({
  experimentId: z.string().min(1),
  owner: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  hypothesis: z.string().min(1),
  studyDesign: z.string().min(1),
  comparisonArms: z.array(z.string().min(1)).min(2),
  independentUnit: z.string().min(1),
  worker: z.object({
    provider: z.string().min(1),
    modelSnapshot: z.string().min(1),
    reasoningMode: nullableText,
    temperature: z.number().nonnegative().nullable(),
    seed: z.number().int().nullable(),
  }).strict(),
  writer: z.object({ modelSnapshot: nullableText }).strict(),
  verifier: z.object({ version: z.string().min(1), privateToEvaluator: z.literal(true) }).strict(),
  environment: z.object({
    adapterVersion: z.string().min(1),
    initialSnapshotHash: z.string().min(1),
    toolSchemaHash: z.string().min(1),
  }).strict(),
  memory: z.object({
    initialSnapshotHash: z.string().min(1),
    embeddingVersion: nullableText,
    retrieverVersion: nullableText,
    tokenizer: z.string().min(1),
    budgetTokens: tokens,
  }).strict(),
  /** Source revisions of every system under test, e.g. product, deep.agent, memory service. */
  revisions: z.record(z.string().min(1)),
  fixtureHashes: z.record(z.string().min(1)),
  repeats: z.number().int().positive(),
  statistics: z.object({
    paired: z.boolean(),
    clusterUnit: z.string().min(1),
    executionSeeds: z.array(z.number().int()),
  }).strict(),
  /** Feedback from the sealed audit never reaches the learner. */
  auditFeedbackToLearnerAllowed: z.literal(false),
}).strict()
export type LearningRunManifest = z.infer<typeof learningRunManifestSchema>
