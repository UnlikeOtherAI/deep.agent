import assert from 'node:assert/strict'
import { test } from 'node:test'

import { meterSpend, DEFAULT_CACHE_READ_WEIGHT, ZERO_SPEND } from './loop-budget.js'
import type { InvocationRecord } from './model.js'

const invocation = (usage: InvocationRecord['usage']): InvocationRecord => ({
  invocationId: 'inv-1',
  requestId: 'req-1',
  provider: 'stub',
  model: 'stub-model',
  operationType: 'chat',
  usage,
  latencyMs: 1,
})

// Cache-read weighting: cache reads are re-served context, genuinely cheaper
// than fresh input, so effective metering must weight them BELOW fresh tokens.
// Metering them at full weight overstates spend and trips budgets early.
test('meterSpend weights cache reads below fresh input tokens', () => {
  const spend = meterSpend(
    [invocation({ inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 4_000, totalTokens: 5_100 })],
    DEFAULT_CACHE_READ_WEIGHT,
  )
  // effective = 1000 + 100 + round(0.25 * 4000) = 2100 — far below the raw 5100.
  assert.equal(spend.effectiveTokensUsed, 2_100)
  assert.equal(spend.totalTokensUsed, 5_100)
  assert.equal(spend.cacheReadTokens, 4_000)
  // A cache-read token is metered strictly cheaper than a fresh input token.
  assert.ok(spend.effectiveTokensUsed < spend.totalTokensUsed)
  // Same content as all-fresh input would meter the full 5100.
  const allFresh = meterSpend(
    [invocation({ inputTokens: 5_000, outputTokens: 100, totalTokens: 5_100 })],
    DEFAULT_CACHE_READ_WEIGHT,
  )
  assert.ok(spend.effectiveTokensUsed < allFresh.effectiveTokensUsed)
})

test('meterSpend degrades to the raw total when only totalTokens is reported', () => {
  const spend = meterSpend([invocation({ totalTokens: 900 })], DEFAULT_CACHE_READ_WEIGHT)
  assert.equal(spend.effectiveTokensUsed, 900)
  assert.equal(spend.totalTokensUsed, 900)
})

test('meterSpend sums USD provider cost only', () => {
  const usd = invocation({ totalTokens: 1 })
  usd.providerReportedCost = { amount: 0.42, currency: 'USD' }
  const eur = invocation({ totalTokens: 1 })
  eur.providerReportedCost = { amount: 9.99, currency: 'EUR' }
  const spend = meterSpend([usd, eur], DEFAULT_CACHE_READ_WEIGHT)
  assert.equal(spend.totalCostCents, 42)
})

test('ZERO_SPEND is the identity', () => {
  assert.deepEqual(meterSpend([], DEFAULT_CACHE_READ_WEIGHT), ZERO_SPEND)
})
