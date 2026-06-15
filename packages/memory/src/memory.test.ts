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
  const store = new RememberNinjaStore({ url: 'https://api.remember.ninja', token: 'x' })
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

test('RememberNinjaStore writes via injected fetch when enabled', async () => {
  const calls: { url: string; body: unknown }[] = []
  const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
    const urlText = url instanceof Request ? url.url : url.toString()
    const bodyText = typeof init?.body === 'string' ? init.body : '{}'
    calls.push({ url: urlText, body: JSON.parse(bodyText) as unknown })
    return Promise.resolve(
      new Response(
        JSON.stringify({
          id: 'rn-1',
          namespace: 'p/t',
          principal: { user: 'u' },
          content: 'note',
          classification: 'TENANT',
          provenance: 'imported',
          freshness: { writtenAt: '2026-01-01T00:00:00Z', lastVerifiedAt: null },
          importance: 0.5,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
  }) as typeof fetch

  const store = new RememberNinjaStore({
    url: 'https://api.remember.ninja',
    token: 'tok',
    enabled: true,
    fetchImpl,
  })
  const record = await store.write({
    namespace: 'p/t',
    principal: { user: 'u' },
    content: 'note',
    classification: 'TENANT',
    provenance: 'imported',
  })
  assert.equal(record.id, 'rn-1')
  assert.equal(calls.length, 1)
  assert.match(calls[0]!.url, /\/v1\/memories$/)
})
