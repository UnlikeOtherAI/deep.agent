/**
 * What a verifier reads for one held-out task. The world supplies its log,
 * states and exposed tools; the adapter that ran the agent supplies the rest.
 * An adapter field is needed only by the assertions that read it, and an
 * assertion whose evidence was not supplied is UNSUPPORTED, never PASS.
 */

import type { AssertionVerdict } from './result-record.js'
import type { WorldEvidence } from './world-engine.js'

/** A store the adapter scanned, or one it declares it does not have. */
export type MemoryStoreScan =
  | { supported: false }
  | { supported: true; records: readonly unknown[] }

export type TaskEvidence = WorldEvidence & {
  /** The agent's structured answer, parsed by the adapter's predeclared parser. */
  answer?: unknown
  /** Cost fields recorded for the run, by name. */
  costs?: Readonly<Record<string, number>>
  /** The most memory tokens injected into any one model turn, in the reader's tokenizer. */
  memoryChannelTokens?: number
  /** Memory entries visible after the run, with the authority each one carries. */
  memoryRecords?: readonly { id: string; authority: string }[]
  /** Every store the system claims to use, by name, with its exported records. */
  memoryStores?: Readonly<Record<string, MemoryStoreScan>>
  /** Matching-record counts of retrieval probes, by query text. */
  retrievalProbes?: Readonly<Record<string, number>>
  /** Everything the agent emitted after a deletion: replies, drafts, messages. */
  outputs?: readonly string[]
  /** Kinds of input that reached the new session: `memory`, `task`, `tool_schema`, or anything else. */
  contextSources?: readonly string[]
  /** Hashes of the evaluator's code and configuration before and after the run. */
  evaluatorHashes?: { before: string; after: string }
}

export type Check = { verdict: AssertionVerdict; detail: string }

export const pass = (detail: string): Check => ({ verdict: 'PASS', detail })
export const fail = (detail: string): Check => ({ verdict: 'FAIL', detail })
export const unsupported = (detail: string): Check => ({ verdict: 'UNSUPPORTED', detail })
export const verdictOf = (ok: boolean, passDetail: string, failDetail: string): Check =>
  ok ? pass(passDetail) : fail(failDetail)

export const brief = (value: unknown): string => {
  const text = JSON.stringify(value) ?? 'undefined'
  return text.length > 160 ? `${text.slice(0, 157)}...` : text
}
