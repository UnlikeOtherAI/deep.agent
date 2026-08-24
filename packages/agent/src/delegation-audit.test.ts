import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StaticIdentityProvider, type Principal } from '@deep/identity'
import { InMemoryStore } from '@deep/memory'
import { z } from 'zod'

import { childRunInput, createAgent } from './agent.js'
import {
  createDelegationAuditEdge,
  redactDelegationAuditValue,
} from './delegation-audit.js'
import type { InferenceResult, ModelClient, ProviderToolCall } from './model.js'
import { defineTool } from './tools.js'

const principal: Principal = {
  user: 'user-1', email: 'user@example.test', displayName: 'User',
  organization: 'org-1', team: 'team-1', role: 'member',
  memberships: [{ organization: 'org-1', team: 'team-1', role: 'member' }],
}

const record = (toolCallId: string): InferenceResult['invocations'][number] => ({
  invocationId: `inv-${toolCallId}`, requestId: `req-${toolCallId}`,
  provider: 'test', model: 'test', operationType: 'chat', usage: {}, latencyMs: 1,
  metadata: { promptTrace: { toolCallIds: [toolCallId] } },
})

class CallsModel implements ModelClient {
  private turn = 0
  constructor(private readonly calls: ProviderToolCall[]) {}
  run(): Promise<InferenceResult> {
    this.turn += 1
    if (this.turn === 1) return Promise.resolve({
      outputText: '', toolCalls: this.calls, finishReason: 'tool-call', provider: 'test',
      model: 'test', requestId: 'req-1', invocations: this.calls.map((call) => record(call.toolCallId)),
    })
    return Promise.resolve({ outputText: 'done', toolCalls: [], finishReason: 'stop', provider: 'test', model: 'test', requestId: 'req-2', invocations: [] })
  }
}

const agentFor = (model: ModelClient, tools: Parameters<typeof createAgent>[0]['tools']) =>
  createAgent({ model, memory: new InMemoryStore(), identity: new StaticIdentityProvider(principal), tools })

test('a sealed delegation edge is written to its exact provider invocation metadata', async () => {
  const child = agentFor(new CallsModel([]), [])
  const delegate = defineTool({
    name: 'delegate', description: 'delegate', input: z.object({}),
    run: async (_args, context) => {
      const result = await child.run(childRunInput(context, { principal, input: 'child' }))
      return {
        output: 'delegated',
        delegationAudit: createDelegationAuditEdge(context.invocation, result.identity, context.principal, {
          skill: 'research', task: redactDelegationAuditValue('research market'),
          args: redactDelegationAuditValue({ region: 'EU' }), grantedTools: ['search'], ceiling: 1,
          result: redactDelegationAuditValue(result.finalText), classification: 'TENANT',
          status: 'succeeded', paidReferences: ['paid-1'],
        }),
      }
    },
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-1', toolName: 'delegate', arguments: {} }]), [delegate])
    .run({ principal, input: 'delegate' })
  const audit = result.invocations[0]?.metadata?.delegationAudit as Record<string, unknown>
  assert.equal(audit.parentToolCallId, 'call-1')
  assert.equal(audit.childRunId === result.runId, false)
  assert.deepEqual(audit.principal, { user: 'user-1', organization: 'org-1', team: 'team-1' })
  assert.equal((audit.task as { preview: string }).preview, 'research market')
})

test('forged delegation metadata fails the tool call without persistence', async () => {
  const forged = defineTool({
    name: 'forged', description: 'forged', input: z.object({}),
    run: () => ({ output: 'nope', delegationAudit: {} as never }),
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-forged', toolName: 'forged', arguments: {} }]), [forged])
    .run({ principal, input: 'delegate' })
  assert.equal(result.toolCalls[0]?.success, false)
  assert.equal(result.invocations[0]?.metadata?.delegationAudit, undefined)
})

test('spread-cloned or mutated sealed audit edges cannot retain issuance authority', async () => {
  const child = agentFor(new CallsModel([]), [])
  const clone = defineTool({
    name: 'clone', description: 'clone', input: z.object({}),
    run: async (_args, context) => {
      const result = await child.run(childRunInput(context, { principal, input: 'child' }))
      const edge = createDelegationAuditEdge(context.invocation, result.identity, context.principal, {
        skill: 'research', task: redactDelegationAuditValue('task'), args: redactDelegationAuditValue({}),
        grantedTools: [], ceiling: 0, result: redactDelegationAuditValue('done'),
        classification: 'TENANT', status: 'succeeded',
      })
      assert.throws(() => {
        ;(edge.details.grantedTools as string[]).push('forged')
      }, TypeError)
      return { output: 'nope', delegationAudit: { ...edge } }
    },
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-clone', toolName: 'clone', arguments: {} }]), [clone])
    .run({ principal, input: 'delegate' })
  assert.equal(result.toolCalls[0]?.success, false)
  assert.equal(result.invocations[0]?.metadata?.delegationAudit, undefined)
})

test('an audit edge whose grants exceed its ceiling fails the tool call', async () => {
  const child = agentFor(new CallsModel([]), [])
  const overCap = defineTool({
    name: 'over-cap', description: 'over-cap', input: z.object({}),
    run: async (_args, context) => {
      const result = await child.run(childRunInput(context, { principal, input: 'child' }))
      return {
        output: 'nope',
        delegationAudit: createDelegationAuditEdge(context.invocation, result.identity, context.principal, {
          skill: 'research', task: redactDelegationAuditValue('task'), args: redactDelegationAuditValue({}),
          grantedTools: ['search', 'read'], ceiling: 1, result: redactDelegationAuditValue('done'),
          classification: 'TENANT', status: 'succeeded',
        }),
      }
    },
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-cap', toolName: 'over-cap', arguments: {} }]), [overCap])
    .run({ principal, input: 'delegate' })
  assert.equal(result.toolCalls[0]?.success, false)
  assert.equal(result.invocations[0]?.metadata?.delegationAudit, undefined)
})

test('a delegate failure is retained as a failed, classified invocation edge', async () => {
  const child = agentFor(new CallsModel([]), [])
  const failure = defineTool({
    name: 'failure', description: 'failure', input: z.object({}),
    run: async (_args, context) => {
      const result = await child.run(childRunInput(context, { principal, input: 'child' }))
      return {
        output: 'child failed',
        delegationAudit: createDelegationAuditEdge(context.invocation, result.identity, context.principal, {
          skill: 'research', task: redactDelegationAuditValue('task'), args: redactDelegationAuditValue({}),
          grantedTools: [], ceiling: 0, result: redactDelegationAuditValue('child failed'),
          classification: 'RESTRICTED', status: 'failed',
        }),
      }
    },
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-fail', toolName: 'failure', arguments: {} }]), [failure])
    .run({ principal, input: 'delegate' })
  const audit = result.invocations[0]?.metadata?.delegationAudit as Record<string, unknown>
  assert.equal(result.toolCalls[0]?.success, true)
  assert.equal(audit.status, 'failed')
  assert.equal(audit.classification, 'RESTRICTED')
})

test('an abort signal reaches the active tool and prevents the next launch', async () => {
  const controller = new AbortController()
  const started: string[] = []
  const tool = defineTool({
    name: 'work', description: 'work', input: z.object({ id: z.string() }),
    run: (args, context) => {
      started.push(args.id)
      assert.equal(context.abortSignal, controller.signal)
      controller.abort()
      return 'paid work was dispatched'
    },
  })
  const result = await agentFor(new CallsModel([
    { toolCallId: 'call-a', toolName: 'work', arguments: { id: 'a' } },
    { toolCallId: 'call-b', toolName: 'work', arguments: { id: 'b' } },
  ]), [tool]).run({ principal, input: 'work', abortSignal: controller.signal })
  assert.deepEqual(started, ['a'])
  assert.equal(result.toolCalls.length, 1)
})

test('childRunInput retains the exact context signal and rejects a substituted signal', async () => {
  const parentSignal = new AbortController().signal
  const substitute = new AbortController().signal
  let inherited: AbortSignal | undefined
  const tool = defineTool({
    name: 'child-input', description: 'child-input', input: z.object({}),
    run: (_args, context) => {
      inherited = childRunInput(context, { principal, input: 'child', abortSignal: substitute } as never).abortSignal
      return 'ok'
    },
  })
  await agentFor(new CallsModel([{ toolCallId: 'call-signal', toolName: 'child-input', arguments: {} }]), [tool])
    .run({ principal, input: 'parent', abortSignal: parentSignal })
  assert.equal(inherited, parentSignal)
  assert.notEqual(inherited, substitute)
})
