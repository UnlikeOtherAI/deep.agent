import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProviderMessage } from './model.js'
import { assemble } from './prompt-assembly.js'
import {
  cacheMarkerPlan,
  layoutPrompt,
  promptCacheKey,
  skillInstructionsSection,
  type PromptSegment,
} from './prompt-layout.js'
import { materializeSkillArtifact, promoteSkill, SkillRuntimeFetchError } from './skill-artifact.js'

const system = (content: string): ProviderMessage => ({ content, role: 'system' })
const user = (content: string): ProviderMessage => ({ content, role: 'user' })

const anchor = system('You are the agent. Platform instructions.')
const skill = system('<skill_instructions>\nFollow the procedure.\n</skill_instructions>')
const conversation = [user('earlier question'), { content: 'earlier answer', role: 'assistant' } as ProviderMessage]
const runBlock = (clock: string): ProviderMessage => system(`The time is ${clock}. Memory: none.`)
const turn = user('the question now')

const segments = (clock: string, extraPrefix: PromptSegment[] = []): PromptSegment[] => [
  { id: 'anchor', messages: [anchor], stability: 'prefix' },
  ...extraPrefix,
  { id: 'run', messages: [runBlock(clock)], stability: 'run' },
  { id: 'turn', messages: [turn], stability: 'turn' },
]

test('breakpoints: one, two and three prefix segments; empty segments contribute nothing', () => {
  const one = layoutPrompt(segments('10:00'))
  assert.equal(one.messages.length, 3)
  assert.deepEqual(one.cacheBreakpoints, [0, 2], 'the anchor is both first and last prefix; the last message overall')

  const two = layoutPrompt(segments('10:00', [{ id: 'skill', messages: [skill], stability: 'prefix' }]))
  assert.deepEqual(two.cacheBreakpoints, [0, 1, 3])
  assert.deepEqual(two.segments.map((s) => [s.id, s.start, s.end]), [['anchor', 0, 1], ['skill', 1, 2], ['run', 2, 3], ['turn', 3, 4]])

  const three = layoutPrompt(segments('10:00', [
    { id: 'skill', messages: [skill], stability: 'prefix' },
    { id: 'conversation', messages: conversation, stability: 'prefix' },
  ]))
  assert.deepEqual(three.cacheBreakpoints, [0, 3, 5], 'anchor, the end of the conversation, the turn')

  const withEmpty = layoutPrompt([
    { id: 'anchor', messages: [anchor], stability: 'prefix' },
    { id: 'skill', messages: [], stability: 'prefix' },
    { id: 'state', messages: [], stability: 'prefix' },
    { id: 'turn', messages: [turn], stability: 'turn' },
  ])
  assert.deepEqual(withEmpty.cacheBreakpoints, [0, 1])

  const onlyTurn = layoutPrompt([{ id: 'turn', messages: [turn], stability: 'turn' }])
  assert.deepEqual(onlyTurn.cacheBreakpoints, [0])
  assert.deepEqual(layoutPrompt([]).cacheBreakpoints, [])
})

test('the order of stability never goes back', () => {
  assert.throws(() => layoutPrompt([
    { id: 'run', messages: [runBlock('10:00')], stability: 'run' },
    { id: 'anchor', messages: [anchor], stability: 'prefix' },
  ]), /cannot follow/)
  assert.throws(() => layoutPrompt([
    { id: 'turn', messages: [turn], stability: 'turn' },
    { id: 'run', messages: [runBlock('10:00')], stability: 'run' },
  ]), /cannot follow/)
  // Two prefix segments, then two run segments: allowed.
  assert.doesNotThrow(() => layoutPrompt([
    { id: 'a', messages: [anchor], stability: 'prefix' },
    { id: 'b', messages: [skill], stability: 'prefix' },
    { id: 'c', messages: [runBlock('10:00')], stability: 'run' },
    { id: 'd', messages: [runBlock('11:00')], stability: 'run' },
  ]))
})

test('the key is stable across runs an hour apart and changes exactly with a tool name or the anchor', () => {
  const tools = ['b_tool', 'a_tool']
  const early = layoutPrompt(segments('10:00')).promptCacheKey('gpt-4.1', tools)
  const late = layoutPrompt(segments('11:00')).promptCacheKey('gpt-4.1', tools)
  assert.equal(early, late)
  assert.match(early, /^[0-9a-f]{40}$/)
  assert.equal(early, layoutPrompt(segments('12:00')).promptCacheKey('gpt-4.1', ['a_tool', 'b_tool']), 'tool order does not matter')
  assert.notEqual(early, layoutPrompt(segments('10:00')).promptCacheKey('gpt-4.1', [...tools, 'c_tool']))
  assert.notEqual(early, layoutPrompt(segments('10:00')).promptCacheKey('gpt-4o', tools))
  const movedAnchor = layoutPrompt([
    { id: 'anchor', messages: [system('You are the agent. Edited.')], stability: 'prefix' },
    { id: 'turn', messages: [turn], stability: 'turn' },
  ])
  assert.notEqual(early, movedAnchor.promptCacheKey('gpt-4.1', tools))
  // A later prefix segment moving does not move the key: only the anchor is hashed.
  const movedSkill = layoutPrompt(segments('10:00', [{ id: 'skill', messages: [skill], stability: 'prefix' }]))
  assert.equal(early, movedSkill.promptCacheKey('gpt-4.1', tools))
  // The same hash Nessie computes today: model, sorted names, JSON of the anchor.
  assert.equal(early, promptCacheKey('gpt-4.1', tools, anchor))
  assert.equal(layoutPrompt([]).promptCacheKey('gpt-4.1', tools), promptCacheKey('gpt-4.1', tools, undefined))
})

test('every shape has its plan', () => {
  const layout = layoutPrompt(segments('10:00', [{ id: 'skill', messages: [skill], stability: 'prefix' }]))
  const key = layout.promptCacheKey('claude-sonnet-4', ['x'])
  assert.deepEqual(cacheMarkerPlan(layout, 'claude-sonnet-4', ['x'], 'anthropic-messages'), {
    breakpoints: [0, 1, 3],
    shape: 'anthropic-messages',
  })
  assert.deepEqual(cacheMarkerPlan(layout, 'claude-sonnet-4', ['x'], 'openai-chat'), {
    promptCacheKey: key,
    shape: 'openai-chat',
  })
  assert.deepEqual(cacheMarkerPlan(layout, 'claude-sonnet-4', ['x'], 'openai-chat', { blockMarkers: true }), {
    blockMarkers: [0, 1, 3],
    promptCacheKey: key,
    shape: 'openai-chat',
  })
  assert.deepEqual(cacheMarkerPlan(layout, 'claude-sonnet-4', ['x'], 'openai-responses'), {
    promptCacheKey: key,
    shape: 'openai-responses',
  })
  assert.deepEqual(cacheMarkerPlan(layout, 'claude-sonnet-4', ['x'], 'none'), { shape: 'none' })
})

test('the skill section is the text assemble renders, and only a sealed value is accepted', async () => {
  const artifact = await promoteSkill({
    classification: 'PUBLIC',
    fetchedAt: '2026-09-08T00:00:00.000Z',
    fetcher: () => Promise.reject(new Error('no references to fetch')),
    references: [],
    scanner: () => ({ findings: [] }),
    source: '  Check the numbers twice.\nReport in Czech: "zkontroluj čísla".  ',
  })
  const materialized = await materializeSkillArtifact(artifact, { get: () => Promise.resolve(undefined) })
  const section = skillInstructionsSection(materialized)
  assert.equal(section, '<skill_instructions>\nCheck the numbers twice.\nReport in Czech: "zkontroluj čísla".\n</skill_instructions>')
  const assembled = assemble({ recalled: [], skillInstructions: materialized, systemPrompt: 'Persona', userInput: 'hi' })
  const systemMessage = assembled.messages[0]!
  assert.equal(systemMessage.role, 'system')
  assert.ok(systemMessage.content?.includes(`\n\n${section}\n\n`), 'assemble carries the same section, as one of its blocks')
  assert.throws(
    () => skillInstructionsSection({ text: 'raw' } as unknown as typeof materialized),
    SkillRuntimeFetchError,
  )
})
