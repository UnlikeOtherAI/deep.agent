// The cache-stable prompt layout: segments with a stability class, the cache
// key and the breakpoint positions derived from them, rendered as a marker
// plan per request shape.
//
// A provider's prompt cache is hit only when the request's leading bytes are
// identical to an earlier request's. `assemble` says nothing about which
// parts are stable across runs; this module makes it explicit. The product
// builds the segments from its own blocks — what a block is, and which model
// and route carry it, stay the product's — and reads back where the
// breakpoints belong and what the key is. Neither is computed twice.

import { createHash } from 'node:crypto'

import type { ProviderMessage } from './model.js'
import {
  verifyMaterializedSkillInstructions,
  type MaterializedSkillInstructions,
} from './skill-artifact.js'

/**
 * How long a segment's bytes hold still: across runs (`prefix`), for one run's
 * iterations (`run`), or for one call (`turn`).
 */
export type SegmentStability = 'prefix' | 'run' | 'turn'

export type PromptSegment = { id: string; stability: SegmentStability; messages: ProviderMessage[] }

/** Where a segment landed in the laid-out messages: `[start, end)`. */
export type PlacedSegment = { id: string; stability: SegmentStability; start: number; end: number }

export type PromptLayout = {
  messages: ProviderMessage[]
  /** The segments in order, with their message index ranges. */
  segments: PlacedSegment[]
  /**
   * Message indexes at which a cache breakpoint belongs: the last message of
   * the first `prefix` segment (the anchor), the last message of the last
   * `prefix` segment, and the last message overall, deduplicated and ascending.
   */
  cacheBreakpoints: number[]
  /** sha256 over the model, the sorted tool names and the first prefix message; 40 hex chars. */
  promptCacheKey: (model: string, toolNames: readonly string[]) => string
}

const STABILITY_ORDER: Record<SegmentStability, number> = { prefix: 0, run: 1, turn: 2 }

/**
 * The one cache key a product needs: derived from content, so no agent or
 * run id is threaded in, and identical across runs of the same agent with the
 * same tools and anchor. With no prefix message the anchor is empty; the key
 * then follows the model and the tools alone.
 */
export const promptCacheKey = (
  model: string,
  toolNames: readonly string[],
  anchor: ProviderMessage | undefined,
): string =>
  createHash('sha256')
    .update(`${model}\u0000${[...toolNames].sort().join(',')}\u0000${anchor ? JSON.stringify(anchor) : ''}`)
    .digest('hex')
    .slice(0, 40)

/**
 * Lay segments out in order. Stability never goes back: every `prefix`
 * segment comes before every `run` one, and every `run` before every `turn`,
 * or the layout is refused — a stable segment placed after a moving one can
 * never be cached.
 */
export const layoutPrompt = (segments: readonly PromptSegment[]): PromptLayout => {
  const messages: ProviderMessage[] = []
  const placed: PlacedSegment[] = []
  let previous: PromptSegment | null = null
  for (const segment of segments) {
    if (previous && STABILITY_ORDER[segment.stability] < STABILITY_ORDER[previous.stability]) {
      throw new Error(
        `layoutPrompt: segment ${JSON.stringify(segment.id)} (${segment.stability}) cannot follow `
        + `${JSON.stringify(previous.id)} (${previous.stability})`,
      )
    }
    const start = messages.length
    messages.push(...segment.messages)
    placed.push({ end: messages.length, id: segment.id, stability: segment.stability, start })
    previous = segment
  }

  const prefixes = placed.filter((segment) => segment.stability === 'prefix' && segment.end > segment.start)
  const anchor = prefixes[0]
  const lastPrefix = prefixes.at(-1)
  const breakpoints = new Set<number>()
  if (anchor) breakpoints.add(anchor.end - 1)
  if (lastPrefix) breakpoints.add(lastPrefix.end - 1)
  if (messages.length > 0) breakpoints.add(messages.length - 1)
  const anchorMessage = anchor ? messages[anchor.start] : undefined

  return {
    cacheBreakpoints: [...breakpoints].sort((a, b) => a - b),
    messages,
    promptCacheKey: (model, toolNames) => promptCacheKey(model, toolNames, anchorMessage),
    segments: placed,
  }
}

/** The industry's request shapes, not a product's routes. */
export type RequestShape = 'anthropic-messages' | 'openai-chat' | 'openai-responses' | 'none'

export type CacheMarkerPlan =
  | { shape: 'anthropic-messages'; breakpoints: number[] }
  | { shape: 'openai-chat'; promptCacheKey: string; blockMarkers?: number[] }
  | { shape: 'openai-responses'; promptCacheKey: string }
  | { shape: 'none' }

/**
 * Render the layout's markers for one request shape: block breakpoints for
 * Anthropic-style Messages, a prompt cache key for the OpenAI-style shapes,
 * and block markers on a Chat Completions route only when the product says
 * that route honours them (`blockMarkers`).
 */
export const cacheMarkerPlan = (
  layout: PromptLayout,
  model: string,
  toolNames: readonly string[],
  shape: RequestShape,
  opts?: { blockMarkers?: boolean },
): CacheMarkerPlan => {
  switch (shape) {
    case 'anthropic-messages':
      return { breakpoints: [...layout.cacheBreakpoints], shape }
    case 'openai-chat':
      return {
        promptCacheKey: layout.promptCacheKey(model, toolNames),
        shape,
        ...(opts?.blockMarkers ? { blockMarkers: [...layout.cacheBreakpoints] } : {}),
      }
    case 'openai-responses':
      return { promptCacheKey: layout.promptCacheKey(model, toolNames), shape }
    case 'none':
      return { shape }
  }
}

export const SKILL_INSTRUCTIONS_TAG = 'skill_instructions'

/**
 * The `<skill_instructions>` section exactly as `assemble` renders it, for a
 * product that lays out its own prompt. Accepts only the sealed value the
 * closed-skill seam issues, re-verified here; empty instructions render
 * nothing.
 */
export const skillInstructionsSection = (skill: MaterializedSkillInstructions): string => {
  const text = verifyMaterializedSkillInstructions(skill).text.trim()
  return text ? `<${SKILL_INSTRUCTIONS_TAG}>\n${text}\n</${SKILL_INSTRUCTIONS_TAG}>` : ''
}
