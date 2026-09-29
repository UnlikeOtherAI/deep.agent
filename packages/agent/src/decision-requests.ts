// The packer and the runner behind `checkEach`, `pickOne` and `rank`.
//
// The packer is greedy in item order and sizes every candidate request with
// the product's own `measure` — the exact serializer, never an estimate — so a
// transport's byte caps are met by construction. The runner sends the packed
// requests under one concurrency limit and one deadline, through one
// AbortSignal it owns. Neither throws on its own account: a helper-side failure
// (oversize, deadline) is an outcome. A `decide` that throws is the transport's
// deliberate fatal signal (out of credits, say) and propagates after the
// in-flight requests are aborted.

import type { ChoiceDecider, ChoiceQuestion, DecisionResponse } from './decisions.js'

export type DecisionRequest = {
  /** The question ids in this request, in item order. */
  ids: string[]
  questions: Record<string, ChoiceQuestion>
}

export type PackedDecisions = {
  requests: DecisionRequest[]
  /** Question ids that cannot fit a request alone, or hold more options than the limit. */
  tooLarge: string[]
}

const questionBytesOf = (measured: { questionBytes: Record<string, number> }, id: string): number => {
  const bytes = measured.questionBytes[id]
  if (bytes === undefined) {
    throw new TypeError(`ChoiceDecider.measure reported no questionBytes for ${JSON.stringify(id)}`)
  }
  return bytes
}

/**
 * Split ordered questions into requests under the decider's limits. Every
 * request is measured before it is admitted; a question that cannot fit alone
 * is `tooLarge` and the rest of its batch goes out.
 */
export const packDecisionRequests = (
  decider: Pick<ChoiceDecider, 'limits' | 'measure'>,
  state: unknown,
  questions: ReadonlyArray<readonly [id: string, question: ChoiceQuestion]>,
): PackedDecisions => {
  const { maxOptions, maxQuestionBytes, maxRequestBytes } = decider.limits
  const requests: DecisionRequest[] = []
  const tooLarge: string[] = []
  let current: DecisionRequest | null = null

  for (const [id, question] of questions) {
    if (Object.keys(question.options).length > maxOptions) {
      tooLarge.push(id)
      continue
    }
    if (current !== null) {
      const candidate = { ...current.questions, [id]: question }
      const measured = decider.measure(state, candidate)
      if (questionBytesOf(measured, id) > maxQuestionBytes) {
        tooLarge.push(id)
        continue
      }
      if (measured.requestBytes <= maxRequestBytes) {
        current.ids.push(id)
        current.questions = candidate
        continue
      }
      requests.push(current)
    }
    const alone = decider.measure(state, { [id]: question })
    if (alone.requestBytes > maxRequestBytes || questionBytesOf(alone, id) > maxQuestionBytes) {
      current = null
      tooLarge.push(id)
      continue
    }
    current = { ids: [id], questions: { [id]: question } }
  }
  if (current !== null) requests.push(current)
  return { requests, tooLarge }
}

export type DecisionRun = {
  /** One response per request, by request index. */
  responses: DecisionResponse[]
  /** How many requests reached `decide`; the rest were cut by the deadline. */
  requests: number
}

const timedOut: DecisionResponse = { outcome: 'unavailable', reason: 'timeout' }

/**
 * Run packed requests under one concurrency limit and one deadline. Requests
 * still queued at the deadline are `timeout` without a call; in-flight ones
 * see the signal abort. A thrown `decide` aborts the rest and propagates.
 */
export const runDecisionRequests = async (
  decider: Pick<ChoiceDecider, 'decide'>,
  state: unknown,
  requests: readonly DecisionRequest[],
  opts: { concurrency: number; deadlineMs?: number; signal?: AbortSignal },
): Promise<DecisionRun> => {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  if (opts.signal?.aborted) abort()
  opts.signal?.addEventListener('abort', abort, { once: true })
  const timer = opts.deadlineMs === undefined ? undefined : setTimeout(abort, opts.deadlineMs)

  const responses: DecisionResponse[] = []
  const progress = { failures: [] as unknown[], next: 0, sent: 0 }

  const worker = async (): Promise<void> => {
    while (progress.next < requests.length) {
      const index = progress.next
      progress.next += 1
      const request = requests[index]!
      if (progress.failures.length > 0 || controller.signal.aborted) {
        responses[index] = timedOut
        continue
      }
      progress.sent += 1
      try {
        responses[index] = await decider.decide({
          questions: request.questions,
          signal: controller.signal,
          state,
        })
      } catch (error) {
        progress.failures.push(error)
        abort()
        responses[index] = { outcome: 'unavailable', reason: 'error' }
      }
    }
  }

  const width = Math.max(1, Math.min(Math.floor(opts.concurrency), requests.length))
  try {
    await Promise.all(Array.from({ length: width }, () => worker()))
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', abort)
  }
  if (progress.failures.length > 0) throw progress.failures[0]
  return { requests: progress.sent, responses }
}
