// `rank`: order candidates by one choice question per batch, read as a
// distribution. Batches above one go through a final round of each batch's
// survivors. The scores are an order within the returned list, never a
// calibrated confidence; a ranking over a subset is not the ranking asked for,
// so any request that fails makes the whole result `unavailable`.

import { packDecisionRequests, runDecisionRequests } from './decision-requests.js'
import {
  DEFAULT_CHECK_CONCURRENCY,
  PICK_NONE,
  pickQuestion,
  type ChoiceAnswer,
  type ChoiceDecider,
  type ChoiceQuestion,
  type DecisionChoice,
  type DecisionUnavailableReason,
} from './decisions.js'

export const DEFAULT_RANK_BATCH_SIZE = 20

export type RankCandidate = { id: string; text: string }

export type RankResult = {
  /** Best first; empty when nothing beat `none`. */
  ranked: Array<{ id: string; score: number }>
  choices: DecisionChoice[]
  requests: number
  outcome: 'ranked' | 'unavailable'
  reason?: DecisionUnavailableReason
}

type Scored = { id: string; score: number }

type Round =
  | { outcome: 'answered'; survivors: Scored[]; choices: DecisionChoice[]; requests: number }
  | { outcome: 'unavailable'; reason: DecisionUnavailableReason; choices: DecisionChoice[]; requests: number }

const byScore = (candidates: readonly Scored[]): Scored[] => [...candidates].sort((a, b) => b.score - a.score)

const chunk = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size))
  return chunks
}

const readBatch = (
  questionId: string,
  batch: readonly RankCandidate[],
  answer: ChoiceAnswer,
): { survivors: Scored[]; choice: DecisionChoice } => {
  const none = answer.probabilities[PICK_NONE] ?? 0
  const survivors: Scored[] = []
  for (const candidate of batch) {
    const score = answer.probabilities[candidate.id] ?? 0
    if (score > none) survivors.push({ id: candidate.id, score })
  }
  return {
    choice: {
      choice: answer.choice,
      meetsThreshold: answer.choice !== PICK_NONE,
      probability: answer.probabilities[answer.choice] ?? 0,
      questionId,
    },
    survivors,
  }
}

const runRound = async (
  decider: ChoiceDecider,
  input: {
    query: string
    none: string
    candidates: readonly RankCandidate[]
    batchSize: number
    state: unknown
    prefix: string
    concurrency: number
    deadlineMs?: number
    signal?: AbortSignal
  },
): Promise<Round> => {
  const batches = chunk(input.candidates, input.batchSize)
  const questions = batches.map((batch, index): readonly [string, ChoiceQuestion] => [
    `${input.prefix}${index}`,
    pickQuestion({ instructions: input.query, none: input.none, options: batch }),
  ])
  const packed = packDecisionRequests(decider, input.state, questions)
  if (packed.tooLarge.length > 0) return { choices: [], outcome: 'unavailable', reason: 'too_large', requests: 0 }
  const run = await runDecisionRequests(decider, input.state, packed.requests, {
    concurrency: input.concurrency,
    deadlineMs: input.deadlineMs,
    signal: input.signal,
  })
  const answers: Record<string, ChoiceAnswer> = {}
  for (const [index, response] of run.responses.entries()) {
    if (response.outcome === 'unavailable') {
      return { choices: [], outcome: 'unavailable', reason: response.reason, requests: run.requests }
    }
    for (const id of packed.requests[index]!.ids) {
      const answer = response.answers[id]
      if (!answer) return { choices: [], outcome: 'unavailable', reason: 'error', requests: run.requests }
      answers[id] = answer
    }
  }
  const survivors: Scored[] = []
  const choices: DecisionChoice[] = []
  batches.forEach((batch, index) => {
    const questionId = questions[index]![0]
    const read = readBatch(questionId, batch, answers[questionId]!)
    survivors.push(...read.survivors)
    choices.push(read.choice)
  })
  return { choices, outcome: 'answered', requests: run.requests, survivors }
}

export const rank = async (
  decider: ChoiceDecider,
  input: {
    query: string
    candidates: ReadonlyArray<RankCandidate>
    none: string
    batchSize?: number
    state?: unknown
    concurrency?: number
    deadlineMs?: number
    signal?: AbortSignal
  },
): Promise<RankResult> => {
  if (input.candidates.length === 0) return { choices: [], outcome: 'ranked', ranked: [], requests: 0 }
  // One option is `none`, so a batch holds at most `maxOptions − 1` candidates.
  const batchSize = Math.min(input.batchSize ?? DEFAULT_RANK_BATCH_SIZE, decider.limits.maxOptions - 1)
  if (batchSize < 1) return { choices: [], outcome: 'unavailable', ranked: [], reason: 'too_large', requests: 0 }
  const shared = {
    batchSize,
    concurrency: input.concurrency ?? DEFAULT_CHECK_CONCURRENCY,
    deadlineMs: input.deadlineMs,
    none: input.none,
    query: input.query,
    signal: input.signal,
    state: input.state,
  }
  const first = await runRound(decider, { ...shared, candidates: input.candidates, prefix: 'batch-' })
  if (first.outcome === 'unavailable') {
    return { choices: first.choices, outcome: 'unavailable', ranked: [], reason: first.reason, requests: first.requests }
  }
  const survivors = byScore(first.survivors)
  if (input.candidates.length <= batchSize || survivors.length === 0) {
    return { choices: first.choices, outcome: 'ranked', ranked: survivors, requests: first.requests }
  }
  const finalists = survivors.slice(0, batchSize)
  const text = new Map(input.candidates.map((candidate) => [candidate.id, candidate.text]))
  const final = await runRound(decider, {
    ...shared,
    candidates: finalists.map(({ id }) => ({ id, text: text.get(id)! })),
    prefix: 'final-',
  })
  const choices = [...first.choices, ...final.choices]
  const requests = first.requests + final.requests
  if (final.outcome === 'unavailable') return { choices, outcome: 'unavailable', ranked: [], reason: final.reason, requests }
  return { choices, outcome: 'ranked', ranked: byScore(final.survivors), requests }
}
