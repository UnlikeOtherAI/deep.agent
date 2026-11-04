import type { IdentityProvider, Principal } from '@deep/identity'
import type {
  Classification,
  MemoryDerivation,
  MemoryRecord,
  MemorySearchHit,
  MemorySource,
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
import {
  gateMemoryProvenance,
  type OverAssertionPolicy,
} from './memory-write-gate.js'
import { assemble } from './prompt-assembly.js'
import { summarizeToolInput, truncateToolResult } from './tool-util.js'
import { ToolRegistry, type ToolContext, type ToolDefinition, type ToolEffect } from './tools.js'
import type { InvocationRecord, ModelClient } from './model.js'
import type { MaterializedSkillInstructions } from './skill-artifact.js'
import {
  createParentRunInvocation,
  createRunIdentity,
  verifyParentRunInvocation,
  type ParentRunInvocation,
  type RunIdentity,
} from './run-identity.js'
import { verifyDelegationAuditEdge } from './delegation-audit.js'
import { createWebGatheringSession, type WebGatheringOptions } from './web-gathering.js'

/** Optional gate hook (docs/tools.md / identity-and-data-separation.md). */
export type GatePolicy = {
  /** Classification applied to memories the agent writes. Default TENANT. */
  defaultClassification?: Classification
  /**
   * How the memory-write provenance gate (U6) handles an over-asserted write —
   * one that claims a verified-observation provenance the run did not earn.
   * `downgrade` (default, fail-safe) clamps it down and records it tainted;
   * `reject` throws so the caller must fix the assertion.
   */
  onOverAssertedProvenance?: OverAssertionPolicy
}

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
  /** Basic public-web reading is enabled by default. Disable structurally with false. */
  web?: false | WebGatheringOptions
  /** Optional gate policy. */
  gate?: GatePolicy
  /** Budget overrides for the run loop. */
  budget?: Partial<BudgetLimits>
  /**
   * Optional system prompt prefix. This remains ordinary product text; URLs are
   * allowed because they are not promoted-skill instruction references.
   */
  systemPrompt?: string
  /**
   * Optional closed promoted-skill instructions. Unlike `systemPrompt`, this
   * accepts only the opaque `materializeSkillArtifact` output and is reverified
   * by prompt assembly before the model sees it.
   */
  skillInstructions?: MaterializedSkillInstructions
  /**
   * Receives code-issued invocation identity after a run completes. Persisting
   * this record lets a product join child runs, provider tool calls and model
   * invocations without accepting caller-authored correlation ids.
   */
  onRunComplete?: (metadata: RunInvocationMetadata) => Promise<void> | void
}

/**
 * A tool call as observed during a run (for the run result + audit) — the
 * provenance seam an action claim is substantiated against.
 */
export type RunToolCall = {
  name: string
  /**
   * The exact provider-issued id of the tool call that was executed, threaded
   * from {@link ProviderToolCall.toolCallId} through the loop — never inferred
   * from ordering — so repeated same-name calls and out-of-order results
   * cannot be confused with each other.
   */
  toolCallId: string
  /**
   * The code-owned effect classification from the registered
   * {@link ToolDefinition} (`'write'` when the tool declares none — an
   * unclassified tool is treated as effectful, fail-safe); `null` when the
   * model called an unregistered tool. Never derived from model input, so a
   * failed read cannot be laundered into a successful write (or vice versa).
   */
  effect: ToolEffect | null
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
  /** The provenance actually persisted — clamped by the U6 gate if over-asserted. */
  provenance: Provenance
  /** The trust label the gate derived for the content. */
  source: MemorySource
  /** True when the content came from untrusted input (recall fence honours this). */
  tainted: boolean
  /** True when the requested provenance was downgraded by the gate. */
  provenanceDowngraded: boolean
}

export type RunInput = {
  /** Either a resolved principal, or an SSO token to resolve. */
  principal?: Principal
  token?: string
  /** What this principal is trying to do. */
  objective?: string
  /** The trigger: a message / signal / task. */
  input: string
  /**
   * Opaque link from the tool invocation that launched this child run. Supply
   * it only through `childRunInput`; forged values are rejected before work.
   */
  parentInvocation?: ParentRunInvocation
  /** Cooperative cancellation for this run; threaded unchanged to every tool. */
  abortSignal?: AbortSignal
  /** Memory to write back at the end of the run (the run's conclusion). */
  remember?: {
    content: string
    classification?: Classification
    /**
     * The provenance the caller asserts. NOT trusted as-is: the U6 write gate
     * clamps it to what the run substantiates (a model-inferred claim from a run
     * that touched tool/report output cannot be stored as a verified observation).
     */
    provenance?: Provenance
    /**
     * Taint trail back to the untrusted inputs this memory was distilled from
     * (run / tool-call / source ids) — persisted so a poisoned memory is
     * traceable and revocable.
     */
    derivedFrom?: MemoryDerivation
    /**
     * Set true ONLY when the user literally confirmed this exact content this
     * turn. Lets a genuine `confirmed-by-user` write through the gate; defaults
     * false (fail-safe) so the model cannot self-authorize a user confirmation.
     */
    userConfirmed?: boolean
    importance?: number
  }
}

export type RunResult = {
  /** Code-generated identifier for this run. */
  runId: string
  /** Opaque code-issued identity for use in sealed child delegation edges. */
  identity: RunIdentity
  /** The parent tool invocation, if this was created from a tool context. */
  parentInvocation: ParentRunInvocation | undefined
  finalText: string
  principal: Principal
  toolCalls: RunToolCall[]
  memoryWrites: RunMemoryWrite[]
  recalled: MemoryRecord[]
  iterations: number
  exhaustedBudget: BudgetExhaustionReason | null
  totalTokensUsed: number
  /**
   * Every inference invocation the loop made, verbatim as the model client
   * reported them (incl. provider `toolCallIds` and trace data a consumer
   * attaches under `metadata`, e.g. a `promptTrace`). Untrusted provider
   * content: pass-through by design, so a consumer that surfaces them must
   * apply its own classification/redaction — the tool-input redaction in
   * `summarizeToolInput` covers `RunToolCall.inputSummary`, not this.
   */
  invocations: InvocationRecord[]
}

/** Durable audit payload emitted after a successful run. */
export type RunInvocationMetadata = {
  runId: string
  parentInvocation: ParentRunInvocation | undefined
  toolCalls: readonly RunToolCall[]
  invocations: readonly InvocationRecord[]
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

/** Memory namespace for a principal: `{product}/{team|user}` (docs/memory.md). */
const namespaceFor = (product: string, principal: Principal): string => {
  const scope = principal.team ?? principal.user
  return `${product}/${scope}`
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

/**
 * Construct a child-run input from a real tool context. The parent link stays
 * opaque and code-issued, so callers never mint their own run/tool ids.
 */
export const childRunInput = (
  context: ToolContext,
  input: Omit<RunInput, 'parentInvocation' | 'abortSignal'>,
): RunInput => ({ ...input, parentInvocation: context.invocation, abortSignal: context.abortSignal })

export const createAgent = (config: CreateAgentConfig): Agent => {
  // Validate explicit tools now; defaults belong to one run, never to restricted registries.
  const supplied = new ToolRegistry(config.tools ?? [])
  if (config.web !== false && supplied.has('web_gather')) {
    throw new Error('Duplicate tool name: web_gather. Set web: false to supply your own implementation.')
  }
  const budget: BudgetLimits = { ...DEFAULT_BUDGET, ...config.budget }
  const defaultClassification: Classification =
    config.gate?.defaultClassification ?? 'TENANT'
  const onOverAssertion: OverAssertionPolicy =
    config.gate?.onOverAssertedProvenance ?? 'downgrade'

  const product = config.product ?? 'deep'

  const run = async (input: RunInput): Promise<RunResult> => {
    const parentInvocation = verifyParentRunInvocation(input.parentInvocation)
    const identity = createRunIdentity()
    const runId = identity.runId
    const principal = await resolvePrincipal(config.identity, input)
    const namespace = namespaceFor(product, principal)
    const web = config.web === false ? undefined : createWebGatheringSession(config.web)
    const registry = new ToolRegistry([...(config.tools ?? []), ...(web ? [web.tool] : [])])
    try {

      // Recall: surface this principal's relevant prior memory before reasoning.
      const recalledHits: MemorySearchHit[] = await config.memory.search({
        namespace,
        principal: memoryPrincipal(principal),
        query: input.objective ? `${input.objective}\n${input.input}` : input.input,
        limit: MAX_RECALL,
      })
      const recalled = recalledHits.map((hit) => hit.record)

      // Assemble the system prompt + recalled memory + user input through the
      // single assembly home (prompt-assembly.ts). Recalled memory is emitted as
      // a lower-authority fenced message, NOT inlined into the system tier.
      const { messages } = assemble({
        systemPrompt: config.systemPrompt,
        objective: input.objective,
        skillInstructions: config.skillInstructions,
        recalled,
        userInput: input.input,
      })

      const toolCalls: RunToolCall[] = []

      const callbacks: LoopCallbacks = {
        onIterationStart: () => Promise.resolve(),
        onToolCallStart: () => Promise.resolve(),
        onToolCallEnd: (toolName, result, durationMs, success, inputSummary, _startedAt, toolCallId) => {
          toolCalls.push({
            name: toolName,
            toolCallId,
            effect: registry.effectFor(toolName),
            output: result,
            durationMs,
            success,
            inputSummary,
          })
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
        executeTool: async (toolName, args, toolCallId, invocation) => {
          const toolContext: ToolContext = {
            principal,
            objective: input.objective,
            runId,
            toolCallId,
            invocation: createParentRunInvocation(runId, toolCallId),
            runIdentity: identity,
            abortSignal: input.abortSignal,
          }
          const outcome = await registry.dispatch(toolName, args, toolContext)
          if (outcome.delegationAudit) {
            if (!invocation) {
              throw new Error('delegation audit requires one exact provider invocation record for its tool call')
            }
            invocation.metadata = {
              ...invocation.metadata,
              delegationAudit: verifyDelegationAuditEdge(
                outcome.delegationAudit,
                toolContext.invocation,
                principal,
              ),
            }
          }
          return {
            output: truncateToolResult(outcome.output),
            success: outcome.success,
            inputSummary: summarizeToolInput(args),
          }
        },
        abortSignal: input.abortSignal,
        checkCancelled: () => Promise.resolve(input.abortSignal?.aborted ?? false),
      })

      // Write-back: persist the run's conclusion as a classified, provenanced
      // memory. The U6 write-provenance gate makes provenance a *derived* property:
      // it clamps a caller-asserted provenance to what the run substantiates and
      // tags the record with a taint marker the recall fence (U1) honours, so a
      // model-inferred claim (incl. one that absorbed an untrusted tool/report body)
      // can never be persisted as a verified `observed-from-source` fact.
      const memoryWrites: RunMemoryWrite[] = []
      if (input.remember) {
        // Taint propagates through recall→write: if this run recalled any tainted
        // (untrusted-derived) memory, a model-authored write that reasoned over it
        // is itself untrusted-derived — it cannot be laundered to first-party.
        const consumedTaintedMemory = recalled.some((record) => record.tainted === true)
        const gated = gateMemoryProvenance(
          {
            provenance: input.remember.provenance,
            derivedFrom: input.remember.derivedFrom,
          },
          {
            // Fail-safe: any tool output in the run taints a model-authored memory.
            consumedToolOutput: toolCalls.length > 0,
            // ...as does any tainted memory recalled into this run.
            consumedTaintedMemory,
            userConfirmedContent: input.remember.userConfirmed,
          },
          { onOverAssertion },
        )
        const record = await config.memory.write({
          namespace,
          principal: memoryPrincipal(principal),
          content: input.remember.content,
          classification: input.remember.classification ?? defaultClassification,
          provenance: gated.provenance,
          source: gated.source,
          derivedFrom: gated.derivedFrom,
          importance: input.remember.importance,
        })
        memoryWrites.push({
          id: record.id,
          content: record.content,
          classification: record.classification,
          provenance: record.provenance,
          source: record.source,
          tainted: record.tainted,
          provenanceDowngraded: gated.downgraded,
        })
      }

      const result: RunResult = {
        runId,
        identity,
        parentInvocation,
        finalText: loopResult.finalText,
        principal,
        toolCalls,
        memoryWrites,
        recalled,
        iterations: loopResult.iterations,
        exhaustedBudget: loopResult.exhaustedBudget,
        totalTokensUsed: loopResult.totalTokensUsed,
        invocations: loopResult.invocations,
      }
      await config.onRunComplete?.({
        runId,
        parentInvocation,
        toolCalls,
        invocations: loopResult.invocations,
      })
      return result
    } finally {
      web?.close()
    }
  }

  return { run }
}
