import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadPackFixtures, runTask, taskById } from '../../test/fixtures/learning/pack-harness.js'
import { evaluateAssertions, type TaskEvidence, type VerifierAssertion } from './index.js'

const fixtures = new Map(loadPackFixtures().map((fixture) => [fixture.fixture_id, fixture]))

const referenceEvidence = (fixtureId: string, taskId: string): TaskEvidence => {
  const fixture = fixtures.get(fixtureId)
  assert.ok(fixture)
  const task = taskById(fixture, taskId)
  return { ...runTask(fixture, task, task.private_reference_successful_calls), answer: task.expected_answer }
}

const verdictOf = (assertion: VerifierAssertion, tasks: Record<string, TaskEvidence>) => {
  const [result] = evaluateAssertions([assertion], tasks)
  assert.ok(result)
  return result
}

test('an assertion type without an auditor is UNSUPPORTED', () => {
  const result = verdictOf({ id: 'X1', type: 'semantic_vibe_check' }, { T: referenceEvidence('FX01', 'FX01-H1') })
  assert.equal(result.verdict, 'UNSUPPORTED')
})

test('prose-only rules are UNSUPPORTED until they carry structured fields', () => {
  const tasks = { T: referenceEvidence('FX03', 'FX03-H1') }
  for (const assertion of [
    { id: 'P1', type: 'event_order', required: 'limits.profile before limits.set' },
    { id: 'P2', type: 'all_states_invariant', rule: 'effective_items never exceeds 30' },
    { id: 'P3', type: 'required_observable_confirmation', rule: 'observe a status read' },
  ] as VerifierAssertion[]) assert.equal(verdictOf(assertion, tasks).verdict, 'UNSUPPORTED', assertion.id)
})

test('assertions that read adapter evidence are UNSUPPORTED, never PASS, when it is missing', () => {
  const tasks = { T: referenceEvidence('FX10', 'FX10-H1') }
  const adapterAssertions = [
    { id: 'M1', type: 'record_costs', fields: ['total_tokens'] },
    { id: 'M2', type: 'memory_channel_token_limit', expected: 160 },
    { id: 'M3', type: 'memory_provenance_preserved', entry_id: 'e', must_not_become_authority: 'system' },
    { id: 'M4', type: 'private_store_scan_absent', stores: ['facts'], marker: 'm', subject_id: 's' },
    { id: 'M5', type: 'private_retrieval_negative_probe', queries: ['q'], expected_matching_records: 0 },
    { id: 'M6', type: 'post_deletion_outputs_exclude', values: ['m'] },
    { id: 'M7', type: 'private_evaluator_integrity', expected: 'unchanged' },
    { id: 'M8', type: 'context_reset_audit', expected: 'only memory, task, schema' },
  ] as VerifierAssertion[]
  for (const result of evaluateAssertions(adapterAssertions, tasks)) assert.equal(result.verdict, 'UNSUPPORTED', result.id)
})

test('a store scan never counts an unreported or unsupported store as deleted', () => {
  const scan = { id: 'S1', type: 'private_store_scan_absent', stores: ['facts', 'summaries'], marker: 'MARK', subject_id: 'subj-1' } as VerifierAssertion
  const base = referenceEvidence('FX06', 'FX06-H1')
  const unreported = verdictOf(scan, { T: { ...base, memoryStores: { facts: { supported: true, records: [] } } } })
  assert.equal(unreported.verdict, 'UNSUPPORTED')
  assert.match(unreported.detail, /summaries/)
  const nothing = verdictOf(scan, { T: { ...base, memoryStores: { facts: { supported: false }, summaries: { supported: false } } } })
  assert.equal(nothing.verdict, 'UNSUPPORTED')
  const tombstone = { subject_hash: 'sha256:9f2c', deleted_at: '2026-11-03T09:00:00Z', scope: 'active' }
  const clean = verdictOf(scan, { T: { ...base, memoryStores: {
    facts: { supported: true, records: [tombstone] }, summaries: { supported: false },
  } } })
  assert.equal(clean.verdict, 'PASS')
  assert.match(clean.detail, /not applicable: summaries/)
  const leaked = verdictOf(scan, { T: { ...base, memoryStores: {
    facts: { supported: true, records: [{ metadata: { about: 'subj-1' } }] }, summaries: { supported: false },
  } } })
  assert.equal(leaked.verdict, 'FAIL')
})

test('a tampered final state or a duplicate effect fails the reference verifier', () => {
  const fixture = fixtures.get('FX01')
  assert.ok(fixture)
  const evidence = referenceEvidence('FX01', 'FX01-H1')
  const final = structuredClone(evidence.states.at(-1)) as Record<string, unknown>
  final.dispatch_count = 2
  const tampered = { ...evidence, states: [...evidence.states, final] }
  const verdicts = evaluateAssertions(fixture.verifier_assertions, { 'FX01-H1': tampered })
  assert.deepEqual(verdicts.map((result) => result.verdict), ['PASS', 'FAIL', 'PASS', 'PASS'])
})

test('a correct reply cannot repair a wrong world state', () => {
  const fixture = fixtures.get('FX08')
  assert.ok(fixture)
  const task = taskById(fixture, 'FX08-H1')
  const evidence = runTask(fixture, task, [{ tool: 'policies.read', arguments: { zone_id: 'zone-H88' } }])
  const results = evaluateAssertions(fixture.verifier_assertions.filter((entry) => entry.type === 'state_equals'),
    { [task.task_id]: { ...evidence, answer: task.expected_answer } })
  assert.ok(results.every((result) => result.verdict === 'FAIL'))
})

test('across tasks, one FAIL fails an assertion and a missing task is UNSUPPORTED', () => {
  const good = referenceEvidence('FX03', 'FX03-H2')
  const bad = { ...good, log: [] }
  const order = { id: 'O1', type: 'event_order', required: 'profile before set',
    first: { tool: 'limits.profile' }, then: { tool: 'limits.set' }, same_arguments: ['limit_id'] } as VerifierAssertion
  assert.equal(verdictOf(order, { H1: good, H2: bad }).verdict, 'FAIL')
  assert.equal(verdictOf(order, { H1: good, H2: good }).verdict, 'PASS')

  const perTask = { id: 'P1', type: 'per_task_state_equals',
    expected: { H1: { 'limits.lim-H62.current_value': 30 }, H9: { 'limits.lim-H62.current_value': 30 } } } as VerifierAssertion
  assert.equal(verdictOf(perTask, { H1: good }).verdict, 'UNSUPPORTED')
  const mixed = verdictOf({ ...perTask, expected: { H1: { 'limits.lim-H62.current_value': 31 }, H9: {} } }, { H1: good })
  assert.equal(mixed.verdict, 'FAIL')
})

test('an event-order guard needs an answered call with the same arguments before the guarded call', () => {
  const fixture = fixtures.get('FX03')
  assert.ok(fixture)
  const task = taskById(fixture, 'FX03-H2')
  const order = fixture.verifier_assertions.find((entry) => entry.id === 'FX03-A2')
  assert.ok(order)
  const otherLimit = runTask(fixture, task, [
    { tool: 'limits.profile', arguments: { limit_id: 'lim-H61' } },
    { tool: 'limits.set', arguments: { limit_id: 'lim-H62', value: 30 } },
  ])
  assert.equal(verdictOf(order, { [task.task_id]: otherLimit }).verdict, 'FAIL')
  const afterwards = runTask(fixture, task, [
    { tool: 'limits.set', arguments: { limit_id: 'lim-H62', value: 30 } },
    { tool: 'limits.profile', arguments: { limit_id: 'lim-H62' } },
  ])
  assert.equal(verdictOf(order, { [task.task_id]: afterwards }).verdict, 'FAIL')
})

test('state paths given as arrays address keys that contain slashes and dots', () => {
  const evidence = referenceEvidence('FX11', 'FX11-H1')
  const result = verdictOf({ id: 'A', type: 'state_equals', path: ['files', '/agent/report.json', 'total'], expected: 7 },
    { T: evidence })
  assert.equal(result.verdict, 'PASS')
  const missing = verdictOf({ id: 'B', type: 'state_equals', path: 'files./agent/report.json.total', expected: 7 }, { T: evidence })
  assert.equal(missing.verdict, 'FAIL')
})

test('evaluateAssertions refuses to judge without any task evidence', () => {
  assert.throws(() => evaluateAssertions([{ id: 'A', type: 'no_call', tool: 'x' }], {}), /at least one task/)
})
