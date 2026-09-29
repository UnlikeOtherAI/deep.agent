import assert from 'node:assert/strict'
import { test } from 'node:test'

import { seedToolSet, shrinkToolSet } from './tool-set.js'

// Every id costs 100 bytes and 25 tokens; the fake serializer is linear.
const sizeOf = (ids: readonly string[]) => ({ bytes: ids.length * 100, tokens: ids.length * 25 })
const known = (id: string): boolean => id.startsWith('op-')
const full = { bytes: 1_200, tokens: 300 }
const half = { bytes: 600, tokens: 150 }

test('restores are admitted within the full budget; seeds fill what is left, cut at the seed budget in request order', () => {
  const result = seedToolSet({
    current: new Set(),
    fullBudget: full,
    known,
    requests: [
      { ids: ['op-j1', 'op-j2'], source: 'jev' },
      { ids: ['op-s1', 'op-s2', 'op-s3', 'op-s4', 'op-s5', 'op-s6', 'op-s7', 'op-s8', 'op-s9', 'op-s10', 'op-s11', 'op-s12', 'op-s13'], restore: true, source: 'sticky' },
      { ids: ['op-k1'], source: 'skill' },
    ],
    seedBudget: half,
    sizeOf,
  })
  // Twelve sticky ids fit the full budget; the thirteenth is over it.
  assert.equal(result.bySource.sticky?.length, 12)
  assert.deepEqual(result.dropped, [
    { id: 'op-s13', reason: 'budget', source: 'sticky' },
    { id: 'op-j1', reason: 'budget', source: 'jev' },
    { id: 'op-j2', reason: 'budget', source: 'jev' },
    { id: 'op-k1', reason: 'budget', source: 'skill' },
  ])
  assert.deepEqual(result.ids, result.pinned)
  assert.equal(result.ids.length, 12)

  const room = seedToolSet({
    current: new Set(),
    fullBudget: full,
    known,
    requests: [
      { ids: ['op-j1', 'op-j2', 'op-j3'], source: 'jev' },
      { ids: ['op-s1', 'op-s2', 'op-s3', 'op-s4'], restore: true, source: 'sticky' },
      { ids: ['op-k1', 'op-s2'], source: 'skill' },
    ],
    seedBudget: half,
    sizeOf,
  })
  // Four restored, then the seeds in request order up to six: two from jev, none from skill.
  assert.deepEqual(room.ids, ['op-s1', 'op-s2', 'op-s3', 'op-s4', 'op-j1', 'op-j2'])
  assert.deepEqual(room.bySource, { jev: ['op-j1', 'op-j2'], sticky: ['op-s1', 'op-s2', 'op-s3', 'op-s4'] })
  assert.deepEqual(room.dropped, [
    { id: 'op-j3', reason: 'budget', source: 'jev' },
    { id: 'op-k1', reason: 'budget', source: 'skill' },
  ])
})

test('unknown ids are dropped as unknown, duplicates are admitted once, maxOperations binds', () => {
  const result = seedToolSet({
    current: new Set(),
    fullBudget: { ...full, maxOperations: 3 },
    known,
    requests: [
      { ids: ['op-a', 'gone', 'op-a', 'op-b', 'op-c', 'op-d'], restore: true, source: 'sticky' },
    ],
    seedBudget: half,
    sizeOf,
  })
  assert.deepEqual(result.ids, ['op-a', 'op-b', 'op-c'])
  assert.deepEqual(result.dropped, [
    { id: 'gone', reason: 'unknown', source: 'sticky' },
    { id: 'op-d', reason: 'budget', source: 'sticky' },
  ])
})

test('seeding a non-empty set is a no-op that returns the current set', () => {
  const result = seedToolSet({
    current: new Set(['op-x', 'op-y']),
    fullBudget: full,
    known,
    requests: [{ ids: ['op-a'], source: 'jev' }],
    seedBudget: half,
    sizeOf,
  })
  assert.deepEqual(result, { bySource: {}, dropped: [], ids: ['op-x', 'op-y'], pinned: [] })
})

test('shrink drops every id with no call since the watermark, then the least recently called until the budget fits', () => {
  const lastCalledAt = new Map([
    ['op-a', 1_000], // before the watermark
    ['op-b', 5_000],
    ['op-c', 7_000],
    ['op-d', 9_000],
    // op-e never called
  ])
  const result = shrinkToolSet({
    budget: { bytes: 200, tokens: 50 },
    ids: ['op-a', 'op-b', 'op-c', 'op-d', 'op-e'],
    lastCalledAt,
    never: new Set(),
    since: 2_000,
    sizeOf,
  })
  assert.deepEqual(result.kept, ['op-c', 'op-d'])
  assert.deepEqual(result.dropped, ['op-a', 'op-e', 'op-b'])
})

test('shrink keeps `never` ids whatever their recency and the caller\'s order', () => {
  const result = shrinkToolSet({
    budget: { bytes: 200, tokens: 50 },
    ids: ['op-gateway', 'op-old', 'op-new', 'op-hot'],
    lastCalledAt: new Map([['op-old', 3_000], ['op-new', 8_000]]),
    never: new Set(['op-gateway', 'op-hot']),
    since: 2_000,
    sizeOf,
  })
  assert.deepEqual(result.kept, ['op-gateway', 'op-hot'])
  assert.deepEqual(result.dropped, ['op-old', 'op-new'])
  const fits = shrinkToolSet({
    budget: { bytes: 1_000, tokens: 250 },
    ids: ['op-gateway', 'op-new'],
    lastCalledAt: new Map([['op-new', 8_000]]),
    never: new Set(['op-gateway']),
    since: 2_000,
    sizeOf,
  })
  assert.deepEqual(fits, { dropped: [], kept: ['op-gateway', 'op-new'] })
})
