import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StaticIdentityProvider, type Principal } from '@deep/identity'
import { InMemoryStore } from '@deep/memory'

import { createAgent } from './agent.js'
import { defineTool, type ToolDefinition } from './tools.js'
// Import `z` from the package entry to prove the re-export shares the brand:
// schemas built here validate against the same zod the registry parses with.
import { z } from './index.js'
import type { InferenceRequest, InferenceResult, ModelClient } from './model.js'

const principal: Principal = { user: 'user-1', team: 'team-1', memberships: [] }

/**
 * Regression for the SDK-ergonomics defect: two tools with **different**
 * schema-narrowed `z.object({...})` inputs must drop into one `tools: [...]`
 * array without a cast, and each `run` must see its `args` strongly typed.
 * Before the `defineTool` fix this array did not compile under strict
 * (`ToolDefinition<ZodObject<…>>` was not assignable to the element type), and
 * because the SDK's tests ran under `tsx` (no `tsc`) the error slipped through.
 */
const addTool = defineTool({
  name: 'add',
  description: 'Add two numbers.',
  effect: 'read',
  input: z.object({ a: z.number(), b: z.number() }),
  // args.a / args.b are typed `number` (z.infer of this tool's schema).
  run: (args) => String(args.a + args.b),
})

const greetTool = defineTool({
  name: 'greet',
  description: 'Greet a named person.',
  effect: 'read',
  input: z.object({ name: z.string(), excited: z.boolean().optional() }),
  // args.name is `string`, args.excited is `boolean | undefined`.
  run: (args) => `Hello, ${args.name}${args.excited ? '!' : '.'}`,
})

// The load-bearing line: a heterogeneous, schema-narrowed tools array that must
// type-check under `strict` / `strictFunctionTypes`.
const tools: readonly ToolDefinition[] = [addTool, greetTool]

const invocation = (id: string): InferenceResult['invocations'][number] => ({
  invocationId: id,
  requestId: id,
  provider: 'stub',
  model: 'stub-model',
  operationType: 'chat',
  usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
  latencyMs: 1,
})

/**
 * Stub model: turn 1 calls `add`, turn 2 (seeing the sum) calls `greet`, turn 3
 * emits the final answer. This exercises both schema-narrowed tools through the
 * real agent loop + registry dispatch (which Zod-parses args before `run`).
 */
class TwoToolStub implements ModelClient {
  private turn = 0

  run(request: InferenceRequest): Promise<InferenceResult> {
    this.turn += 1
    const base = {
      provider: 'stub',
      model: 'stub-model',
      finishReason: 'tool-call' as const,
    }
    if (this.turn === 1) {
      return Promise.resolve({
        ...base,
        outputText: '',
        toolCalls: [
          { toolCallId: 'c1', toolName: 'add', arguments: { a: 2, b: 3 } },
        ],
        requestId: 'r1',
        invocations: [invocation('i1')],
      })
    }
    if (this.turn === 2) {
      return Promise.resolve({
        ...base,
        outputText: '',
        toolCalls: [
          { toolCallId: 'c2', toolName: 'greet', arguments: { name: 'Ada', excited: true } },
        ],
        requestId: 'r2',
        invocations: [invocation('i2')],
      })
    }
    const sawAdd = request.messages.some(
      (m) => m.role === 'tool' && m.content.includes('5'),
    )
    const sawGreet = request.messages.some(
      (m) => m.role === 'tool' && m.content.includes('Hello, Ada!'),
    )
    return Promise.resolve({
      provider: 'stub',
      model: 'stub-model',
      finishReason: 'stop' as const,
      outputText: sawAdd && sawGreet ? 'Done: 2+3=5 and greeted Ada.' : 'Incomplete.',
      toolCalls: [],
      requestId: 'r3',
      invocations: [invocation('i3')],
    })
  }
}

test('two schema-narrowed defineTool() tools run from one tools[] array', async () => {
  const agent = createAgent({
    product: 'deeptest',
    model: new TwoToolStub(),
    modelName: 'stub-model',
    memory: new InMemoryStore(),
    identity: new StaticIdentityProvider(principal),
    tools,
  })

  const result = await agent.run({
    principal,
    objective: 'Add then greet.',
    input: 'Add 2 and 3, then greet Ada.',
  })

  assert.equal(result.exhaustedBudget, null)
  assert.match(result.finalText, /2\+3=5 and greeted Ada/)

  assert.equal(result.toolCalls.length, 2)
  assert.equal(result.toolCalls[0]?.name, 'add')
  assert.equal(result.toolCalls[0]?.success, true)
  assert.match(result.toolCalls[0]?.output ?? '', /^5$/)
  assert.equal(result.toolCalls[1]?.name, 'greet')
  assert.equal(result.toolCalls[1]?.success, true)
  assert.match(result.toolCalls[1]?.output ?? '', /Hello, Ada!/)
})

test('registry Zod-validates each narrowed tool before run', async () => {
  // A bad arg for `add` (b is a string) must be rejected by the tool's own
  // schema at dispatch, never reaching `run` — proving per-tool validation.
  const stub: ModelClient = {
    run: (() => {
      let t = 0
      return (request: InferenceRequest): Promise<InferenceResult> => {
        t += 1
        if (t === 1) {
          return Promise.resolve({
            provider: 'stub',
            model: 'm',
            finishReason: 'tool-call',
            outputText: '',
            toolCalls: [
              { toolCallId: 'c1', toolName: 'add', arguments: { a: 1, b: 'nope' } },
            ],
            requestId: 'r1',
            invocations: [invocation('i1')],
          })
        }
        const rejected = request.messages.some(
          (m) => m.role === 'tool' && m.content.includes('Invalid arguments for add'),
        )
        return Promise.resolve({
          provider: 'stub',
          model: 'm',
          finishReason: 'stop',
          outputText: rejected ? 'rejected' : 'unexpected',
          toolCalls: [],
          requestId: 'r2',
          invocations: [invocation('i2')],
        })
      }
    })(),
  }

  const agent = createAgent({
    product: 'deeptest',
    model: stub,
    memory: new InMemoryStore(),
    identity: new StaticIdentityProvider(principal),
    tools,
  })

  const result = await agent.run({ principal, input: 'add with a bad arg' })
  assert.equal(result.finalText, 'rejected')
  assert.equal(result.toolCalls[0]?.success, false)
  assert.match(result.toolCalls[0]?.output ?? '', /Invalid arguments for add/)
})
