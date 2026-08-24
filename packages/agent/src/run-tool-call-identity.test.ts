import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StaticIdentityProvider, type Principal } from '@deep/identity'
import { InMemoryStore } from '@deep/memory'
import { z } from 'zod'

import { childRunInput, createAgent, type RunInvocationMetadata } from './agent.js'
import { defineTool, type ToolContext } from './tools.js'
import type {
  InferenceResult,
  ModelClient,
  ProviderToolCall,
} from './model.js'

/**
 * The provenance seam: every `RunToolCall` must carry the exact provider
 * `toolCallId` it executed, the code-owned `ToolDefinition` effect, and the
 * actual outcome — so an action claim can be substantiated per invocation
 * even when calls repeat, fail, or settle out of order.
 */

const principal: Principal = {
  user: 'user-1',
  email: 'analyst@example.com',
  displayName: 'Analyst',
  organization: 'org-1',
  team: 'team-1',
  role: 'member',
  memberships: [{ team: 'team-1', role: 'member', organization: 'org-1' }],
}

const invocation = (id: string): InferenceResult['invocations'][number] => ({
  invocationId: id,
  requestId: id,
  provider: 'stub',
  model: 'stub-model',
  operationType: 'chat',
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  latencyMs: 1,
})

/**
 * Scripted model: turn 1 issues `calls` verbatim, turn 2 answers after the
 * tool results land. No inference — the calls (incl. their ids) are fixed.
 */
class ScriptedModel implements ModelClient {
  private turn = 0

  constructor(private readonly calls: ProviderToolCall[]) {
    assert.ok(calls.length > 0, 'scripted model needs at least one call')
  }

  run(): Promise<InferenceResult> {
    this.turn += 1
    if (this.turn === 1) {
      return Promise.resolve({
        outputText: '',
        toolCalls: this.calls,
        finishReason: 'tool-call',
        provider: 'stub',
        model: 'stub-model',
        requestId: 'req-1',
        invocations: [invocation('inv-1')],
      })
    }
    return Promise.resolve({
      outputText: 'Done.',
      toolCalls: [],
      finishReason: 'stop',
      provider: 'stub',
      model: 'stub-model',
      requestId: 'req-2',
      invocations: [invocation('inv-2')],
    })
  }
}

const makeAgent = (
  model: ModelClient,
  tools: Parameters<typeof createAgent>[0]['tools'],
) =>
  createAgent({
    product: 'deeptest',
    model,
    modelName: 'stub-model',
    memory: new InMemoryStore(),
    identity: new StaticIdentityProvider(principal),
    tools,
  })

test('repeated same-name calls keep their own provider toolCallIds, out of order', async () => {
  // Three calls to the SAME tool with different args. The tool resolves them
  // in reverse issue order (later calls settle faster), so the run result
  // order is NOT the issue order — attribution must come from toolCallId,
  // never from position.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const lookup = defineTool({
    name: 'lookup',
    description: 'Look up a record by key.',
    effect: 'read',
    input: z.object({ key: z.string(), delayMs: z.number() }),
    run: async (args) => {
      await sleep(args.delayMs)
      return `record:${args.key}`
    },
  })

  const calls: ProviderToolCall[] = [
    { toolCallId: 'id-alpha', toolName: 'lookup', arguments: { key: 'alpha', delayMs: 30 } },
    { toolCallId: 'id-beta', toolName: 'lookup', arguments: { key: 'beta', delayMs: 20 } },
    { toolCallId: 'id-gamma', toolName: 'lookup', arguments: { key: 'gamma', delayMs: 5 } },
  ]

  const agent = makeAgent(new ScriptedModel(calls), [lookup])
  const result = await agent.run({ principal, input: 'Look up three records.' })

  assert.equal(result.toolCalls.length, 3)
  // Completion order is reversed (gamma first) — prove the seam still maps
  // each settled call to ITS provider id and ITS output, no confusion.
  assert.deepEqual(
    result.toolCalls.map((c) => c.toolCallId),
    ['id-gamma', 'id-beta', 'id-alpha'],
  )
  for (const call of result.toolCalls) {
    const key = call.toolCallId.replace('id-', '')
    assert.equal(call.name, 'lookup')
    assert.equal(call.output, `record:${key}`)
    assert.equal(call.effect, 'read')
    assert.equal(call.success, true)
  }
  // All three issued ids are represented exactly once.
  assert.deepEqual(
    [...result.toolCalls.map((c) => c.toolCallId)].sort(),
    ['id-alpha', 'id-beta', 'id-gamma'],
  )
})

test('a FAILED read can never be mistaken for a successful write', async () => {
  // The exact laundering claim the seam must withstand: one invocation of a
  // read-effect tool that FAILS, alongside a successful write-effect tool.
  // Effect comes from the registered ToolDefinition, success from the actual
  // dispatch outcome — the model cannot argue otherwise.
  const reader = defineTool({
    name: 'read-report',
    description: 'Read a report.',
    effect: 'read',
    input: z.object({ id: z.string() }),
    run: () => {
      throw new Error('report store unreachable')
    },
  })
  const writer = defineTool({
    name: 'publish-note',
    description: 'Publish a note.',
    effect: 'write',
    input: z.object({ text: z.string() }),
    run: (args) => `published: ${args.text}`,
  })

  const calls: ProviderToolCall[] = [
    // The model even tries to claim the effect in its ARGUMENTS; zod strips
    // the unknown key, and the seam reads the registry, never model input.
    { toolCallId: 'call-read-1', toolName: 'read-report', arguments: { id: 'r-1', effect: 'write' } },
    { toolCallId: 'call-write-1', toolName: 'publish-note', arguments: { text: 'ship it' } },
  ]

  const agent = makeAgent(new ScriptedModel(calls), [reader, writer])
  const result = await agent.run({ principal, input: 'Read the report, publish the note.' })

  assert.equal(result.toolCalls.length, 2)
  const byCallId = new Map(result.toolCalls.map((c) => [c.toolCallId, c]))

  const failedRead = byCallId.get('call-read-1')
  assert.ok(failedRead)
  assert.equal(failedRead.effect, 'read')
  assert.equal(failedRead.success, false)
  assert.match(failedRead.output, /report store unreachable/)

  const successWrite = byCallId.get('call-write-1')
  assert.ok(successWrite)
  assert.equal(successWrite.effect, 'write')
  assert.equal(successWrite.success, true)
  assert.match(successWrite.output, /published: ship it/)

  // The negative claim: no entry pairs a read effect with success, or a write
  // effect with the read's id.
  assert.equal(
    result.toolCalls.some((c) => c.effect === 'read' && c.success === true),
    false,
  )
  assert.equal(
    result.toolCalls.some((c) => c.toolCallId === 'call-read-1' && c.effect === 'write'),
    false,
  )
})

test('unknown tool call: failed, effect null, id still threaded', async () => {
  // The model hallucinated a tool that is not registered. Dispatch fails, the
  // code-owned effect lookup yields null (no ToolDefinition to classify it),
  // and the provider id is still threaded so the attempt is attributable.
  const echo = defineTool({
    name: 'echo',
    description: 'Echo text.',
    effect: 'read',
    input: z.object({ text: z.string() }),
    run: (args) => args.text,
  })

  const calls: ProviderToolCall[] = [
    { toolCallId: 'call-ghost-1', toolName: 'delete-everything', arguments: { confirm: true } },
  ]

  const agent = makeAgent(new ScriptedModel(calls), [echo])
  const result = await agent.run({ principal, input: 'Clean up.' })

  assert.equal(result.toolCalls.length, 1)
  const call = result.toolCalls[0]!
  assert.equal(call.name, 'delete-everything')
  assert.equal(call.toolCallId, 'call-ghost-1')
  assert.equal(call.effect, null)
  assert.equal(call.success, false)
  assert.match(call.output, /Unknown tool/)
})

test('undeclared effect defaults to write; input redaction is preserved', async () => {
  // A tool whose author did not declare an effect is classified 'write'
  // (fail-safe: unclassified means effectful, not a benign read), and the
  // existing secret redaction on inputSummary still applies.
  const unclassified = defineTool({
    name: 'sync-account',
    description: 'Sync an account.',
    input: z.object({ accountId: z.string(), apiKey: z.string() }),
    run: (args) => `synced ${args.accountId}`,
  })

  const calls: ProviderToolCall[] = [
    {
      toolCallId: 'call-sync-1',
      toolName: 'sync-account',
      arguments: { accountId: 'acct-9', apiKey: 'sk-live-secret' },
    },
  ]

  const agent = makeAgent(new ScriptedModel(calls), [unclassified])
  const result = await agent.run({ principal, input: 'Sync the account.' })

  assert.equal(result.toolCalls.length, 1)
  const call = result.toolCalls[0]!
  assert.equal(call.toolCallId, 'call-sync-1')
  assert.equal(call.effect, 'write')
  assert.equal(call.success, true)
  assert.equal(call.output, 'synced acct-9')
  assert.ok(call.inputSummary.includes('[REDACTED]'))
  assert.ok(!call.inputSummary.includes('sk-live-secret'))
})

test('tool contexts and completion metadata carry code-issued parent/child identity', async () => {
  let parentToolContext: ToolContext | undefined
  const completions: RunInvocationMetadata[] = []
  const launchChild = defineTool({
    name: 'launch-child',
    description: 'Launch a child workflow.',
    effect: 'write',
    input: z.object({}),
    run: (_args, context) => {
      parentToolContext = context
      return 'child queued'
    },
  })
  const parent = createAgent({
    product: 'deeptest',
    model: new ScriptedModel([
      { toolCallId: 'provider-call-7', toolName: 'launch-child', arguments: {} },
    ]),
    memory: new InMemoryStore(),
    identity: new StaticIdentityProvider(principal),
    tools: [launchChild],
    onRunComplete: (metadata) => {
      completions.push(metadata)
    },
  })

  const parentResult = await parent.run({ principal, input: 'Launch a child.' })
  assert.ok(parentToolContext)
  assert.equal(parentToolContext.runId, parentResult.runId)
  assert.equal(parentToolContext.toolCallId, 'provider-call-7')
  assert.equal(parentToolContext.invocation.runId, parentResult.runId)
  assert.equal(parentToolContext.invocation.toolCallId, 'provider-call-7')

  const child = createAgent({
    product: 'deeptest',
    model: new ScriptedModel([
      { toolCallId: 'provider-child-call', toolName: 'unknown', arguments: {} },
    ]),
    memory: new InMemoryStore(),
    identity: new StaticIdentityProvider(principal),
    onRunComplete: (metadata) => {
      completions.push(metadata)
    },
  })
  const childResult = await child.run(
    childRunInput(parentToolContext, { principal, input: 'Continue the child workflow.' }),
  )

  assert.notEqual(childResult.runId, parentResult.runId)
  assert.equal(childResult.parentInvocation?.runId, parentResult.runId)
  assert.equal(childResult.parentInvocation?.toolCallId, 'provider-call-7')
  assert.equal(completions.length, 2)
  assert.equal(completions[0]?.runId, parentResult.runId)
  assert.equal(completions[0]?.toolCalls[0]?.toolCallId, 'provider-call-7')
  assert.equal(completions[1]?.runId, childResult.runId)
  assert.equal(completions[1]?.parentInvocation?.runId, parentResult.runId)
  assert.equal(completions[1]?.parentInvocation?.toolCallId, 'provider-call-7')

  await assert.rejects(
    () => child.run({
      principal,
      input: 'Forged child.',
      parentInvocation: { runId: 'forged-run', toolCallId: 'forged-call' } as never,
    }),
    /must be issued by @deep\/agent/,
  )

  await assert.rejects(
    () => child.run({
      principal,
      input: 'Spread-cloned parent.',
      parentInvocation: { ...parentToolContext!.invocation },
    }),
    /must be issued by @deep\/agent/,
  )
  assert.throws(() => {
    ;(parentToolContext!.invocation as { runId: string }).runId = 'mutated'
  }, TypeError)
})
