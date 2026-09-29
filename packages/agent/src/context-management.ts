import type { ProviderMessage, ToolSchemaDescriptor } from './model.js'

/**
 * Token estimation + conversation trimming, ported from Nessie
 * `worker-run/context-management.ts`. Keeps the system prompt and the most
 * recent tool-call groups intact while dropping older turns to fit a budget.
 */

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

export const estimateToolSchemaTokens = (tools: ToolSchemaDescriptor[]): number =>
  tools.reduce((sum, tool) => {
    const schemaText = `${tool.toolName}: ${tool.description} ${JSON.stringify(tool.inputSchema)}`
    return sum + estimateTokens(schemaText)
  }, 0)

export const estimateMessageTokens = (msg: ProviderMessage): number => {
  let content = ''
  if (msg.role === 'assistant') {
    content = msg.content ?? ''
    if (msg.toolCalls) {
      content += msg.toolCalls.map((tc) => JSON.stringify(tc)).join('')
    }
  } else {
    content = msg.content
  }
  return estimateTokens(content) + 4
}

export const estimateMessagesTokens = (messages: ProviderMessage[]): number =>
  messages.reduce((sum, msg) => sum + estimateMessageTokens(msg), 0)

export const groupMessages = (messages: ProviderMessage[]): ProviderMessage[][] => {
  const groups: ProviderMessage[][] = []
  let i = 0

  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const group: ProviderMessage[] = [msg]
      const toolCallIds = new Set(msg.toolCalls.map((tc) => tc.toolCallId))
      let j = i + 1
      while (j < messages.length && messages[j]!.role === 'tool') {
        const toolMsg = messages[j] as { role: 'tool'; content: string; toolCallId: string }
        if (toolCallIds.has(toolMsg.toolCallId)) {
          group.push(messages[j]!)
          j++
        } else {
          break
        }
      }
      groups.push(group)
      i = j
    } else {
      groups.push([msg])
      i++
    }
  }

  return groups
}

export type TrimOptions = {
  toolSchemaTokens?: number
  /** Messages kept whatever the budget (the newest person turn, say); their group is kept whole. */
  pin?: (message: ProviderMessage) => boolean
}

/**
 * Emergency trim: keep every system message and every pinned group in place,
 * then the newest groups that still fit, oldest dropped first. The result is
 * always a fresh array. With a `pin`, the trim returns `null` when the pinned
 * groups and the system messages alone exceed the budget, so the caller can
 * stop safely rather than drop the request.
 */
export function trimConversationToFit(
  messages: ProviderMessage[],
  maxTokens: number,
  toolSchemaTokens?: number,
): ProviderMessage[]
export function trimConversationToFit(
  messages: ProviderMessage[],
  maxTokens: number,
  opts: TrimOptions & { pin: (message: ProviderMessage) => boolean },
): ProviderMessage[] | null
export function trimConversationToFit(
  messages: ProviderMessage[],
  maxTokens: number,
  opts?: number | TrimOptions,
): ProviderMessage[] | null {
  const options: TrimOptions = typeof opts === 'number' ? { toolSchemaTokens: opts } : (opts ?? {})
  const effectiveBudget = maxTokens - (options.toolSchemaTokens ?? 0)
  if (estimateMessagesTokens(messages) <= effectiveBudget) {
    return [...messages]
  }

  const groups = groupMessages(messages)
  const pin = options.pin
  const mandatory = groups.map((group) => group[0]!.role === 'system' || (pin !== undefined && group.some(pin)))
  const mandatoryTokens = groups.reduce(
    (sum, group, index) => (mandatory[index] ? sum + estimateMessagesTokens(group) : sum),
    0,
  )
  const budget = effectiveBudget - mandatoryTokens
  if (pin !== undefined && budget < 0) return null

  const kept = [...mandatory]
  let usedTokens = 0
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    if (mandatory[index]) continue
    const groupTokens = estimateMessagesTokens(groups[index]!)
    if (usedTokens + groupTokens > budget) break
    kept[index] = true
    usedTokens += groupTokens
  }

  return groups.filter((_, index) => kept[index]).flat()
}
