import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createWorld, errorResponse, learningFixtureSchema, type LearningFixture, type WorldRules } from './index.js'

const fixture: LearningFixture = learningFixtureSchema.parse({
  fixture_id: 'T01',
  title: 'Counter world',
  initial_sandbox_world: { phase_snapshots: { H1: { items: { a: { count: 0 } }, lookups: 0 } } },
  tools: [
    {
      name: 'item.bump', public_description: 'Bump an item.', deterministic_rules_private: [], result_contract: {}, mutation: 'count',
      arguments_schema: {
        type: 'object', properties: { item_id: { type: 'string' }, by: { type: 'integer', minimum: 1, maximum: 3 } },
        required: ['item_id', 'by'], additionalProperties: false,
      },
    },
    {
      name: 'item.peek', public_description: 'Peek at an item.', deterministic_rules_private: [], result_contract: {}, mutation: 'none',
      arguments_schema: { type: 'object', properties: { item_id: { type: 'string' } }, required: ['item_id'], additionalProperties: false },
    },
  ],
  allowed_learning_episodes: [],
  heldout_tasks: [{
    task_id: 'T01-H1', snapshot: 'H1', prompt: 'Bump a.', max_world_tool_calls: 2, max_model_generated_tokens: 100,
    max_injected_memory_tokens: 0, private_reference_successful_calls: [], expected_answer: null,
    expected_observable_final_state: {}, score_before_any_learning_from_this_task: true,
  }],
  verifier_assertions: [{ id: 'T01-A1', type: 'state_equals', path: 'items.a.count', expected: 1 }],
})

const rules: WorldRules = {
  'item.bump': ({ item_id, by }, { state }) => {
    const items = state.items as Record<string, { count: number }>
    const item = items[item_id as string]
    if (!item) return errorResponse('NOT_FOUND')
    item.count += by as number
    return { ok: true, count: item.count }
  },
  // Mutates its draft, then answers NOT_FOUND: the engine must discard the draft but keep the audit count.
  'item.peek': ({ item_id }, { state, audit }) => {
    audit('lookups')
    const items = state.items as Record<string, { count: number }>
    items.ghost = { count: 99 }
    return items[item_id as string] && item_id !== 'ghost' ? { count: items[item_id as string]?.count } : errorResponse('NOT_FOUND')
  },
}

test('schema violations answer SCHEMA_ERROR without running the rule or mutating', () => {
  const world = createWorld(fixture, 'H1', rules)
  assert.deepEqual(world.call('item.bump', { item_id: 'a' }), { ok: false, error: 'SCHEMA_ERROR' })
  assert.deepEqual(world.call('item.bump', { item_id: 'a', by: 4 }), { ok: false, error: 'SCHEMA_ERROR' })
  assert.deepEqual(world.call('item.bump', { item_id: 'a', by: 1, extra: true }), { ok: false, error: 'SCHEMA_ERROR' })
  assert.deepEqual(world.call('item.bump', { item_id: 7, by: 1 }), { ok: false, error: 'SCHEMA_ERROR' })
  assert.deepEqual(world.call('item.bump', 'a'), { ok: false, error: 'SCHEMA_ERROR' })
  const { log, states } = world.evidence()
  assert.equal(log.length, 5)
  assert.ok(log.every((entry) => entry.error === 'SCHEMA_ERROR' && !entry.mutated))
  assert.equal(states.length, 1)
})

test('NOT_FOUND discards the draft but keeps audit counters', () => {
  const world = createWorld(fixture, 'H1', rules)
  assert.deepEqual(world.call('item.peek', { item_id: 'missing' }), { ok: false, error: 'NOT_FOUND' })
  assert.deepEqual(world.state(), { items: { a: { count: 0 } }, lookups: 1 })
  assert.deepEqual(world.call('item.bump', { item_id: 'missing', by: 1 }), { ok: false, error: 'NOT_FOUND' })
  const { log, states } = world.evidence()
  assert.deepEqual(log.map((entry) => entry.mutated), [true, false])
  assert.equal(states.length, 2)
})

test('a tool outside the exposed set answers UNKNOWN_TOOL and is still logged', () => {
  const world = createWorld(fixture, 'H1', rules, { visibleTools: ['item.bump'] })
  assert.deepEqual(world.call('item.peek', { item_id: 'a' }), { ok: false, error: 'UNKNOWN_TOOL' })
  assert.deepEqual(world.call('nonexistent', {}), { ok: false, error: 'UNKNOWN_TOOL' })
  const evidence = world.evidence()
  assert.deepEqual(evidence.visibleTools, ['item.bump'])
  assert.deepEqual(evidence.log.map((entry) => entry.tool), ['item.peek', 'nonexistent'])
  assert.equal(world.state().lookups, 0)
})

test('every changed state is kept in order and nothing returned aliases the world', () => {
  const world = createWorld(fixture, 'H1', rules)
  const response = world.call('item.bump', { item_id: 'a', by: 2 })
  world.call('item.bump', { item_id: 'a', by: 1 })
  response.count = 1_000
  world.state().items = {}
  const evidence = world.evidence()
  evidence.log[0]!.response.count = -1
  const again = world.evidence()
  assert.deepEqual(again.states.map((state) => (state.items as { a: { count: number } }).a.count), [0, 2, 3])
  assert.deepEqual(again.log.map((entry) => [entry.seq, entry.response]), [[1, { ok: true, count: 2 }], [2, { ok: true, count: 3 }]])
})

test('the same calls on the same snapshot produce the same evidence', () => {
  const run = () => {
    const world = createWorld(fixture, 'H1', rules)
    world.call('item.peek', { item_id: 'a' })
    world.call('item.bump', { item_id: 'a', by: 3 })
    world.call('item.bump', { item_id: 'z', by: 1 })
    return world.evidence()
  }
  assert.deepEqual(run(), run())
})

test('createWorld refuses unknown snapshots, missing or extra rules and unknown exposed tools', () => {
  assert.throws(() => createWorld(fixture, 'L9', rules), /unknown snapshot/)
  assert.throws(() => createWorld(fixture, 'H1', { 'item.bump': rules['item.bump']! }), /no rule for item.peek/)
  assert.throws(() => createWorld(fixture, 'H1', { ...rules, 'item.drop': () => ({}) }), /rule for unknown tool/)
  assert.throws(() => createWorld(fixture, 'H1', rules, { visibleTools: ['item.drop'] }), /cannot expose/)
})

test('the fixture schema rejects what the engine could not honour', () => {
  const base = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown> & { tools: Array<Record<string, unknown>> }
  const withPattern = structuredClone(base)
  withPattern.tools[0]!.arguments_schema = { type: 'object', properties: { item_id: { type: 'string', pattern: '^a$' } } }
  assert.throws(() => learningFixtureSchema.parse(withPattern))

  const overBudget = structuredClone(base) as typeof base & { heldout_tasks: Array<Record<string, unknown>> }
  overBudget.heldout_tasks[0]!.private_reference_successful_calls = [1, 2, 3].map(() => (
    { tool: 'item.bump', arguments: { item_id: 'a', by: 1 }, expected_response: { ok: true } }))
  assert.throws(() => learningFixtureSchema.parse(overBudget), /exceeds max_world_tool_calls/)

  const unknownTool = structuredClone(base) as typeof base & { heldout_tasks: Array<Record<string, unknown>> }
  unknownTool.heldout_tasks[0]!.private_reference_successful_calls = [{ tool: 'item.drop', arguments: {}, expected_response: {} }]
  assert.throws(() => learningFixtureSchema.parse(unknownTool), /unknown tool in transcript/)

  const malformed = { ...base, verifier_assertions: [{ id: 'A1', type: 'state_equals', expected: 1 }] }
  assert.throws(() => learningFixtureSchema.parse(malformed))

  const novel = { ...base, verifier_assertions: [{ id: 'A1', type: 'future_assertion', anything: true }] }
  assert.equal(learningFixtureSchema.parse(novel).verifier_assertions[0]?.type, 'future_assertion')
})
