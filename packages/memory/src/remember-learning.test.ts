import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RememberLearningClient, RememberLearningError } from './index.js'

test('canonical client binds each request and validates service envelopes', async () => {
  const seen: string[] = []
  const client = new RememberLearningClient({
    baseUrl: 'https://api.remember.ninja',
    headers: ({ endpoint, operation, body }) => {
      assert.equal(endpoint, 'health')
      assert.equal(operation, 'memory.read')
      assert.deepEqual(body, {})
      return Promise.resolve({ 'X-UOA-Delegation': `request-${seen.length}` })
    },
    fetch: (url, init) => {
      assert.equal(url instanceof Request ? url.url : url.toString(), 'https://api.remember.ninja/v1/learning/health')
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      assert.equal(headers.has('Authorization'), false)
      seen.push(headers.get('X-UOA-Delegation') ?? '')
      return Promise.resolve(Response.json({ status: 'success', data: { acknowledged: true } }))
    },
  })
  await client.call('health', {})
  await client.call('health', {})
  assert.deepEqual(seen, ['request-0', 'request-1'])
})

test('canonical client rejects unavailable authority and malformed successful content', async () => {
  const client = new RememberLearningClient({
    baseUrl: 'https://api.remember.ninja', headers: () => Promise.resolve({}),
    fetch: () => Promise.resolve(Response.json({ status: 'error', error: { code: 'source_denied' } }, { status: 403 })),
  })
  await assert.rejects(client.call('health', {}), (error: unknown) =>
    error instanceof RememberLearningError && error.status === 403 && error.code === 'source_denied')
  const malformed = new RememberLearningClient({
    baseUrl: 'https://api.remember.ninja', headers: () => Promise.resolve({}),
    fetch: () => Promise.resolve(Response.json({ status: 'success', data: { acknowledged: false } })),
  })
  await assert.rejects(malformed.call('health', {}))
})
