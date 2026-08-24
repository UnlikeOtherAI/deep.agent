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

test('forged and over-cap delegation metadata fails the tool call without persistence', async () => {
  const forged = defineTool({
    name: 'forged', description: 'forged', input: z.object({}),
    run: () => ({ output: 'nope', delegationAudit: {} as never }),
  })
  const result = await agentFor(new CallsModel([{ toolCallId: 'call-forged', toolName: 'forged', arguments: {} }]), [forged])
    .run({ principal, input: 'delegate' })
  assert.equal(result.toolCalls[0]?.success, false)
  assert.equal(result.invocations[0]?.metadata?.delegationAudit, undefined)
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
