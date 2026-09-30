import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mostRestrictive, isAtLeastAsRestrictive } from './classification.js'
import { InMemoryStore } from './in-memory-store.js'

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
