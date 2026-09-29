// The generic decision helper: choice questions over a shared state, answered
// by a product's classifier through the `ChoiceDecider` interface.
//
// Which model answers, where it runs and what it costs are the product's; the
// orchestration over it — framing a question, reading a distribution against
// a threshold, packing many questions into few requests under one limiter and
// one deadline — is the same for every product and lives here. Three shapes
// (`pickOne`, `checkEach`, `rank`) are built from exported halves so a caller
// that already owns a request can fold the same questions into it and read
// them the same way. Thresholds are the caller's; the helper fixes none.

import { packDecisionRequests, runDecisionRequests } from './decision-requests.js'

export type ChoiceQuestion = { instructions: string; options: Record<string, string> }
export type ChoiceAnswer = { choice: string; probabilities: Record<string, number> }
export type DecisionLimits = { maxOptions: number; maxQuestionBytes: number; maxRequestBytes: number }
export type DecisionUnavailableReason = 'no_lane' | 'too_large' | 'timeout' | 'error'
export type DecisionMeasure = { requestBytes: number; questionBytes: Record<string, number> }
export type DecisionResponse =
  | { outcome: 'answered'; answers: Record<string, ChoiceAnswer> }
  | { outcome: 'unavailable'; reason: DecisionUnavailableReason }

/** The product's decision model: one request of choice questions over a shared state. */
export interface ChoiceDecider {
  readonly limits: DecisionLimits
  /** Exact bytes as the transport will send them; the packer sizes with this, never with an estimate. */
  measure(state: unknown, questions: Record<string, ChoiceQuestion>): DecisionMeasure
  decide(input: { state: unknown; questions: Record<string, ChoiceQuestion>; signal: AbortSignal }): Promise<DecisionResponse>
}

/** One answered question as the audit sees it. */
export type DecisionChoice = { questionId: string; choice: string; probability: number; meetsThreshold: boolean }

export type DecisionOutcome<T> =
  | { outcome: 'sure'; value: T; choices: DecisionChoice[] }
  | { outcome: 'unsure'; choices: DecisionChoice[] }
  | { outcome: 'unavailable'; reason: DecisionUnavailableReason }

export const EXCERPT_MARKER = '[excerpt]'

/** Cut text to `limit` code points, never silently: a cut text ends with the marker. */
export const excerpt = (value: string, limit: number): string => {
  const points = Array.from(value)
  if (points.length <= limit) return value
  return `${points.slice(0, limit).join('').trimEnd()} ${EXCERPT_MARKER}`
}

/** The reserved option id for "none of these"; `readPick` returns it as `null`. */
export const PICK_NONE = 'none'

export type PickOption = { id: string; text: string }

/** The question half of `pickOne`: one choice question, `none` offered when given. */
export const pickQuestion = (input: {
  instructions: string
  options: ReadonlyArray<PickOption>
  none?: string
}): ChoiceQuestion => {
  const options: Record<string, string> = {}
  for (const option of input.options) {
    if (option.id === PICK_NONE) throw new TypeError(`pickQuestion: option id ${JSON.stringify(PICK_NONE)} is reserved`)
    if (Object.hasOwn(options, option.id)) throw new TypeError(`pickQuestion: duplicate option id ${JSON.stringify(option.id)}`)
    options[option.id] = option.text
  }
  if (input.none !== undefined) options[PICK_NONE] = input.none
  return { instructions: input.instructions, options }
}

/** The answer half of `pickOne`: the chosen id at `minimum` or above, `null` for a sure `none`. */
export const readPick = (input: {
  questionId: string
  answers: Record<string, ChoiceAnswer>
  minimum: number
}): DecisionOutcome<string | null> => {
  const answer = input.answers[input.questionId]
  if (!answer) return { outcome: 'unavailable', reason: 'error' }
  const probability = answer.probabilities[answer.choice] ?? 0
  const meetsThreshold = probability >= input.minimum
  const choice: DecisionChoice = { choice: answer.choice, meetsThreshold, probability, questionId: input.questionId }
  if (!meetsThreshold) return { choices: [choice], outcome: 'unsure' }
  return { choices: [choice], outcome: 'sure', value: answer.choice === PICK_NONE ? null : answer.choice }
}

export const pickOne = async (
  decider: ChoiceDecider,
  input: {
    instructions: string
    options: ReadonlyArray<PickOption>
    none?: string
    state: unknown
    minimum: number
    signal?: AbortSignal
  },
): Promise<DecisionOutcome<string | null>> => {
  const questionId = 'pick'
  const packed = packDecisionRequests(decider, input.state, [[questionId, pickQuestion(input)]])
  if (packed.tooLarge.length > 0) return { outcome: 'unavailable', reason: 'too_large' }
  const run = await runDecisionRequests(decider, input.state, packed.requests, { concurrency: 1, signal: input.signal })
  const response = run.responses[0]!
  if (response.outcome === 'unavailable') return response
  return readPick({ answers: response.answers, minimum: input.minimum, questionId })
}

export type CheckItem = { id: string; question: string; yes: string; no: string }
export type CheckSide = 'yes' | 'no'
export type CheckVerdict =
  | { id: string; verdict: CheckSide; probability: number; other: number }
  | { id: string; verdict: 'unsure'; choice: CheckSide; probability: number; other: number }
  | { id: string; verdict: 'unavailable'; reason: DecisionUnavailableReason }

/** The question half of `checkEach`: one two-option question per item, keyed by item id. */
export const checkQuestions = (
  instructions: string,
  items: ReadonlyArray<CheckItem>,
): Record<string, ChoiceQuestion> => {
  const questions: Record<string, ChoiceQuestion> = {}
  for (const item of items) {
    if (Object.hasOwn(questions, item.id)) throw new TypeError(`checkQuestions: duplicate item id ${JSON.stringify(item.id)}`)
    questions[item.id] = {
      instructions: instructions ? `${instructions}\n\n${item.question}` : item.question,
      options: { no: item.no, yes: item.yes },
    }
  }
  return questions
}

const isCheckSide = (value: string): value is CheckSide => value === 'yes' || value === 'no'

/**
 * The answer half of `checkEach`. Both sides' probabilities are returned: the
 * chosen side's, and the other side's from the distribution — `1 − p` when the
 * transport reports only the chosen side, since two options sum to one.
 */
export const readChecks = (input: {
  items: ReadonlyArray<{ id: string }>
  answers: Record<string, ChoiceAnswer>
  minimum: number
}): { items: CheckVerdict[]; choices: DecisionChoice[] } => {
  const items: CheckVerdict[] = []
  const choices: DecisionChoice[] = []
  for (const { id } of input.items) {
    const answer = input.answers[id]
    if (!answer || !isCheckSide(answer.choice)) {
      items.push({ id, reason: 'error', verdict: 'unavailable' })
      continue
    }
    const probability = answer.probabilities[answer.choice] ?? 0
    const other = answer.probabilities[answer.choice === 'yes' ? 'no' : 'yes'] ?? 1 - probability
    const meetsThreshold = probability >= input.minimum
    choices.push({ choice: answer.choice, meetsThreshold, probability, questionId: id })
    items.push(meetsThreshold
      ? { id, other, probability, verdict: answer.choice }
      : { choice: answer.choice, id, other, probability, verdict: 'unsure' })
  }
  return { choices, items }
}

export const DEFAULT_CHECK_CONCURRENCY = 6

/**
 * One two-option question per item over the same state, packed into as few
 * requests as the measured bytes allow. A failed request marks only its items
 * `unavailable`; the other requests' verdicts stand.
 */
export const checkEach = async (
  decider: ChoiceDecider,
  input: {
    instructions: string
    items: ReadonlyArray<CheckItem>
    state: unknown
    minimum: number
    concurrency?: number
    deadlineMs?: number
    signal?: AbortSignal
  },
): Promise<{ items: CheckVerdict[]; choices: DecisionChoice[]; requests: number }> => {
  const questions = checkQuestions(input.instructions, input.items)
  const ordered = input.items.map((item) => [item.id, questions[item.id]!] as const)
  const packed = packDecisionRequests(decider, input.state, ordered)
  const run = await runDecisionRequests(decider, input.state, packed.requests, {
    concurrency: input.concurrency ?? DEFAULT_CHECK_CONCURRENCY,
    deadlineMs: input.deadlineMs,
    signal: input.signal,
  })
  const byId = new Map<string, CheckVerdict>()
  const choices: DecisionChoice[] = []
  for (const id of packed.tooLarge) byId.set(id, { id, reason: 'too_large', verdict: 'unavailable' })
  packed.requests.forEach((request, index) => {
    const response = run.responses[index]!
    if (response.outcome === 'unavailable') {
      for (const id of request.ids) byId.set(id, { id, reason: response.reason, verdict: 'unavailable' })
      return
    }
    const read = readChecks({ answers: response.answers, items: request.ids.map((id) => ({ id })), minimum: input.minimum })
    for (const item of read.items) byId.set(item.id, item)
    choices.push(...read.choices)
  })
  return { choices, items: input.items.map((item) => byId.get(item.id)!), requests: run.requests }
}
