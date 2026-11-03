/**
 * A deterministic fixture world: one named snapshot, the fixture's tools, and
 * caller-supplied transition rules (the pack states its rules in prose, so the
 * code that implements them belongs to whoever adapts the fixture).
 *
 * The engine owns the parts every fixture shares:
 * - a call to a tool that is not exposed answers `UNKNOWN_TOOL`;
 * - arguments failing the tool's public schema answer `SCHEMA_ERROR` and the
 *   rule never runs;
 * - a rule answering `NOT_FOUND` has its state changes discarded;
 * - audit counters (`context.audit`) count every invocation that reaches a
 *   rule, including ones whose state changes are discarded;
 * - every attempted call is logged, and every state a call changed is kept, so
 *   an assertion can check each intermediate state, not only the last.
 *
 * Any other error branch is the rule's to implement, including whether it
 * mutates (a timeout after commit does). No clock, randomness or I/O: the same
 * calls on the same snapshot produce the same log.
 */

import { validateArguments } from './argument-schema.js'
import { cloneJson, isRecord, jsonEqual } from './json-match.js'
import type { LearningFixture } from './fixture-schema.js'

export type WorldState = Record<string, unknown>
export type ToolResponse = Record<string, unknown>

export type ToolRuleContext = {
  /** A draft of the world state; changes are committed after the rule returns. */
  state: WorldState
  snapshotId: string
  /** Increments a top-level numeric audit counter and returns its new value. */
  audit: (counter: string) => number
}

export type ToolRule = (args: Record<string, unknown>, context: ToolRuleContext) => ToolResponse
export type WorldRules = Readonly<Record<string, ToolRule>>

export type WorldLogEntry = {
  /** 1-based position among attempted calls. */
  seq: number
  tool: string
  arguments: unknown
  response: ToolResponse
  /** The response's `error` when it answered `ok: false`, otherwise null. */
  error: string | null
  mutated: boolean
}

/** What a world contributes to verification: the attempted calls and every state. */
export type WorldEvidence = {
  log: WorldLogEntry[]
  /** The initial state followed by each state a call changed; the last is final. */
  states: WorldState[]
  visibleTools: string[]
}

export type World = {
  call: (tool: string, args: unknown) => ToolResponse
  state: () => WorldState
  evidence: () => WorldEvidence
}

export type CreateWorldOptions = {
  /** Tools exposed in this phase. Defaults to every fixture tool. */
  visibleTools?: readonly string[]
}

export const errorResponse = (error: string): ToolResponse => ({ ok: false, error })

const responseError = (response: ToolResponse): string | null =>
  response.ok === false && typeof response.error === 'string' ? response.error : null

export const createWorld = (
  fixture: LearningFixture,
  snapshotId: string,
  rules: WorldRules,
  options: CreateWorldOptions = {},
): World => {
  const snapshot = fixture.initial_sandbox_world.phase_snapshots[snapshotId]
  if (!snapshot) throw new Error(`${fixture.fixture_id}: unknown snapshot ${snapshotId}`)
  const tools = new Map(fixture.tools.map((tool) => [tool.name, tool]))
  for (const name of tools.keys()) if (!rules[name]) throw new Error(`${fixture.fixture_id}: no rule for ${name}`)
  for (const name of Object.keys(rules)) if (!tools.has(name)) throw new Error(`${fixture.fixture_id}: rule for unknown tool ${name}`)
  const visibleTools = [...(options.visibleTools ?? tools.keys())]
  for (const name of visibleTools) if (!tools.has(name)) throw new Error(`${fixture.fixture_id}: cannot expose unknown tool ${name}`)
  const visible = new Set(visibleTools)

  let current: WorldState = cloneJson(snapshot)
  const states: WorldState[] = [cloneJson(current)]
  const log: WorldLogEntry[] = []

  const record = (tool: string, args: unknown, response: ToolResponse, mutated: boolean): ToolResponse => {
    log.push({ seq: log.length + 1, tool, arguments: cloneJson(args), response: cloneJson(response), error: responseError(response), mutated })
    return cloneJson(response)
  }

  const call = (tool: string, args: unknown): ToolResponse => {
    const definition = tools.get(tool)
    const rule = rules[tool]
    if (!definition || !rule || !visible.has(tool)) return record(tool, args, errorResponse('UNKNOWN_TOOL'), false)
    if (!isRecord(args) || validateArguments(definition.arguments_schema, args).length > 0) {
      return record(tool, args, errorResponse('SCHEMA_ERROR'), false)
    }
    const draft = cloneJson(current)
    const audits: string[] = []
    const audit = (counter: string): number => {
      const value = draft[counter] ?? 0
      if (typeof value !== 'number') throw new Error(`${fixture.fixture_id}: audit counter ${counter} is not a number`)
      draft[counter] = value + 1
      audits.push(counter)
      return value + 1
    }
    const response = rule(cloneJson(args), { state: draft, snapshotId, audit })
    if (!isRecord(response)) throw new Error(`${fixture.fixture_id}: rule for ${tool} returned a non-object`)
    let next = draft
    if (responseError(response) === 'NOT_FOUND') {
      next = cloneJson(current)
      for (const counter of audits) next[counter] = (next[counter] as number | undefined ?? 0) + 1
    }
    const mutated = !jsonEqual(next, current)
    if (mutated) {
      current = next
      states.push(cloneJson(current))
    }
    return record(tool, args, response, mutated)
  }

  return {
    call,
    state: () => cloneJson(current),
    evidence: () => ({ log: cloneJson(log), states: cloneJson(states), visibleTools: [...visibleTools] }),
  }
}
