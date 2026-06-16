import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StaticIdentityProvider, type Principal } from '@deep/identity'
import { InMemoryStore } from '@deep/memory'
import { z } from 'zod'

import { createAgent } from './agent.js'
import { defineTool } from './tools.js'
import { createUserAgent } from './user-agent.js'
import type { InferenceRequest, InferenceResult, ModelClient } from './model.js'

/** A static principal (no SSO round-trip in the test). */
const principal: Principal = {
  user: 'user-1',
  email: 'analyst@example.com',
  displayName: 'Analyst',
  organization: 'org-1',
  team: 'team-1',
  role: 'member',
  memberships: [{ team: 'team-1', role: 'member', organization: 'org-1' }],
}

/** An echo tool the model is steered to call. */
const echoTool = defineTool({
  name: 'echo',
  description: 'Echo the given text back.',
  effect: 'read',
  input: z.object({ text: z.string() }),
  run: (args) => `echo: ${args.text}`,
})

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
 * Stub model: first turn emits one tool-call to `echo`, second turn (after it
 * sees the tool result) emits a final answer with no tool-calls.
 */
class StubModel implements ModelClient {
  private turn = 0

  run(request: InferenceRequest): Promise<InferenceResult> {
    this.turn += 1
    if (this.turn === 1) {
      return Promise.resolve({
        outputText: '',
        toolCalls: [
          { toolCallId: 'call-1', toolName: 'echo', arguments: { text: 'hello world' } },
        ],
        finishReason: 'tool-call',
        provider: 'stub',
        model: 'stub-model',
        requestId: 'req-1',
        invocations: [invocation('inv-1')],
      })
    }
    const sawToolResult = request.messages.some(
      (m) => m.role === 'tool' && m.content.includes('echo: hello world'),
    )
    return Promise.resolve({
      outputText: sawToolResult
        ? 'Final answer: I echoed "hello world".'
        : 'Final answer (no tool result seen).',
      toolCalls: [],
      finishReason: 'stop',
      provider: 'stub',
      model: 'stub-model',
      requestId: 'req-2',
      invocations: [invocation('inv-2')],
    })
  }
}

class FinalModel implements ModelClient {
  run(_request: InferenceRequest): Promise<InferenceResult> {
    return Promise.resolve({
      outputText: 'Done.',
      toolCalls: [],
      finishReason: 'stop',
      provider: 'stub',
      model: 'stub-model',
      requestId: 'req-final',
      invocations: [invocation('inv-final')],
    })
  }
}

test('createAgent runs the loop, invokes the tool, writes + recalls memory', async () => {
  const memory = new InMemoryStore()
  const agent = createAgent({
    product: 'deeptest',
    model: new StubModel(),
    modelName: 'stub-model',
    memory,
    identity: new StaticIdentityProvider(principal),
    tools: [echoTool],
  })

  const result = await agent.run({
    principal,
    objective: 'Echo the greeting and remember the conclusion.',
    input: 'Please echo "hello world".',
    remember: {
      content: 'The analyst asked to echo "hello world"; the echo tool returned it.',
      classification: 'TENANT',
      provenance: 'observed-from-source',
      importance: 0.8,
    },
  })

  // The loop completed with a final answer (not budget-exhausted).
  assert.equal(result.exhaustedBudget, null)
  assert.match(result.finalText, /echoed "hello world"/)

  // The echo tool was actually invoked and succeeded.
  assert.equal(result.toolCalls.length, 1)
  assert.equal(result.toolCalls[0]?.name, 'echo')
  assert.equal(result.toolCalls[0]?.success, true)
  assert.match(result.toolCalls[0]?.output ?? '', /echo: hello world/)

  // A memory was written with its classification + provenance.
  assert.equal(result.memoryWrites.length, 1)
  const write = result.memoryWrites[0]!
  assert.equal(write.classification, 'TENANT')
  assert.equal(write.provenance, 'observed-from-source')

  // The written memory is recallable via the store for the same principal.
  const stored = await memory.read({
    namespace: 'deeptest/user-1',
    principal: { organization: 'org-1', team: 'team-1', user: 'user-1' },
    id: write.id,
  })
  assert.ok(stored, 'written memory should be readable by id')
  assert.equal(stored?.content, write.content)

  const hits = await memory.search({
    namespace: 'deeptest/user-1',
    principal: { organization: 'org-1', team: 'team-1', user: 'user-1' },
    query: 'echo hello world',
  })
  assert.ok(hits.length >= 1, 'written memory should be recalled by search')
  assert.equal(hits[0]?.record.id, write.id)
})

test('memory is isolated to the principal scope', async () => {
  const memory = new InMemoryStore()
  await memory.write({
    namespace: 'deeptest/team-1',
    principal: { organization: 'org-1', team: 'team-1', user: 'user-1' },
    content: 'team-1 secret about the merger',
    classification: 'TENANT',
    provenance: 'observed-from-source',
  })

  // A different team in the same namespace must not see it.
  const otherTeamHits = await memory.search({
    namespace: 'deeptest/team-1',
    principal: { organization: 'org-1', team: 'team-2', user: 'user-9' },
    query: 'merger secret',
  })
  assert.equal(otherTeamHits.length, 0)
})

test('createUserAgent binds one user to local memory by default', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'deep-user-agent-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const agent = createUserAgent({
    product: 'deeptest',
    model: new FinalModel(),
    principal,
    localMemory: { path: join(dir, 'memory.json') },
  })

  const result = await agent.run({
    objective: 'Remember user preference.',
    input: 'Please note my briefing preference.',
    remember: {
      content: 'Analyst prefers concise decision briefs.',
      classification: 'TENANT',
      provenance: 'confirmed-by-user',
    },
  })

  assert.equal(result.principal.user, 'user-1')
  assert.equal(result.memoryWrites.length, 1)

  const stored = await agent.memory.read({
    namespace: 'deeptest/user-1',
    principal: { organization: 'org-1', team: 'team-1', user: 'user-1' },
    id: result.memoryWrites[0]!.id,
  })
  assert.equal(stored?.content, 'Analyst prefers concise decision briefs.')

  const otherUserHits = await agent.memory.search({
    namespace: 'deeptest/user-1',
    principal: { organization: 'org-1', team: 'team-1', user: 'user-2' },
    query: 'concise decision briefs',
  })
  assert.equal(otherUserHits.length, 0)
})
