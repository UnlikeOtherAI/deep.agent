import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMPACTION_NOTE_FENCE_TAG,
  compactContext,
  isCompactionNote,
  selectCompactionSlice,
} from './context-compaction.js'
import { estimateMessagesTokens, trimConversationToFit } from './context-management.js'
import {
  applyPruneDecisions,
  applyPruneVerdicts,
  isPruneMarker,
  PRUNE_MARKER_PREFIX,
  PRUNE_WHOLE_ITEM_BYTES,
  PRUNED_SOURCES_FENCE_TAG,
  pruneThenNote,
  selectPrunableItems,
  type PruneItem,
  type PruneVerdict,
} from './context-pruning.js'
import { EXCERPT_MARKER } from './decisions.js'
import type { ProviderMessage, ProviderToolCall } from './model.js'

const system = (content: string): ProviderMessage => ({ content, role: 'system' })
const user = (content: string): ProviderMessage => ({ content, role: 'user' })
const assistant = (content: string | null, toolCalls?: ProviderToolCall[]): ProviderMessage =>
  toolCalls ? { content, role: 'assistant', toolCalls } : { content, role: 'assistant' }
const tool = (toolCallId: string, content: string): ProviderMessage => ({ content, role: 'tool', toolCallId })
const call = (toolCallId: string, toolName: string, args: Record<string, unknown>): ProviderToolCall =>
  ({ arguments: args, toolCallId, toolName })

const url1 = 'https://evidence.example/reports/full?source=late'
const url2 = 'https://docs.example.test/api/v2/items?page=3'
const url3 = 'https://api.example.test/v1/items/7'
// A 30,000-character tool result with its URLs past every preview.
const bigResult = `${'lorem ipsum dolor sit amet '.repeat(1_100)}\nsee ${url1} and ${url2}`
const newest = 'Now the newest request: summarise everything so far.'
// A bulky person turn with no verdict: kept verbatim by the prune, excerpted by the note stage.
const slang = `pls chk teh nubmers agian and ping me when its done ${'and also the totals for each region, one by one, no rounding. '.repeat(30)}`

const transcript = (): ProviderMessage[] => [
  system('Anchor: platform instructions.'),                                   // 0  system, never judged
  user('Ahoj, prosím zkontroluj čísla v tom reportu, hlavně tržby za Q3.'),   // 1  person (Czech)
  assistant('Jasně, podívám se na to.'),                                      // 2  agent text turn
  assistant(null, [call('c1', 'search', { q: 'Q3 report' })]),                // 3  tool group, not whole
  tool('c1', bigResult),                                                      // 4
  user(slang),                                                                // 5  person (slang, misspelled), bulky
  assistant(null, [call('c2', 'fetch', { id: 7 })]),                          // 6  tool group, whole
  tool('c2', `{"url":"${url3}","total":4200}`),                               // 7
  user('mach es rot, bitte'),                                                 // 8  person (German), superseded
  user('actually make it blue, not red'),                                     // 9  person
  user('🎉🎉🎉'),                                                              // 10 person, emoji only
  assistant(`Done: it is blue now. ${'Details. '.repeat(260)}`),              // 11 agent, over the whole size
  user(newest),                                                               // 12 the pinned turn
  assistant(null, [call('c3', 'notes', {})]),                                 // 13 the newest group: protected
  tool('c3', 'notes result'),                                                 // 14
]

const pin = (m: ProviderMessage): boolean => m.role === 'user' && m.content === newest
const isPerson = (m: ProviderMessage): boolean => m.role === 'user' && !isCompactionNote(m) && !isPruneMarker(m)
const select = (messages: ProviderMessage[]) => selectPrunableItems(messages, { isPerson, pin, protectNewest: 1 })

// Verdicts scripted by item id: P(no) for `needed` and `verbatim`.
const script: Record<string, [number | null, number | null]> = {
  '1': [0.99, 0.95],   // a person's turn: excerpt at most, never dropped
  '10': [0.99, null],  // emoji only, no verbatim answer: kept
  '11': [0.99, 0.99],  // a long agent turn not seen whole: excerpt, never dropped
  '2': [0.95, null],   // an agent turn seen whole: dropped
  '3': [0.99, 0.99],   // a tool group not seen whole: truncated, never dropped
  '5': [null, null],   // unavailable: kept verbatim
  '6': [0.95, 0.2],    // a tool group seen whole: dropped
  '8': [0.99, 0.99],   // superseded person turn: excerpted, never dropped
  '9': [0.3, 0.3],     // kept
}
const scripted = (items: readonly PruneItem[]): PruneVerdict[] =>
  items.map((item) => ({ id: item.id, needed: script[item.id]?.[0] ?? null, verbatim: script[item.id]?.[1] ?? null }))

test('candidates are whole groups; system, the note, the pin and the newest are never among them', () => {
  const items = select(transcript())
  assert.deepEqual(items.map((item) => item.id), ['1', '2', '3', '5', '6', '8', '9', '10', '11'])
  assert.deepEqual(items.map((item) => item.kind), [
    'person', 'agent', 'tool_work', 'person', 'tool_work', 'person', 'person', 'person', 'agent',
  ])
  const big = items.find((item) => item.id === '3')!
  assert.equal(big.messages.length, 2, 'the call and its result stay one item')
  assert.equal(big.whole, false)
  assert.ok(big.text.endsWith(EXCERPT_MARKER))
  assert.ok(Buffer.byteLength(big.text) <= PRUNE_WHOLE_ITEM_BYTES + EXCERPT_MARKER.length + 1)
  assert.equal(big.reference, 'search({"q":"Q3 report"})')
  const small = items.find((item) => item.id === '6')!
  assert.equal(small.whole, true)
  assert.ok(small.text.includes(url3))
  assert.equal(items.find((item) => item.id === '11')!.whole, false)
  assert.equal(items.find((item) => item.id === '10')!.text, '[user]\n🎉🎉🎉')
  assert.ok(items.every((item) => item.tokens === estimateMessagesTokens(item.messages)))
})

test('verdicts: a person is never dropped, an item not seen whole is excerpted at most, a tool item truncates', () => {
  const items = select(transcript())
  const decisions = applyPruneVerdicts(items, scripted(items))
  assert.deepEqual(Object.fromEntries(decisions.map((d) => [d.id, d.keep])), {
    '1': 'excerpt',
    '10': 'verbatim',
    '11': 'excerpt',
    '2': 'drop',
    '3': 'truncated',
    '5': 'verbatim',
    '6': 'drop',
    '8': 'excerpt',
    '9': 'verbatim',
  })
  // Whatever the verdict says, a person's turn is not dropped and a head is not dropped.
  const extreme = applyPruneVerdicts(items, items.map((item) => ({ id: item.id, needed: 1, verbatim: 1 })))
  for (const decision of extreme) {
    const item = items.find((candidate) => candidate.id === decision.id)!
    if (item.kind === 'person') assert.notEqual(decision.keep, 'drop', `person ${item.id}`)
    if (!item.whole) assert.notEqual(decision.keep, 'drop', `head ${item.id}`)
  }
  // Just under the threshold keeps verbatim.
  const under = applyPruneVerdicts(items, items.map((item) => ({ id: item.id, needed: 0.899, verbatim: 0.899 })))
  assert.ok(under.every((d) => d.keep === 'verbatim'))
})

test('decisions: groups never split, markers and the source list past the preview', () => {
  const messages = transcript()
  const items = select(messages)
  const pruned = applyPruneDecisions(messages, applyPruneVerdicts(items, scripted(items)))
  assert.ok(estimateMessagesTokens(pruned) < estimateMessagesTokens(messages) / 4)
  // Dropped: the agent's text turn and the whole tool group (call and result together).
  assert.ok(!pruned.some((m) => m.content === 'Jasně, podívám se na to.'))
  assert.ok(!pruned.some((m) => m.role === 'tool' && m.toolCallId === 'c2'))
  assert.ok(!pruned.some((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.toolCallId === 'c2')))
  // Truncated: the call kept whole, the result cut to its head with a note.
  const truncatedCall = pruned.find((m) => m.role === 'assistant' && m.toolCalls?.[0]?.toolCallId === 'c1')
  assert.ok(truncatedCall)
  const truncatedResult = pruned.find((m) => m.role === 'tool' && m.toolCallId === 'c1')
  assert.ok(truncatedResult && truncatedResult.content !== null)
  assert.ok(truncatedResult.content.length < 400)
  assert.match(truncatedResult.content, /\[truncated: \d+ characters omitted\]$/)
  assert.equal(pruned.indexOf(truncatedResult), pruned.indexOf(truncatedCall) + 1, 'the group stays contiguous')
  // Excerpted: the long agent turn ends with the marker; short person turns are unchanged text.
  const excerpted = pruned.find((m) => m.role === 'assistant' && m.content?.startsWith('Done: it is blue now.'))
  assert.ok(excerpted && excerpted.content !== null)
  assert.ok(excerpted.content.endsWith(EXCERPT_MARKER))
  assert.ok(excerpted.content.length <= 300 + EXCERPT_MARKER.length + 1)
  assert.ok(pruned.some((m) => m.content === 'mach es rot, bitte'))
  assert.ok(pruned.some((m) => m.content === '🎉🎉🎉'))
  assert.ok(pruned.some((m) => m.content === slang), 'a turn with no verdict is kept verbatim')
  // One omission marker where the first drop was, carrying the URLs past the preview.
  const markers = pruned.filter(isPruneMarker)
  assert.equal(markers.length, 1)
  const marker = markers[0]!
  assert.ok(marker.content?.startsWith(`${PRUNE_MARKER_PREFIX} 2 dropped, 1 truncated`))
  assert.ok(marker.content?.includes(`<${PRUNED_SOURCES_FENCE_TAG} `))
  for (const url of [url1, url2, url3]) assert.ok(marker.content?.includes(url), url)
  assert.equal(pruned.indexOf(marker), 2, 'in place of the first dropped group')
  // The pinned turn and the protected newest group are untouched.
  assert.ok(pruned.some(pin))
  assert.equal(pruned.at(-1)?.content, 'notes result')
  // A dropped tool group with a text turn keeps that text as a plain assistant turn.
  const withText: ProviderMessage[] = [
    system('s'),
    assistant('Searching now.', [call('c9', 'search', {})]),
    tool('c9', 'nothing'),
    user('later'),
    user(newest),
  ]
  const kept = applyPruneDecisions(withText, [{ id: '1', keep: 'drop' }])
  assert.deepEqual(kept.filter((m) => m.role === 'assistant'), [{ content: 'Searching now.', role: 'assistant' }])
  // A decision to drop a group headed by a person's message is refused.
  assert.deepEqual(applyPruneDecisions(withText, [{ id: '3', keep: 'drop' }]), withText)
})

test('the ladder: pruned at or under target, pruned+note above it, note without a decider, failed when the note fails', async () => {
  const noteText = '## State\n- Q3 revenue checked; it is blue now.\n\n## Sources\n- none'
  const jev = await pruneThenNote({
    decide: (items) => Promise.resolve(scripted(items)),
    generateNote: () => Promise.reject(new Error('must not be called')),
    isPerson,
    messages: transcript(),
    pin,
    protectNewest: 1,
    state: {},
    targetTokens: 3_000,
  })
  assert.equal(jev.method, 'pruned')
  assert.ok(jev.afterTokens <= 3_000 && jev.afterTokens < jev.beforeTokens)
  assert.equal(jev.verdicts.length, 9)
  assert.ok(jev.messages.some(pin), 'the pinned turn is present after pruning')
  assert.equal(jev.messages.filter(isPruneMarker).length, 1)

  const prompts: string[] = []
  const both = await pruneThenNote({
    decide: (items) => Promise.resolve(scripted(items)),
    generateNote: (prompt) => { prompts.push(prompt); return Promise.resolve(noteText) },
    isPerson,
    messages: transcript(),
    pin,
    protectNewest: 1,
    state: {},
    targetTokens: 700,
  })
  assert.equal(both.method, 'pruned+note')
  assert.ok(both.afterTokens <= 700, `postcondition: ${both.afterTokens} ≤ 700`)
  assert.ok(both.messages.some(pin), 'the pinned turn is present after the note')
  assert.equal(both.messages[0]?.role, 'system')
  const note = both.messages.find((m) => m.role === 'user' && m.content.includes(COMPACTION_NOTE_FENCE_TAG))
  assert.ok(note && note.content !== null)
  for (const url of [url1, url2, url3]) assert.ok(note.content.includes(url), `the note keeps ${url}`)
  assert.ok(prompts[0]!.includes(url3), 'the pruned sources reach the note prompt')
  // A person's elder turns stay as excerpts before the note, in order, with the pin verbatim.
  const before = both.messages.slice(0, both.messages.indexOf(note))
  assert.ok(before.some((m) => m.content === 'actually make it blue, not red'))
  assert.ok(before.some((m) => m.content === '🎉🎉🎉'))
  assert.ok(!before.some((m) => m.role === 'assistant'), 'agent turns were folded')
  assert.ok(before.indexOf(before.find((m) => m.content === 'mach es rot, bitte')!) < before.indexOf(before.find(pin)!))
  assert.equal(both.messages.at(-1)?.content, 'notes result', 'the newest group is the tail')

  const plain = await pruneThenNote({
    decide: null,
    generateNote: () => Promise.resolve(noteText),
    isPerson,
    messages: transcript(),
    pin,
    state: {},
    targetTokens: 700,
  })
  assert.equal(plain.method, 'note')
  assert.deepEqual(plain.verdicts, [])
  assert.ok(plain.messages.some(pin))

  const thrown = await pruneThenNote({
    decide: () => Promise.reject(new Error('lane down')),
    generateNote: () => Promise.resolve(noteText),
    isPerson,
    messages: transcript(),
    pin,
    state: {},
    targetTokens: 700,
  })
  assert.equal(thrown.method, 'note', 'no verdicts: the ladder starts at the note over the unpruned list')
  assert.ok(thrown.decisions.every((d) => d.keep === 'verbatim'))

  const original = transcript()
  const failed = await pruneThenNote({
    decide: (items) => Promise.resolve(scripted(items)),
    generateNote: () => Promise.resolve('   '),
    isPerson,
    messages: original,
    pin,
    protectNewest: 1,
    state: {},
    targetTokens: 700,
  })
  assert.equal(failed.method, 'failed')
  assert.ok(failed.messages.some(pin))
  assert.ok(failed.afterTokens < failed.beforeTokens, 'the pruned list is handed back for the caller to decide')
  assert.notStrictEqual(failed.messages, original)
})

test('the previous note is folded forward with its sources', async () => {
  const first = await compactContext({
    generateNote: () => Promise.resolve(`## State\n- found the report.\n\n## Sources\n- ${url1} — the report`),
    messages: [
      system('s'),
      assistant(null, [call('c1', 'search', {})]),
      tool('c1', `${'z'.repeat(6_000)} ${url1}`),
      user('and now?'),
    ],
    targetTokens: 800,
  })
  assert.equal(first.kind, 'compacted')
  if (first.kind !== 'compacted') return
  const previous = first.messages.find(isCompactionNote)!
  const prompts: string[] = []
  const second = await pruneThenNote({
    decide: null,
    generateNote: (prompt) => { prompts.push(prompt); return Promise.resolve('## State\n- more.\n\n## Sources\n- none') },
    isPerson,
    messages: [
      system('s'),
      previous,
      assistant(null, [call('c2', 'fetch', {})]),
      tool('c2', `${'y'.repeat(6_000)} ${url2}`),
      user(newest),
    ],
    pin,
    state: {},
    targetTokens: 800,
  })
  assert.equal(second.method, 'note')
  assert.ok(prompts[0]!.includes('<prior_compaction_note '), 'the prior note is in the prompt')
  assert.ok(prompts[0]!.includes('found the report'))
  assert.equal(second.messages.filter(isCompactionNote).length, 1, 'one note, the old one folded')
  const note = second.messages.find(isCompactionNote)!
  assert.ok(note.content?.includes(url1) && note.content.includes(url2), 'sources from both generations')
  assert.ok(second.messages.some(pin))
})

test('the slice keeps system messages and the pin in place instead of hoisting them', () => {
  const messages: ProviderMessage[] = [
    system('anchor'),
    user('old question'),
    assistant(`old answer ${'a'.repeat(4_000)}`),
    system('run block: the clock'),
    user(newest),
    assistant(null, [call('c1', 'work', {})]),
    tool('c1', 'result'),
  ]
  const slice = selectCompactionSlice(messages, 1_300, { isPerson, pin })
  assert.ok(slice)
  assert.deepEqual(slice.kept.map((m) => m.content), ['anchor', 'old question'])
  assert.deepEqual(slice.system.map((m) => m.content), ['anchor'])
  assert.equal(slice.elder.length, 2, 'the person turn is in the elder for the note and kept as an excerpt')
  // The run block and the pinned turn sit after the cut: they stay in the tail, in place, not hoisted.
  assert.deepEqual(slice.tail.map((m) => m.content?.slice(0, 9) ?? null), ['run block', newest.slice(0, 9), null, 'result'])
  // A pin older than the cut is kept in place before the note, whatever the budget.
  const early = selectCompactionSlice([
    system('anchor'),
    user(newest),
    assistant(`work ${'w'.repeat(4_000)}`),
    assistant(`more ${'w'.repeat(4_000)}`),
    user('follow-up'),
  ], 1_300, { isPerson, pin })
  assert.ok(early)
  assert.deepEqual(early.kept.map((m) => m.content), ['anchor', newest])
  assert.equal(early.elder.length, 2)
  assert.deepEqual(early.tail.map((m) => m.content), ['follow-up'])
  // No pin, no isPerson: today's shape, systems first because they were first.
  const plain = selectCompactionSlice(messages.slice(0, 3).concat(messages.slice(4)), 1_300)
  assert.ok(plain)
  assert.deepEqual(plain.kept, plain.system)
})

test('the trim keeps system messages in place and the pin whatever the budget, or returns null', () => {
  const messages: ProviderMessage[] = [
    system('anchor'),
    user(`old ${'x'.repeat(2_000)}`),
    user(newest),
    system('run block'),
    assistant(`new ${'y'.repeat(2_000)}`),
  ]
  const trimmed = trimConversationToFit(messages, 60, { pin })
  assert.ok(trimmed)
  assert.deepEqual(trimmed.map((m) => m.content), ['anchor', newest, 'run block'])
  const room = trimConversationToFit(messages, 600, { pin })
  assert.ok(room)
  assert.deepEqual(room.map((m) => m.content?.slice(0, 6)), ['anchor', newest.slice(0, 6), 'run bl', 'new yy'])
  assert.equal(trimConversationToFit(messages, 20, { pin }), null, 'the pin and the systems alone exceed the budget')
  assert.equal(trimConversationToFit([system('s'), user(newest)], 5, { pin }), null)
  // Without a pin the legacy shape holds: an array, never null, the schemas subtracted.
  const legacy = trimConversationToFit(messages, 60, 10)
  assert.deepEqual(legacy.map((m) => m.content), ['anchor', 'run block'])
  const under = trimConversationToFit(messages, 100_000)
  assert.deepEqual(under, messages)
  assert.notStrictEqual(under, messages)
})
