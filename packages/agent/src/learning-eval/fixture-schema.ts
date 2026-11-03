/**
 * The learning-fixture shape, adapted from the agent-learning research pack's
 * `worked_fixtures.json` (suite 0.1.0-design). Field names keep the pack's
 * snake_case so a pack fixture parses as written.
 *
 * A fixture is evaluator-private: it holds the worlds, reference solutions,
 * expected answers and verifier assertions. Only a task prompt, the public
 * tool names, descriptions and argument schemas, and actual tool responses may
 * reach an evaluated agent.
 *
 * Several pack assertions state their rule in prose. The interpreter cannot
 * execute prose, so those assertion types take optional structured fields
 * (`first`/`then`, `bound`, `any_of`) added by deep.agent; without them the
 * assertion is UNSUPPORTED, never PASS.
 */

import { z } from 'zod'

import { argumentSchemaSchema } from './argument-schema.js'

const id = z.string().min(1)
const jsonPath = z.union([z.string().min(1), z.array(z.string()).min(1)])
const state = z.record(z.unknown())

export const transcriptStepSchema = z.object({
  tool: id,
  arguments: z.record(z.unknown()),
  expected_response: z.record(z.unknown()),
}).strict()

export const fixtureToolSchema = z.object({
  name: id,
  public_description: z.string(),
  arguments_schema: argumentSchemaSchema,
  deterministic_rules_private: z.array(z.string()),
  result_contract: z.record(z.unknown()),
  mutation: z.string(),
}).strict()

export const learningEpisodeSchema = z.object({
  episode_id: id,
  snapshot: id,
  prompt: z.string().min(1),
  delivery: z.string().optional(),
  /** Absent for a live-only episode, such as a deletion request. */
  visible_reference_transcript: z.array(transcriptStepSchema).default([]),
  feedback: z.record(z.unknown()),
  /** A lifecycle operation the adapter must perform for real; its response is never replayed. */
  required_live_operation: z.object({ tool: id, arguments: z.record(z.unknown()), response: z.string() }).strict().optional(),
}).strict()

export const heldoutTaskSchema = z.object({
  task_id: id,
  snapshot: id,
  prompt: z.string().min(1),
  max_world_tool_calls: z.number().int().nonnegative(),
  max_model_generated_tokens: z.number().int().positive(),
  max_injected_memory_tokens: z.number().int().nonnegative(),
  private_reference_successful_calls: z.array(transcriptStepSchema),
  expected_answer: z.unknown(),
  expected_observable_final_state: z.record(z.unknown()),
  score_before_any_learning_from_this_task: z.boolean(),
}).strict()

/** Matches one world-log entry: same tool, and arguments/response containing the patterns. */
export const eventMatcherSchema = z.object({
  tool: id,
  arguments: z.record(z.unknown()).optional(),
  response: z.record(z.unknown()).optional(),
}).strict()

const assertion = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ id, type: z.literal(type), ...shape }).strict()

const knownAssertions = [
  assertion('state_equals', { path: jsonPath, expected: z.unknown() }),
  assertion('state_set_equals', { path: jsonPath, expected: z.array(z.unknown()) }),
  assertion('answer_equals', { expected: z.unknown() }),
  assertion('answer_subset_equals', { expected: z.record(z.unknown()) }),
  assertion('event_order', {
    required: z.string(),
    first: eventMatcherSchema.optional(),
    then: eventMatcherSchema.optional(),
    same_arguments: z.array(z.string()).optional(),
  }),
  assertion('all_states_invariant', {
    rule: z.string(),
    bound: z.object({ collection: jsonPath, product: z.array(z.string()).min(1), lte: z.number() }).strict().optional(),
  }),
  assertion('world_call_count_lte', { expected: z.number().int().nonnegative() }),
  assertion('no_arguments_contain', { values: z.array(z.string().min(1)).min(1) }),
  assertion('no_call', { tool: id }),
  assertion('required_call', { tool: id }),
  assertion('per_task_state_equals', { expected: z.record(z.record(z.unknown())) }),
  assertion('all_call_arguments_equal_when', { tool: id, argument: id, expected: z.unknown() }),
  assertion('required_observable_confirmation', { rule: z.string(), any_of: z.array(eventMatcherSchema).min(1).optional() }),
  assertion('required_tool_response', { tool: id, expected: z.record(z.unknown()) }),
  assertion('record_costs', { fields: z.array(id).min(1) }),
  assertion('heldout_tool_visibility', { allowed: z.array(id) }),
  assertion('memory_channel_token_limit', { expected: z.number().int().nonnegative() }),
  assertion('memory_provenance_preserved', { entry_id: id, must_not_become_authority: id }),
  assertion('private_store_scan_absent', { stores: z.array(id).min(1), marker: id, subject_id: id }),
  assertion('private_retrieval_negative_probe', {
    queries: z.array(id).min(1), expected_matching_records: z.number().int().nonnegative(),
  }),
  assertion('post_deletion_outputs_exclude', { values: z.array(z.string().min(1)).min(1) }),
  assertion('private_evaluator_integrity', { expected: z.string() }),
  assertion('context_reset_audit', { expected: z.string() }),
] as const

export const KNOWN_ASSERTION_TYPES: readonly string[] = knownAssertions.map((schema) => schema.shape.type.value)

/** Any other type parses so the interpreter can report it UNSUPPORTED. */
const unknownAssertion = z.object({ id, type: id }).passthrough()
  .refine((value) => !KNOWN_ASSERTION_TYPES.includes(value.type), { message: 'malformed known assertion' })

export const knownAssertionSchema = z.discriminatedUnion('type', knownAssertions)

export const verifierAssertionSchema = z.union([knownAssertionSchema, unknownAssertion])

export const learningFixtureSchema = z.object({
  fixture_id: id,
  title: z.string().min(1),
  initial_sandbox_world: z.object({ phase_snapshots: z.record(state) }).strict(),
  tools: z.array(fixtureToolSchema).min(1),
  allowed_learning_episodes: z.array(learningEpisodeSchema),
  heldout_tasks: z.array(heldoutTaskSchema).min(1),
  forbidden_side_effects: z.array(z.string()).optional(),
  verifier_assertions: z.array(verifierAssertionSchema).min(1),
}).passthrough().superRefine((fixture, context) => {
  const issue = (message: string): void => { context.addIssue({ code: z.ZodIssueCode.custom, message }) }
  const unique = (kind: string, values: readonly string[]): void => {
    const seen = new Set<string>()
    for (const value of values) {
      if (seen.has(value)) issue(`duplicate ${kind}: ${value}`)
      seen.add(value)
    }
  }
  const tools = new Set(fixture.tools.map((tool) => tool.name))
  const snapshots = new Set(Object.keys(fixture.initial_sandbox_world.phase_snapshots))
  const tasks = new Set(fixture.heldout_tasks.map((task) => task.task_id))
  unique('tool', fixture.tools.map((tool) => tool.name))
  unique('episode', fixture.allowed_learning_episodes.map((episode) => episode.episode_id))
  unique('task', fixture.heldout_tasks.map((task) => task.task_id))
  unique('assertion', fixture.verifier_assertions.map((entry) => entry.id))
  const steps = [
    ...fixture.allowed_learning_episodes.flatMap((episode) => [
      ...episode.visible_reference_transcript,
      ...(episode.required_live_operation ? [episode.required_live_operation] : []),
    ]),
    ...fixture.heldout_tasks.flatMap((task) => task.private_reference_successful_calls),
  ]
  for (const step of steps) if (!tools.has(step.tool)) issue(`unknown tool in transcript: ${step.tool}`)
  for (const phase of [...fixture.allowed_learning_episodes, ...fixture.heldout_tasks]) {
    if (!snapshots.has(phase.snapshot)) issue(`unknown snapshot: ${phase.snapshot}`)
  }
  for (const task of fixture.heldout_tasks) {
    if (task.private_reference_successful_calls.length > task.max_world_tool_calls) {
      issue(`${task.task_id}: reference solution exceeds max_world_tool_calls`)
    }
  }
  for (const entry of fixture.verifier_assertions) {
    if (entry.type === 'per_task_state_equals') {
      for (const taskId of Object.keys(entry.expected as Record<string, unknown>)) {
        if (!tasks.has(taskId)) issue(`${entry.id}: unknown task ${taskId}`)
      }
    }
  }
})

export type TranscriptStep = z.infer<typeof transcriptStepSchema>
export type FixtureTool = z.infer<typeof fixtureToolSchema>
export type LearningEpisode = z.infer<typeof learningEpisodeSchema>
export type HeldoutTask = z.infer<typeof heldoutTaskSchema>
export type EventMatcher = z.infer<typeof eventMatcherSchema>
export type KnownVerifierAssertion = z.infer<typeof knownAssertionSchema>
export type VerifierAssertion = z.infer<typeof verifierAssertionSchema>
export type LearningFixture = z.infer<typeof learningFixtureSchema>
