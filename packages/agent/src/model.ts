/**
 * Provider-neutral model types, ported from Nessie's
 * `packages/runtime/src/inference/types.ts`. The `@nessie/schemas`
 * `AuthorizedActionContext` coupling is dropped; the provider name is a free
 * string because `@deep/agent` ships no connectors — the product supplies a
 * concrete {@link ModelClient}.
 */

export type ToolSchemaDescriptor = {
  toolName: string
  description: string
  inputSchema: Record<string, unknown>
}

export type ProviderToolCall = {
  toolCallId: string
  toolName: string
  arguments: Record<string, unknown>
}

export type ProviderMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ProviderToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string }

export type NormalizedFinishReason =
  | 'stop'
  | 'length'
  | 'tool-call'
  | 'content-filter'
  | 'error'
  | 'other'

export type InvocationUsage = {
  cacheReadTokens?: number
  cacheWriteTokens?: number
  cachedInputTokens?: number
  cachedOutputTokens?: number
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

export type InvocationRecord = {
  invocationId: string
  requestId: string
  correlationId?: string
  provider: string
  model: string
  operationType: 'chat' | 'completion' | 'embedding' | 'other'
  usage: InvocationUsage
  providerReportedCost?: { amount: number; currency: string }
  latencyMs: number
  finishReason?: NormalizedFinishReason
  metadata?: Record<string, unknown>
}

export type InferenceRequest = {
  messages: ProviderMessage[]
  tools?: ToolSchemaDescriptor[]
  model?: string
  temperature?: number
  maxOutputTokens?: number
  toolChoice?: 'auto' | 'none' | 'required'
}

export type InferenceResult = {
  outputText: string
  toolCalls: ProviderToolCall[]
  finishReason?: NormalizedFinishReason
  provider: string
  model: string
  requestId: string
  correlationId?: string
  invocations: InvocationRecord[]
}

/**
 * The single capability the orchestration loop needs from a model: run a chat
 * turn (optionally with tools) and report invocations for budget accounting. A
 * product wires this to its provider (OpenAI, Anthropic, an OpenAI-compatible
 * gateway, a fusion panel, …) or to a stub for tests.
 */
export interface ModelClient {
  run(request: InferenceRequest): Promise<InferenceResult>
}
