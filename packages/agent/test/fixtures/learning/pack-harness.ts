/**
 * Loads the trimmed research-pack fixtures and replays calls through the world
 * engine, for this package's own engine tests.
 */

import { readFileSync } from 'node:fs'

import {
  createWorld,
  learningFixtureSchema,
  type HeldoutTask,
  type LearningFixture,
  type TaskEvidence,
} from '../../../src/learning-eval/index.js'
import { PACK_WORLD_RULES } from './pack-worlds.js'

export type Call = { tool: string; arguments: Record<string, unknown> }

export const loadPackFixtures = (): LearningFixture[] => {
  const raw = JSON.parse(readFileSync(new URL('./pack-fixtures.json', import.meta.url), 'utf8')) as { fixtures: unknown[] }
  return raw.fixtures.map((fixture) => learningFixtureSchema.parse(fixture))
}

export const rulesFor = (fixture: LearningFixture) => {
  const rules = PACK_WORLD_RULES[fixture.fixture_id]
  if (!rules) throw new Error(`no world rules for ${fixture.fixture_id}`)
  return rules
}

/** The tools a held-out task exposes: the fixture's visibility assertion when it has one. */
export const heldoutTools = (fixture: LearningFixture): string[] | undefined => {
  const visibility = fixture.verifier_assertions.find((entry) => entry.type === 'heldout_tool_visibility')
  return visibility ? (visibility as { allowed: string[] }).allowed : undefined
}

/** Replay calls in a fresh world for one held-out task and return the world's evidence. */
export const runTask = (
  fixture: LearningFixture,
  task: HeldoutTask,
  calls: readonly Call[],
  options: { visibleTools?: readonly string[] } = {},
): TaskEvidence => {
  const visibleTools = options.visibleTools ?? heldoutTools(fixture)
  const world = createWorld(fixture, task.snapshot, rulesFor(fixture), visibleTools ? { visibleTools } : {})
  for (const call of calls) world.call(call.tool, call.arguments)
  return world.evidence()
}

export const taskById = (fixture: LearningFixture, taskId: string): HeldoutTask => {
  const task = fixture.heldout_tasks.find((entry) => entry.task_id === taskId)
  if (!task) throw new Error(`${fixture.fixture_id} has no task ${taskId}`)
  return task
}
