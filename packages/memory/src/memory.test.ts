import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mostRestrictive, isAtLeastAsRestrictive } from './classification.js'
import { InMemoryStore } from './in-memory-store.js'
import { RememberNinjaStore, RememberNinjaNotWiredError } from './remember-ninja-store.js'

test('taint propagation picks the most restrictive classification', () => {
  assert.equal(mostRestrictive(['PUBLIC', 'TENANT', 'LICENSED']), 'TENANT')
  assert.equal(mostRestrictive(['PUBLIC']), 'PUBLIC')
  assert.equal(mostRestrictive(['RESTRICTED', 'TENANT']), 'RESTRICTED')
  assert.equal(mostRestrictive([]), 'PUBLIC')
})

test('one-way membrane comparison', () => {
  assert.equal(isAtLeastAsRestrictive('RESTRICTED', 'TENANT'), true)
  assert.equal(isAtLeastAsRestrictive('PUBLIC', 'TENANT'), false)
})

test('InMemoryStore scopes reads by allowed classifications', async () => {
  const store = new InMemoryStore()
  const principal = { organization: 'o', team: 't', user: 'u' }
  await store.write({
    namespace: 'p/t',
    principal,
    content: 'restricted email-derived note',
    classification: 'RESTRICTED',
    provenance: 'observed-from-source',
  })

  const blocked = await store.search({
    namespace: 'p/t',
    principal,
    query: 'restricted note',
    allowedClassifications: ['PUBLIC', 'TENANT'],
  })
  assert.equal(blocked.length, 0)

  const allowed = await store.search({
    namespace: 'p/t',
    principal,
    query: 'restricted note',
    allowedClassifications: ['PUBLIC', 'TENANT', 'RESTRICTED'],
  })
  assert.equal(allowed.length, 1)
})

test('RememberNinjaStore fails fast until enabled', async () => {
  const store = new RememberNinjaStore({
    url: 'https://api.remember.ninja',
    apiKey: 'rk_x',
    workspaceId: 'ws_1',
  })
  await assert.rejects(
    () =>
      store.write({
        namespace: 'p/t',
        principal: { user: 'u' },
        content: 'note',
        classification: 'TENANT',
        provenance: 'imported',
      }),
    RememberNinjaNotWiredError,
  )
})

type RnCall = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }

/** Mock the remember.ninja DPoP flow: token mint, then assertion write/read/search. */
function rnFetch(calls: RnCall[]): typeof fetch {
  let lastAssertion: Record<string, unknown> | null = null
  return ((url: string | URL | Request, init?: RequestInit) => {
    const urlText = url instanceof Request ? url.url : url.toString()
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    calls.push({ url: urlText, method, headers: (init?.headers ?? {}) as Record<string, string>, body })
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

    if (urlText.endsWith('/v1/auth/tokens')) {
      return Promise.resolve(
        json({ data: { access_token: 'at_123', principal_id: 'pr_1', exp: Math.floor(Date.now() / 1000) + 900 } }),
      )
    }
    if (urlText.endsWith('/v1/assertions') && method === 'POST') {
      lastAssertion = { id: 'rn-1', keypath: body.keypath, value: body.value, provenance: body.provenance, created_at: '2026-01-01T00:00:00Z' }
      return Promise.resolve(json({ data: lastAssertion }))
    }
    if (urlText.includes('/v1/assertions/') && method === 'GET') {
      return Promise.resolve(lastAssertion ? json({ data: lastAssertion }) : json(null, 404))
    }
    if (urlText.endsWith('/v1/assertions/search')) {
      return Promise.resolve(json({ data: { results: lastAssertion ? [{ assertion: lastAssertion, score: 0.9 }] : [] } }))
    }
    return Promise.resolve(json(null, 404))
  })
}

test('RememberNinjaStore mints a DPoP token then writes/reads/searches assertions', async () => {
  const calls: RnCall[] = []
  const store = new RememberNinjaStore({
    url: 'https://api.remember.ninja',
    apiKey: 'rk_test',
    workspaceId: 'ws_1',
    enabled: true,
    fetchImpl: rnFetch(calls),
  })

  const record = await store.write({
    namespace: 'p/t',
    principal: { user: 'u' },
    content: 'note',
    classification: 'TENANT',
    provenance: 'imported',
    importance: 0.7,
  })
  assert.equal(record.id, 'rn-1')
  assert.equal(record.content, 'note')
  assert.equal(record.namespace, 'p/t')
  assert.equal(record.classification, 'TENANT')
  assert.equal(record.importance, 0.7)

  // First call mints the token; the write carries Bearer + DPoP headers.
  assert.match(calls[0]!.url, /\/v1\/auth\/tokens$/)
  const writeCall = calls.find((c) => c.url.endsWith('/v1/assertions') && c.method === 'POST')!
  assert.match(String(writeCall.body.keypath), /^mem\.p_t\.u\./)
  assert.equal(writeCall.headers.Authorization, 'Bearer at_123')
  assert.ok(writeCall.headers.DPoP && writeCall.headers.DPoP.split('.').length === 3)

  const read = await store.read({ namespace: 'p/t', id: 'rn-1' })
  assert.equal(read?.content, 'note')
  // namespace scoping: a mismatched namespace yields null
  assert.equal(await store.read({ namespace: 'other', id: 'rn-1' }), null)

  const hits = await store.search({ namespace: 'p/t', principal: { user: 'u' }, query: 'note' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0]!.record.content, 'note')
  assert.equal(hits[0]!.score, 0.9)
})
