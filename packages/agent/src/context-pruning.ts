// The pruning stage in front of the note: a decision model judges what stays,
// the note folds what is left, and the caller's pinned turn survives every
// path.
//
// The engine is transcript-to-transcript. The product supplies the decider
// (its classifier over `PruneItem`s), the pin (the newest person turn), what
// a person's message is, and the note writer; it owns nothing here. Two rules
// are structural rather than tunable: a person's turn is never dropped,
// whatever the verdict, and an item the judge did not see whole is excerpted
// at most — a confident "no" about a head can never lose text the judge did
// not read.

import {
  buildCompactionPrompt,
  COMPACTION_EXCERPT_CHARS,
  collectSourceUrls,
  finishCompaction,
  isCompactionNote,
  selectCompactionSlice,
} from './context-compaction.js'
import { estimateMessagesTokens, groupMessages } from './context-management.js'
import { excerpt, EXCERPT_MARKER } from './decisions.js'
import type { ProviderMessage } from './model.js'
import { fenceUntrusted } from './prompt-assembly.js'

/** An item at or under this many bytes is sent whole; a longer one as its head, and can only be excerpted. */
export const PRUNE_WHOLE_ITEM_BYTES = 1_500
export const PRUNE_EXCERPT_CHARS = COMPACTION_EXCERPT_CHARS
export const PRUNE_TRUNCATE_HEAD_CHARS = 300
/** The newest groups never judged, by default: the current iteration and the two before it. */
export const PRUNE_PROTECT_NEWEST = 3
export const MAX_PRUNED_SOURCE_URLS = 40
export const PRUNED_SOURCES_FENCE_TAG = 'pruned_sources'

export type PruneKind = 'person' | 'agent' | 'tool_work'

export type PruneItem = {
  /** The index of the item's first message in the list it was selected from. */
  id: string
  kind: PruneKind
  tokens: number
  /** The decider sees the entire item. */
  whole: boolean
  text: string
  /** A tool group's call and arguments: what fetches the result again. */
  reference?: string
  messages: ProviderMessage[]
}

export type PruneState = Record<string, unknown>

/** Each probability is P(no): null when that question went unanswered. */
export type PruneVerdict = { id: string; needed: number | null; verbatim: number | null }
export type PruneDecider = (items: readonly PruneItem[], state: PruneState) => Promise<PruneVerdict[]>

export type PruneThresholds = { drop: number; excerpt: number }
export const DEFAULT_PRUNE_THRESHOLDS: PruneThresholds = { drop: 0.9, excerpt: 0.9 }

export type PruneKeep = 'verbatim' | 'excerpt' | 'truncated' | 'drop'
export type PruneDecision = { id: string; keep: PruneKeep }

const itemId = (firstMessageIndex: number): string => String(firstMessageIndex)

const renderCall = (message: Extract<ProviderMessage, { role: 'assistant' }>): string =>
  (message.toolCalls ?? []).map((call) => `${call.toolName}(${JSON.stringify(call.arguments)})`).join('; ')

const renderItem = (group: readonly ProviderMessage[]): string =>
  group.map((message) => {
    if (message.role === 'tool') return `[tool result ${message.toolCallId}]\n${message.content}`
    if (message.role === 'assistant') {
      const called = message.toolCalls?.length ? `\n[called: ${renderCall(message)}]` : ''
      return `[assistant]\n${message.content ?? ''}${called}`
    }
    return `[${message.role}]\n${message.content}`
  }).join('\n\n')

/** The head of `text` that fits `bytes`, cut on a code point, with the marker. */
const headByBytes = (text: string, bytes: number): string => {
  let used = 0
  let head = ''
  for (const point of text) {
    const size = Buffer.byteLength(point)
    if (used + size > bytes) break
    used += size
    head += point
  }
  return `${head.trimEnd()} ${EXCERPT_MARKER}`
}

const kindOf = (head: ProviderMessage, isPerson: (message: ProviderMessage) => boolean): PruneKind => {
  if (head.role === 'assistant') return head.toolCalls?.length ? 'tool_work' : 'agent'
  if (head.role === 'tool') return 'tool_work'
  return isPerson(head) ? 'person' : 'agent'
}

/**
 * The candidates a decider may judge: every group except system messages, a
 * previous note, a pinned group and the newest `protectNewest` groups. An
 * item over `wholeItemBytes` is sent as its head and marked not `whole`.
 */
export const selectPrunableItems = (
  messages: readonly ProviderMessage[],
  opts: {
    protectNewest: number
    pin: (message: ProviderMessage) => boolean
    isPerson: (message: ProviderMessage) => boolean
    wholeItemBytes?: number
  },
): PruneItem[] => {
  const wholeItemBytes = opts.wholeItemBytes ?? PRUNE_WHOLE_ITEM_BYTES
  const groups = groupMessages([...messages])
  const protectedFrom = Math.max(0, groups.length - opts.protectNewest)
  const items: PruneItem[] = []
  let index = 0
  groups.forEach((group, position) => {
    const start = index
    index += group.length
    const head = group[0]!
    if (head.role === 'system' || isCompactionNote(head) || group.some(opts.pin) || position >= protectedFrom) return
    const full = renderItem(group)
    const whole = Buffer.byteLength(full) <= wholeItemBytes
    const kind = kindOf(head, opts.isPerson)
    items.push({
      id: itemId(start),
      kind,
      messages: group,
      ...(kind === 'tool_work' && head.role === 'assistant' ? { reference: renderCall(head) } : {}),
      text: whole ? full : headByBytes(full, wholeItemBytes),
      tokens: estimateMessagesTokens(group),
      whole,
    })
  })
  return items
}

/**
 * Turn verdicts into decisions. A person item is never `drop`; an item not
 * seen whole is never `drop`; a tool item is `truncated` where a turn would be
 * `excerpt`. Anything unsure or unavailable is kept verbatim.
 */
export const applyPruneVerdicts = (
  items: readonly PruneItem[],
  verdicts: readonly PruneVerdict[],
  thresholds: PruneThresholds = DEFAULT_PRUNE_THRESHOLDS,
): PruneDecision[] => {
  const byId = new Map(verdicts.map((verdict) => [verdict.id, verdict]))
  return items.map((item) => {
    const verdict = byId.get(item.id)
    const needed = verdict?.needed ?? null
    const verbatim = verdict?.verbatim ?? null
    if (needed !== null && needed >= thresholds.drop && item.kind !== 'person' && item.whole) {
      return { id: item.id, keep: 'drop' }
    }
    if (verbatim !== null && verbatim >= thresholds.excerpt) {
      return { id: item.id, keep: item.kind === 'tool_work' ? 'truncated' : 'excerpt' }
    }
    return { id: item.id, keep: 'verbatim' }
  })
}

const truncateResult = (content: string, headChars: number): string => {
  const points = Array.from(content)
  if (points.length <= headChars) return content
  return `${points.slice(0, headChars).join('').trimEnd()}\n[truncated: ${points.length - headChars} characters omitted]`
}

export const PRUNE_MARKER_PREFIX = '[Pruned earlier items:'

/** True for the omission marker a prune left; a product's `isPerson` excludes it. */
export const isPruneMarker = (message: ProviderMessage): boolean =>
  message.role === 'user' && message.content.startsWith(PRUNE_MARKER_PREFIX)

const omissionMarker = (dropped: number, truncated: number, urls: readonly string[]): ProviderMessage => {
  const summary = `${PRUNE_MARKER_PREFIX} ${dropped} dropped, ${truncated} truncated — finished business, judged no longer needed]`
  const sources = urls.length > 0
    ? `\n${fenceUntrusted(PRUNED_SOURCES_FENCE_TAG, ['[source URLs seen in the pruned results, verbatim]', ...urls].join('\n'))}`
    : ''
  return { content: `${summary}${sources}`, role: 'user' }
}

/**
 * Apply decisions to the messages the items were selected from. A dropped
 * tool group keeps its turn's text as a plain assistant turn; a truncated one
 * keeps the call whole and the result's head; an excerpted turn keeps its
 * head with the marker. One user-tier omission marker with the pruned
 * results' source URLs (at most 40, verbatim) stands where the first drop or
 * truncation was. A group headed by a user message is never dropped.
 */
export const applyPruneDecisions = (
  messages: readonly ProviderMessage[],
  decisions: readonly PruneDecision[],
  opts: { excerptChars?: number; truncateHeadChars?: number } = {},
): ProviderMessage[] => {
  const excerptChars = opts.excerptChars ?? PRUNE_EXCERPT_CHARS
  const headChars = opts.truncateHeadChars ?? PRUNE_TRUNCATE_HEAD_CHARS
  const byId = new Map(decisions.map((decision) => [decision.id, decision.keep]))
  const out: ProviderMessage[] = []
  const pruned: ProviderMessage[] = []
  let markerAt = -1
  let dropped = 0
  let truncated = 0
  let index = 0
  for (const group of groupMessages([...messages])) {
    const start = index
    index += group.length
    const head = group[0]!
    const keep = byId.get(itemId(start)) ?? 'verbatim'
    if (keep === 'verbatim' || (keep === 'drop' && head.role === 'user')) {
      out.push(...group)
      continue
    }
    if (keep === 'excerpt') {
      out.push(...group.map((m) => (m.content === null ? m : { ...m, content: excerpt(m.content, excerptChars) })))
      continue
    }
    if (markerAt === -1) markerAt = out.length
    if (keep === 'truncated') {
      truncated += 1
      for (const message of group) {
        if (message.role !== 'tool') {
          out.push(message)
          continue
        }
        pruned.push(message)
        out.push({ ...message, content: truncateResult(message.content, headChars) })
      }
      continue
    }
    dropped += 1
    pruned.push(...group)
    // A dropped tool group loses its call and results; the turn's own text
    // stays as a plain assistant turn. A dropped text turn goes whole.
    if (head.role === 'assistant' && head.toolCalls?.length && head.content?.trim()) {
      out.push({ content: head.content, role: 'assistant' })
    }
  }
  if (markerAt !== -1) {
    out.splice(markerAt, 0, omissionMarker(dropped, truncated, collectSourceUrls(pruned).slice(0, MAX_PRUNED_SOURCE_URLS)))
  }
  return out
}

export type PruneMethod = 'pruned' | 'pruned+note' | 'note' | 'failed'

export type PruneThenNoteResult = {
  method: PruneMethod
  messages: ProviderMessage[]
  verdicts: PruneVerdict[]
  decisions: PruneDecision[]
  beforeTokens: number
  afterTokens: number
}

/**
 * The ladder. 1: apply the verdicts; at or under target → `pruned`. 2: the note
 * over the pruned elder, a person's items kept as excerpts beside it, the
 * pinned turn kept whatever the budget → `pruned+note` (`note` with no decider).
 * 3: a note that fails or comes back empty → `failed`, with the best list so
 * far, and the caller decides: a run trims, a background job writes nothing.
 * A decider that throws counts as no verdicts, so the ladder starts at the
 * note over the unpruned list.
 */
export const pruneThenNote = async (input: {
  messages: ProviderMessage[]
  targetTokens: number
  /** null: start at the note. */
  decide: PruneDecider | null
  state: PruneState
  pin: (message: ProviderMessage) => boolean
  isPerson: (message: ProviderMessage) => boolean
  generateNote: (prompt: string) => Promise<string | null>
  thresholds?: PruneThresholds
  protectNewest?: number
  wholeItemBytes?: number
}): Promise<PruneThenNoteResult> => {
  const beforeTokens = estimateMessagesTokens(input.messages)
  let verdicts: PruneVerdict[] = []
  let decisions: PruneDecision[] = []
  // Always a fresh array: the result is the caller's to mutate.
  let working: ProviderMessage[] = [...input.messages]
  let pruned = false
  if (input.decide) {
    const items = selectPrunableItems(input.messages, {
      isPerson: input.isPerson,
      pin: input.pin,
      protectNewest: input.protectNewest ?? PRUNE_PROTECT_NEWEST,
      wholeItemBytes: input.wholeItemBytes,
    })
    if (items.length > 0) {
      try {
        verdicts = await input.decide(items, input.state)
      } catch {
        verdicts = []
      }
      decisions = applyPruneVerdicts(items, verdicts, input.thresholds)
      if (decisions.some((decision) => decision.keep !== 'verbatim')) {
        working = applyPruneDecisions(input.messages, decisions)
        pruned = true
      }
    }
    const afterTokens = estimateMessagesTokens(working)
    if (afterTokens <= input.targetTokens) {
      return { afterTokens, beforeTokens, decisions, messages: working, method: 'pruned', verdicts }
    }
  }

  const result = (method: PruneMethod, messages: ProviderMessage[]): PruneThenNoteResult =>
    ({ afterTokens: estimateMessagesTokens(messages), beforeTokens, decisions, messages, method, verdicts })

  const slice = selectCompactionSlice(working, input.targetTokens, { isPerson: input.isPerson, pin: input.pin })
  if (!slice) return result('failed', working)
  let note: string | null
  try {
    note = await input.generateNote(buildCompactionPrompt({ elder: slice.elder, previousNote: slice.previousNote }))
  } catch {
    note = null
  }
  const trimmed = note?.trim()
  if (!trimmed) return result('failed', working)
  return result(pruned ? 'pruned+note' : 'note', finishCompaction(slice, trimmed))
}
