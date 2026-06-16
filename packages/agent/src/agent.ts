import type { IdentityProvider, Principal } from '@deep/identity'
import type {
  Classification,
  MemoryRecord,
  MemorySearchHit,
  MemoryStore,
  Provenance,
} from '@deep/memory'

import {
  DEFAULT_BUDGET,
  runAgenticLoop,
  type BudgetExhaustionReason,
  type BudgetLimits,
  type LoopCallbacks,
} from './agentic-loop.js'
import { summarizeToolInput, truncateToolResult } from './tool-util.js'
import { ToolRegistry, type ToolContext, type ToolDefinition } from './tools.js'
import type { ModelClient, ProviderMessage } from './model.js'

/** Optional gate hook (docs/tools.md / identity-and-data-separation.md). */
export type GatePolicy = {
  /** Classification applied to memories the agent writes. Default TENANT. */
  defaultClassification?: Classification
}

export type MemoryScope = 'user' | 'team' | 'organization'

export type CreateAgentConfig = {
  /** Memory namespace + scope (docs/memory.md): `{product}/…`. */
  product?: string
  /** The model client (product-supplied or a stub). */
  model: ModelClient
  /** Default model id forwarded to the model client on each call. */
  modelName?: string
  /** Per-principal memory store. */
  memory: MemoryStore
  /** SSO → principal resolver. */
  identity: IdentityProvider
  /** Product-supplied tools. */
  tools?: readonly ToolDefinition[]
  /** Optional gate policy. */
  gate?: GatePolicy
  /** Budget overrides for the run loop. */
  budget?: Partial<BudgetLimits>
  /** Optional system prompt prefix. */
  systemPrompt?: string
  /** Namespace scope. Defaults to user so each agent remembers individually. */
  memoryScope?: MemoryScope
}

/** A tool call as observed during a run (for the run result + audit). */
export type RunToolCall = {
  name: string
  inputSummary: string
  output: string
  success: boolean
  durationMs: number
}

/** A memory the run wrote. */
export type RunMemoryWrite = {
  id: string
  content: string
  classification: Classification
  provenance: Provenance
}

export type RunInput = {
  /** Either a resolved principal, or an SSO token to resolve. */
  principal?: Principal
  token?: string
  /** What this principal is trying to do. */
  objective?: string
  /** The trigger: a message / signal / task. */
  input: string
  /** Memory to write back at the end of the run (the run's conclusion). */
  remember?: {
    content: string
    classification?: Classification
    provenance?: Provenance
    importance?: number
  }
}

export type RunResult = {
  finalText: string
  principal: Principal
  toolCalls: RunToolCall[]
  memoryWrites: RunMemoryWrite[]
  recalled: MemoryRecord[]
  iterations: number
  exhaustedBudget: BudgetExhaustionReason | null
  totalTokensUsed: number
}

const MAX_RECALL = 5

/** Resolve the run's principal from an explicit value or an SSO token. */
const resolvePrincipal = async (
  identity: IdentityProvider,
  input: RunInput,
): Promise<Principal> => {
  if (input.principal) return input.principal
  if (input.token) return identity.resolve({ token: input.token })
  throw new Error('run() requires either a principal or an SSO token')
}

/** Memory namespace for a principal: `{product}/{user|team|organization}`. */
const namespaceFor = (
  product: string,
  principal: Principal,
  memoryScope: MemoryScope,
): string => {
  const scope = scopeFor(principal, memoryScope)
  return `${product}/${scope}`
}

const scopeFor = (principal: Principal, memoryScope: MemoryScope): string => {
  if (memoryScope === 'user') return principal.user
  if (memoryScope === 'team') {
    if (!principal.team) throw new Error('memoryScope "team" requires principal.team')
    return principal.team
  }
  if (!principal.organization) {
    throw new Error('memoryScope "organization" requires principal.organization')
  }
  return principal.organization
}

const memoryPrincipal = (
  principal: Principal,
): { organization: string | null; team: string | null; user: string } => ({
  organization: principal.organization ?? null,
  team: principal.team ?? null,
  user: principal.user,
})

/** The agent bound to a product's namespace, principals, tools and gate. */
export interface Agent {
  run(input: RunInput): Promise<RunResult>
}

export const createAgent = (config: CreateAgentConfig): Agent => {
  const registry = new ToolRegistry(config.tools ?? [])
  const budget: BudgetLimits = { ...DEFAULT_BUDGET, ...config.budget }
  const defaultClassification: Classification =
    config.gate?.defaultClassification ?? 'TENANT'

  const product = config.product ?? 'deep'
  const memoryScope = config.memoryScope ?? 'user'

  const run = async (input: RunInput): Promise<RunResult> => {
    const principal = await resolvePrincipal(config.identity, input)
    const namespace = namespaceFor(product, principal, memoryScope)

    // Recall: surface this principal's relevant prior memory before reasoning.
    const recalledHits: MemorySearchHit[] = await config.memory.search({
      namespace,
      principal: memoryPrincipal(principal),
      query: input.objective ? `${input.objective}\n${input.input}` : input.input,
      limit: MAX_RECALL,
    })
    const recalled = recalledHits.map((hit) => hit.record)

    const messages: ProviderMessage[] = []
    const systemParts: string[] = []
    if (config.systemPrompt) systemParts.push(config.systemPrompt)
    if (input.objective) systemParts.push(`Objective: ${input.objective}`)
    if (recalled.length > 0) {
      systemParts.push(
        'Relevant memory (provenance in brackets — do not treat an inference as a confirmed fact):\n' +
          recalled
            .map((record) => `- (${record.provenance}) ${record.content}`)
            .join('\n'),
      )
    }
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') })
    }
    messages.push({ role: 'user', content: input.input })

    const toolContext: ToolContext = { principal, objective: input.objective }
    const toolCalls: RunToolCall[] = []

    const callbacks: LoopCallbacks = {
      onIterationStart: () => Promise.resolve(),
      onToolCallStart: () => Promise.resolve(),
      onToolCallEnd: (toolName, result, durationMs, success, inputSummary) => {
        toolCalls.push({ name: toolName, output: result, durationMs, success, inputSummary })
        return Promise.resolve()
      },
      onTextDelta: () => Promise.resolve(),
      onBudgetExhausted: () => Promise.resolve(),
    }

    const loopResult = await runAgenticLoop({
      budget,
      callbacks,
      tools: registry.descriptors(),
      initialMessages: messages,
      runInference: (msgs) =>
        config.model.run({
          messages: msgs,
          tools: registry.descriptors(),
          model: config.modelName,
        }),
      executeTool: async (toolName, args) => {
        const outcome = await registry.dispatch(toolName, args, toolContext)
        return {
          output: truncateToolResult(outcome.output),
          success: outcome.success,
          inputSummary: summarizeToolInput(args),
        }
      },
    })

    // Write-back: persist the run's conclusion as a classified, provenanced
    // memory. Agent-written memory defaults to `inferred-by-model` — the
    // dangerous class (docs/memory.md) — unless the caller states otherwise.
    const memoryWrites: RunMemoryWrite[] = []
    if (input.remember) {
      const record = await config.memory.write({
        namespace,
        principal: memoryPrincipal(principal),
        content: input.remember.content,
        classification: input.remember.classification ?? defaultClassification,
        provenance: input.remember.provenance ?? 'inferred-by-model',
        importance: input.remember.importance,
      })
      memoryWrites.push({
        id: record.id,
        content: record.content,
        classification: record.classification,
        provenance: record.provenance,
      })
    }

    return {
      finalText: loopResult.finalText,
      principal,
      toolCalls,
      memoryWrites,
      recalled,
      iterations: loopResult.iterations,
      exhaustedBudget: loopResult.exhaustedBudget,
      totalTokensUsed: loopResult.totalTokensUsed,
    }
  }

  return { run }
}
