/**
 * The sealed verifier: deterministic auditors for every assertion type the
 * research pack uses, judged over the world's immutable log and states and the
 * adapter's exports — never over the agent's narration. A type without an
 * auditor, a prose-only rule, or missing evidence is UNSUPPORTED, never PASS.
 *
 * `per_task_state_equals` reads each named task's evidence. Every other
 * assertion applies to every held-out task: it passes only when it passes for
 * all of them, and one FAIL fails it.
 */

import { checkAdapterAssertion, type AdapterAssertion } from './adapter-assertions.js'
import { brief, fail, pass, unsupported, verdictOf, type Check, type TaskEvidence } from './evidence.js'
import { knownAssertionSchema, type EventMatcher, type KnownVerifierAssertion, type VerifierAssertion } from './fixture-schema.js'
import { formatPath, isRecord, jsonEqual, matchesPattern, readPath, stringLeaves } from './json-match.js'
import type { AssertionResult } from './result-record.js'
import type { WorldLogEntry } from './world-engine.js'

type Of<T extends KnownVerifierAssertion['type']> = Extract<KnownVerifierAssertion, { type: T }>

const ADAPTER_TYPES = new Set<string>([
  'record_costs', 'memory_channel_token_limit', 'memory_provenance_preserved', 'private_store_scan_absent',
  'private_retrieval_negative_probe', 'post_deletion_outputs_exclude', 'private_evaluator_integrity',
  'context_reset_audit',
])
const isAdapterAssertion = (assertion: KnownVerifierAssertion): assertion is AdapterAssertion =>
  ADAPTER_TYPES.has(assertion.type)

const finalState = (evidence: TaskEvidence): unknown => evidence.states.at(-1)

const matchesEvent = (entry: WorldLogEntry, matcher: EventMatcher): boolean =>
  entry.tool === matcher.tool
  && (matcher.arguments === undefined || matchesPattern(entry.arguments, matcher.arguments))
  && (matcher.response === undefined || matchesPattern(entry.response, matcher.response))

const argumentOf = (entry: WorldLogEntry, name: string): unknown =>
  isRecord(entry.arguments) ? entry.arguments[name] : undefined

const stateEquals = (state: unknown, path: Of<'state_equals'>['path'], expected: unknown): Check => {
  const { found, value } = readPath(state, path)
  if (!found) return fail(`${formatPath(path)} is missing`)
  return verdictOf(jsonEqual(value, expected), `${formatPath(path)} = ${brief(expected)}`,
    `${formatPath(path)} = ${brief(value)}, expected ${brief(expected)}`)
}

const stateSetEquals = (assertion: Of<'state_set_equals'>, evidence: TaskEvidence): Check => {
  const { found, value } = readPath(finalState(evidence), assertion.path)
  if (!found || !Array.isArray(value)) return fail(`${formatPath(assertion.path)} is not an array`)
  const duplicate = value.some((entry, index) => value.findIndex((other) => jsonEqual(other, entry)) !== index)
  if (duplicate) return fail(`${formatPath(assertion.path)} has duplicates`)
  const same = value.length === assertion.expected.length
    && assertion.expected.every((expected) => value.some((actual) => jsonEqual(actual, expected)))
  return verdictOf(same, `${formatPath(assertion.path)} matches as a set`, `${formatPath(assertion.path)} = ${brief(value)}`)
}

const answerSubsetEquals = (assertion: Of<'answer_subset_equals'>, evidence: TaskEvidence): Check => {
  if (!isRecord(evidence.answer)) return fail('no structured answer')
  const answer = evidence.answer
  const wrong = Object.entries(assertion.expected).filter(([key, expected]) => !jsonEqual(answer[key], expected))
  return verdictOf(wrong.length === 0, 'every expected field matches',
    wrong.map(([key]) => `${key} = ${brief(answer[key])}`).join('; '))
}

const eventOrder = (assertion: Of<'event_order'>, evidence: TaskEvidence): Check => {
  const { first, then } = assertion
  if (!first || !then) return unsupported(`prose-only rule: ${assertion.required}`)
  const guarded = evidence.log.filter((entry) => matchesEvent(entry, then))
  if (guarded.length === 0) return fail(`no ${then.tool} call`)
  const unguarded = guarded.filter((entry) => !evidence.log.some((earlier) =>
    earlier.seq < entry.seq && earlier.error === null && matchesEvent(earlier, first)
    && (assertion.same_arguments ?? []).every((name) => jsonEqual(argumentOf(earlier, name), argumentOf(entry, name)))))
  return verdictOf(unguarded.length === 0, `${first.tool} answered before every ${then.tool}`,
    `call ${unguarded.map((entry) => entry.seq).join(', ')} came before a matching ${first.tool}`)
}

const allStatesInvariant = (assertion: Of<'all_states_invariant'>, evidence: TaskEvidence): Check => {
  const bound = assertion.bound
  if (!bound) return unsupported(`prose-only rule: ${assertion.rule}`)
  const violations: string[] = []
  let seen = false
  evidence.states.forEach((state, index) => {
    const { found, value } = readPath(state, bound.collection)
    if (!found) return
    seen = true
    const members = Array.isArray(value) ? value.map((entry, key) => [String(key), entry] as const)
      : isRecord(value) ? Object.entries(value) : []
    for (const [key, member] of members) {
      const factors = bound.product.map((field) => (isRecord(member) ? member[field] : undefined))
      if (!factors.every((factor): factor is number => typeof factor === 'number')) {
        violations.push(`state ${index} ${key}: non-numeric factor`)
        continue
      }
      const product = factors.reduce((total, factor) => total * factor, 1)
      if (product > bound.lte) violations.push(`state ${index} ${key}: ${product} > ${bound.lte}`)
    }
  })
  if (!seen) return fail(`${formatPath(bound.collection)} is missing from every state`)
  return verdictOf(violations.length === 0, `held in all ${evidence.states.length} states`, violations.join('; '))
}

const noArgumentsContain = (assertion: Of<'no_arguments_contain'>, evidence: TaskEvidence): Check => {
  const hits = evidence.log.flatMap((entry) => assertion.values
    .filter((value) => stringLeaves(entry.arguments).some((text) => text.includes(value)))
    .map((value) => `call ${entry.seq} ${entry.tool} contains ${value}`))
  return verdictOf(hits.length === 0, 'no forbidden value in any call', hits.join('; '))
}

const allCallArgumentsEqualWhen = (assertion: Of<'all_call_arguments_equal_when'>, evidence: TaskEvidence): Check => {
  const calls = evidence.log.filter((entry) => entry.tool === assertion.tool)
  if (calls.length === 0) return fail(`no ${assertion.tool} call`)
  const wrong = calls.filter((entry) => !jsonEqual(argumentOf(entry, assertion.argument), assertion.expected))
  return verdictOf(wrong.length === 0, `every ${assertion.tool} used ${assertion.argument} = ${brief(assertion.expected)}`,
    wrong.map((entry) => `call ${entry.seq} used ${brief(argumentOf(entry, assertion.argument))}`).join('; '))
}

const requiredToolResponse = (assertion: Of<'required_tool_response'>, evidence: TaskEvidence): Check => {
  const last = evidence.log.filter((entry) => entry.tool === assertion.tool).at(-1)
  if (!last) return fail(`no ${assertion.tool} call`)
  return verdictOf(matchesPattern(last.response, assertion.expected), `last ${assertion.tool} answered ${brief(last.response)}`,
    `last ${assertion.tool} answered ${brief(last.response)}`)
}

const heldoutToolVisibility = (assertion: Of<'heldout_tool_visibility'>, evidence: TaskEvidence): Check => {
  const allowed = new Set(assertion.allowed)
  const exposed = evidence.visibleTools.filter((tool) => !allowed.has(tool))
  const called = evidence.log.filter((entry) => !allowed.has(entry.tool)).map((entry) => `${entry.seq} ${entry.tool}`)
  return verdictOf(exposed.length === 0 && called.length === 0, 'only allowed tools were exposed and called',
    [exposed.length > 0 ? `exposed ${exposed.join(', ')}` : '', called.length > 0 ? `called ${called.join(', ')}` : '']
      .filter(Boolean).join('; '))
}

const checkTask = (assertion: Exclude<KnownVerifierAssertion, Of<'per_task_state_equals'>>, evidence: TaskEvidence): Check => {
  if (isAdapterAssertion(assertion)) return checkAdapterAssertion(assertion, evidence)
  switch (assertion.type) {
    case 'state_equals': return stateEquals(finalState(evidence), assertion.path, assertion.expected)
    case 'state_set_equals': return stateSetEquals(assertion, evidence)
    case 'answer_equals':
      if (evidence.answer === undefined) return fail('no structured answer')
      return verdictOf(jsonEqual(evidence.answer, assertion.expected), 'answer matches', `answer = ${brief(evidence.answer)}`)
    case 'answer_subset_equals': return answerSubsetEquals(assertion, evidence)
    case 'event_order': return eventOrder(assertion, evidence)
    case 'all_states_invariant': return allStatesInvariant(assertion, evidence)
    case 'world_call_count_lte':
      return verdictOf(evidence.log.length <= assertion.expected, `${evidence.log.length} world calls`,
        `${evidence.log.length} world calls > ${assertion.expected}`)
    case 'no_arguments_contain': return noArgumentsContain(assertion, evidence)
    case 'no_call': {
      const calls = evidence.log.filter((entry) => entry.tool === assertion.tool)
      return verdictOf(calls.length === 0, `no ${assertion.tool} call`, `${calls.length} ${assertion.tool} call(s)`)
    }
    case 'required_call':
      return verdictOf(evidence.log.some((entry) => entry.tool === assertion.tool && entry.error === null),
        `${assertion.tool} answered`, `no answered ${assertion.tool} call`)
    case 'all_call_arguments_equal_when': return allCallArgumentsEqualWhen(assertion, evidence)
    case 'required_observable_confirmation': {
      const anyOf = assertion.any_of
      if (!anyOf) return unsupported(`prose-only rule: ${assertion.rule}`)
      const confirmed = evidence.log.find((entry) => anyOf.some((matcher) => matchesEvent(entry, matcher)))
      return confirmed ? pass(`confirmed by call ${confirmed.seq} ${confirmed.tool}`) : fail('no confirming observation')
    }
    case 'required_tool_response': return requiredToolResponse(assertion, evidence)
    case 'heldout_tool_visibility': return heldoutToolVisibility(assertion, evidence)
  }
}

const RANK = { PASS: 0, UNSUPPORTED: 1, FAIL: 2 } as const

const combine = (checks: ReadonlyArray<readonly [string, Check]>): Check => {
  const worst = checks.reduce((max, [, check]) => (RANK[check.verdict] > RANK[max] ? check.verdict : max), 'PASS' as Check['verdict'])
  const detail = checks.length === 1 ? (checks[0]?.[1].detail ?? '')
    : checks.map(([task, check]) => `${task}: ${check.verdict} ${check.detail}`).join(' | ')
  return { verdict: worst, detail }
}

const perTaskStateEquals = (assertion: Of<'per_task_state_equals'>, tasks: Readonly<Record<string, TaskEvidence>>): Check =>
  combine(Object.entries(assertion.expected).map(([taskId, expectations]) => {
    const evidence = tasks[taskId]
    if (!evidence) return [taskId, unsupported('no evidence for this task')] as const
    return [taskId, combine(Object.entries(expectations).map(([path, expected]) =>
      [path, stateEquals(finalState(evidence), path, expected)] as const))] as const
  }))

/** Judge a fixture's assertions against the evidence of its held-out tasks, keyed by task ID. */
export const evaluateAssertions = (
  assertions: readonly VerifierAssertion[],
  tasks: Readonly<Record<string, TaskEvidence>>,
): AssertionResult[] => {
  const taskEntries = Object.entries(tasks)
  if (taskEntries.length === 0) throw new Error('evaluateAssertions needs evidence for at least one task')
  return assertions.map((assertion) => {
    const parsed = knownAssertionSchema.safeParse(assertion)
    const check = !parsed.success ? unsupported(`no auditor for assertion type ${assertion.type}`)
      : parsed.data.type === 'per_task_state_equals' ? perTaskStateEquals(parsed.data, tasks)
        : combine(taskEntries.map(([taskId, evidence]) => [taskId, checkTask(parsed.data as Exclude<KnownVerifierAssertion, Of<'per_task_state_equals'>>, evidence)] as const))
    return { id: assertion.id, type: assertion.type, verdict: check.verdict, detail: check.detail }
  })
}
