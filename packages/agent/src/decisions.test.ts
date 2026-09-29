import assert from 'node:assert/strict'
import { test } from 'node:test'

import { packDecisionRequests } from './decision-requests.js'
import {
  checkEach,
  checkQuestions,
  excerpt,
  EXCERPT_MARKER,
  PICK_NONE,
  pickOne,
  pickQuestion,
  readChecks,
  readPick,
  type ChoiceAnswer,
  type ChoiceDecider,
  type ChoiceQuestion,
  type DecisionLimits,
  type DecisionResponse,
} from './decisions.js'
import { rank } from './decisions-rank.js'

// A 12 KB state leaves under 1 KB of question room per request: about nine items.
const LIMITS: DecisionLimits = { maxOptions: 12, maxQuestionBytes: 1_000, maxRequestBytes: 13_000 }

const serialize = (state: unknown, questions: Record<string, ChoiceQuestion>): string =>
  JSON.stringify({ questions, state })

type Decide = ChoiceDecider['decide']

/** A byte-counting fake: `measure` is the exact serializer, `decide` is scripted. */
const fakeDecider = (decide: Decide, limits: DecisionLimits = LIMITS): ChoiceDecider => ({
  decide,
  limits,
  measure: (state, questions) => ({
    questionBytes: Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [id, Buffer.byteLength(JSON.stringify(question))]),
    ),
    requestBytes: Buffer.byteLength(serialize(state, questions)),
  }),
})

const yesNo = (id: string, question: string) => ({ id, no: 'no', question, yes: 'yes' })

const answerAll = (side: 'yes' | 'no', probability: number): Decide => ({ questions }) => Promise.resolve({
  answers: Object.fromEntries(Object.keys(questions).map((id) => [id, {
    choice: side,
    probabilities: { no: side === 'no' ? probability : 1 - probability, yes: side === 'yes' ? probability : 1 - probability },
  }])),
  outcome: 'answered',
})

const STATE = { transcript: 'x'.repeat(12_000) }
const items = Array.from({ length: 40 }, (_, index) => yesNo(`i${String(index).padStart(2, '0')}`, `Is item ${index} still needed?`))

test('the packer lands 40 items over a 12 KB state in the number of requests the limits predict', () => {
  const decider = fakeDecider(answerAll('no', 0.95))
  const questions = checkQuestions('Judge each item.', items)
  const ordered = items.map((item) => [item.id, questions[item.id]!] as const)
  // Uniform question sizes: the limits predict how many fit one request.
  let perRequest = 0
  while (perRequest < ordered.length) {
    const candidate = Object.fromEntries(ordered.slice(0, perRequest + 1))
    if (decider.measure(STATE, candidate).requestBytes > LIMITS.maxRequestBytes) break
    perRequest += 1
  }
  assert.ok(perRequest > 1 && perRequest < 40, `a 12 KB state leaves room for some but not all: ${perRequest}`)
  const packed = packDecisionRequests(decider, STATE, ordered)
  assert.equal(packed.tooLarge.length, 0)
  assert.equal(packed.requests.length, Math.ceil(40 / perRequest))
  assert.deepEqual(packed.requests.flatMap((request) => request.ids), items.map((item) => item.id), 'item order kept')
  for (const request of packed.requests) {
    const measured = decider.measure(STATE, request.questions)
    assert.ok(measured.requestBytes <= LIMITS.maxRequestBytes, 'under the request cap')
    for (const bytes of Object.values(measured.questionBytes)) assert.ok(bytes <= LIMITS.maxQuestionBytes)
  }
})

test('checkEach: one failed request marks only its items; sure, unsure and both sides are read', async () => {
  let calls = 0
  const decider = fakeDecider(({ questions }) => {
    calls += 1
    if ('i05' in questions) return Promise.resolve({ outcome: 'unavailable', reason: 'error' })
    const answers: Record<string, ChoiceAnswer> = {}
    for (const id of Object.keys(questions)) {
      answers[id] = id === 'i30'
        ? { choice: 'no', probabilities: { no: 0.899, yes: 0.101 } }
        : { choice: 'no', probabilities: { no: 0.95, yes: 0.05 } }
    }
    return Promise.resolve({ answers, outcome: 'answered' })
  })
  const result = await checkEach(decider, { instructions: 'Judge each item.', items, minimum: 0.9, state: STATE })
  assert.equal(result.requests, calls)
  assert.equal(result.items.length, 40)
  const failed = result.items.filter((item) => item.verdict === 'unavailable')
  assert.ok(failed.length > 0 && failed.length < 40, 'only the failed request\'s items are unavailable')
  assert.ok(failed.every((item) => item.verdict === 'unavailable' && item.reason === 'error'))
  assert.ok(failed.some((item) => item.id === 'i05'))
  assert.ok(failed.every((item) => Number(item.id.slice(1)) < 10), 'the failed request is the first batch')
  const sure = result.items.find((item) => item.id === 'i20')
  assert.deepEqual(sure, { id: 'i20', other: 0.05, probability: 0.95, verdict: 'no' })
  const unsure = result.items.find((item) => item.id === 'i30')
  assert.deepEqual(unsure, { choice: 'no', id: 'i30', other: 0.101, probability: 0.899, verdict: 'unsure' })
  assert.equal(result.choices.filter((choice) => !choice.meetsThreshold).length, 1)
  assert.equal(result.choices.length, 40 - failed.length)
})

test('an oversize item is unavailable as too_large and the rest of its batch goes out', async () => {
  const decider = fakeDecider(answerAll('yes', 0.8))
  const big = yesNo('big', 'y'.repeat(LIMITS.maxQuestionBytes + 1))
  const result = await checkEach(decider, {
    instructions: '',
    items: [yesNo('a', 'A?'), big, yesNo('b', 'B?')],
    minimum: 0.7,
    state: STATE,
  })
  assert.equal(result.requests, 1)
  assert.deepEqual(result.items.map((item) => item.verdict), ['yes', 'unavailable', 'yes'])
  assert.deepEqual(result.items[1], { id: 'big', reason: 'too_large', verdict: 'unavailable' })
  const many = pickQuestion({ instructions: 'q', options: Array.from({ length: 13 }, (_, i) => ({ id: `o${i}`, text: 'x' })) })
  assert.deepEqual(packDecisionRequests(decider, {}, [['many', many]]), { requests: [], tooLarge: ['many'] })
})

test('one global concurrency limit and one deadline are honoured by a counting fake', async () => {
  // A cap that admits exactly one of these questions per request.
  const probe = fakeDecider(answerAll('yes', 0.9))
  const single: DecisionLimits = {
    ...LIMITS,
    maxRequestBytes: probe.measure(STATE, checkQuestions('', items.slice(0, 1))).requestBytes,
  }
  let inFlight = 0
  let peak = 0
  const counting = fakeDecider(async ({ questions }) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight -= 1
    return answerAll('yes', 0.9)({ questions, signal: new AbortController().signal, state: null })
  }, single)
  const five = items.slice(0, 5)
  const packed = packDecisionRequests(counting, STATE, five.map((item) => [item.id, checkQuestions('', [item])[item.id]!] as const))
  assert.equal(packed.requests.length, 5, 'the tight cap makes one request per item')
  const result = await checkEach(counting, { concurrency: 2, instructions: '', items: five, minimum: 0.5, state: STATE })
  assert.equal(peak, 2)
  assert.equal(result.requests, 5)

  let sent = 0
  const stalling = fakeDecider(({ signal }) => {
    sent += 1
    return new Promise<DecisionResponse>((resolve) => {
      signal.addEventListener('abort', () => resolve({ outcome: 'unavailable', reason: 'timeout' }), { once: true })
    })
  }, single)
  const timed = await checkEach(stalling, { concurrency: 1, deadlineMs: 20, instructions: '', items: five, minimum: 0.5, state: STATE })
  assert.equal(sent, 1, 'the deadline stops the queue')
  assert.equal(timed.requests, 1)
  assert.ok(timed.items.every((item) => item.verdict === 'unavailable' && item.reason === 'timeout'))
})

test('a decide that throws is the transport\'s fatal signal and propagates', async () => {
  const fatal = fakeDecider(() => Promise.reject(new Error('credits exhausted')))
  await assert.rejects(checkEach(fatal, { instructions: '', items: items.slice(0, 3), minimum: 0.5, state: STATE }), /credits/)
  await assert.rejects(pickOne(fatal, { instructions: 'q', minimum: 0.5, options: [{ id: 'a', text: 'A' }], state: {} }), /credits/)
})

test('pickOne: sure, a sure none as null, unsure at exactly minimum − 0.001, and unavailable', async () => {
  const answer = (choice: string, probability: number): Decide => () => Promise.resolve({
    answers: { pick: { choice, probabilities: { [choice]: probability } } },
    outcome: 'answered',
  })
  const input = { instructions: 'Which?', minimum: 0.9, none: 'None of these', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], state: {} }
  const sure = await pickOne(fakeDecider(answer('b', 0.9)), input)
  assert.equal(sure.outcome, 'sure')
  if (sure.outcome === 'sure') {
    assert.equal(sure.value, 'b')
    assert.deepEqual(sure.choices, [{ choice: 'b', meetsThreshold: true, probability: 0.9, questionId: 'pick' }])
  }
  const none = await pickOne(fakeDecider(answer(PICK_NONE, 0.95)), input)
  assert.equal(none.outcome, 'sure')
  if (none.outcome === 'sure') assert.equal(none.value, null)
  const unsure = await pickOne(fakeDecider(answer('a', 0.899)), input)
  assert.equal(unsure.outcome, 'unsure')
  const unavailable = await pickOne(fakeDecider(() => Promise.resolve({ outcome: 'unavailable', reason: 'no_lane' })), input)
  assert.deepEqual(unavailable, { outcome: 'unavailable', reason: 'no_lane' })
  const missing = readPick({ answers: {}, minimum: 0.5, questionId: 'pick' })
  assert.deepEqual(missing, { outcome: 'unavailable', reason: 'error' })
  assert.throws(() => pickQuestion({ instructions: 'q', options: [{ id: PICK_NONE, text: 'x' }] }), TypeError)
  assert.throws(() => pickQuestion({ instructions: 'q', options: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] }), TypeError)
  assert.deepEqual(pickQuestion(input).options, { a: 'A', b: 'B', none: 'None of these' })
})

test('the halves compose: checkQuestions and readChecks read a caller\'s own answers', () => {
  const questions = checkQuestions('Shared framing.', [yesNo('x', 'X?')])
  assert.deepEqual(questions, { x: { instructions: 'Shared framing.\n\nX?', options: { no: 'no', yes: 'yes' } } })
  const read = readChecks({
    answers: { x: { choice: 'yes', probabilities: { yes: 0.75 } } },
    items: [{ id: 'x' }, { id: 'missing' }],
    minimum: 0.7,
  })
  assert.deepEqual(read.items[0], { id: 'x', other: 0.25, probability: 0.75, verdict: 'yes' })
  assert.deepEqual(read.items[1], { id: 'missing', reason: 'error', verdict: 'unavailable' })
  assert.throws(() => checkQuestions('', [yesNo('d', 'a'), yesNo('d', 'b')]), TypeError)
})

test('rank: a tournament over three batches and an all-none batch', async () => {
  const candidates = Array.from({ length: 45 }, (_, index) => ({ id: `c${index}`, text: `Candidate ${index}` }))
  const score = (id: string): number => (Number(id.slice(1)) % 7) / 10
  let calls = 0
  // Twenty candidates and `none` need 21 options per question.
  const wide: DecisionLimits = { ...LIMITS, maxOptions: 21 }
  const decider = fakeDecider(({ questions }) => {
    calls += 1
    const answers: Record<string, ChoiceAnswer> = {}
    for (const [id, question] of Object.entries(questions)) {
      const ids = Object.keys(question.options).filter((option) => option !== PICK_NONE)
      const probabilities = Object.fromEntries(ids.map((option) => [option, score(option)]))
      probabilities[PICK_NONE] = 0.25
      const best = ids.reduce((top, option) => (score(option) > score(top) ? option : top))
      answers[id] = { choice: best, probabilities }
    }
    return Promise.resolve({ answers, outcome: 'answered' })
  }, wide)
  const result = await rank(decider, { candidates, none: 'None fits', query: 'Which app?', state: {} })
  assert.equal(result.outcome, 'ranked')
  assert.equal(calls, result.requests)
  assert.ok(result.choices.length === 4, 'three batch questions and one final round')
  assert.ok(result.ranked.length > 0 && result.ranked.length <= 20)
  assert.ok(result.ranked.every((entry) => score(entry.id) > 0.25), 'nothing at or under none survives')
  for (let index = 1; index < result.ranked.length; index += 1) {
    assert.ok(result.ranked[index - 1]!.score >= result.ranked[index]!.score, 'best first')
  }
  assert.equal(result.ranked[0]!.score, 0.6)

  const allNone = fakeDecider(({ questions }) => Promise.resolve({
    answers: Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, {
      choice: PICK_NONE,
      probabilities: Object.fromEntries(Object.keys(question.options).map((option) => [option, option === PICK_NONE ? 0.9 : 0.02])),
    }])),
    outcome: 'answered',
  }))
  const nothing = await rank(allNone, { candidates: candidates.slice(0, 5), none: 'None', query: 'Which?', state: {} })
  assert.deepEqual(nothing, { choices: nothing.choices, outcome: 'ranked', ranked: [], requests: 1 })
  assert.equal(nothing.choices[0]!.meetsThreshold, false)

  const failing = fakeDecider(() => Promise.resolve({ outcome: 'unavailable', reason: 'timeout' }))
  const unavailable = await rank(failing, { candidates, none: 'None', query: 'Which?', state: {} })
  assert.equal(unavailable.outcome, 'unavailable')
  assert.equal(unavailable.reason, 'timeout')
  assert.deepEqual(unavailable.ranked, [])
})

test('excerpt cuts on code points and marks the cut', () => {
  assert.equal(excerpt('short', 10), 'short')
  assert.equal(excerpt('😀😀😀😀😀', 3), `😀😀😀 ${EXCERPT_MARKER}`)
  assert.equal(excerpt('žluťoučký kůň ', 9), `žluťoučký ${EXCERPT_MARKER}`)
})
