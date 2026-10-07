import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ContextPolicySchema, evaluateContextPolicyGate, proposeContextPolicyPromotion,
  validatePolicyFixtures, type PolicyFixture, type PolicyTrial,
} from './context-policy.js'
const fixtures: PolicyFixture[] = ['train', 'dev', 'heldout'].map(split => ({
  id: split, split: split as PolicyFixture['split'], resetHash: `reset:${split}`, outcomeHash: `outcome:${split}`,
}))
const baseline = { revision: 'base', parentRevision: null, prompt: 'Preserve decisions.', maxNoteBytes: 4096, maxBlocks: 20 }
const candidate = { ...baseline, revision: 'candidate', parentRevision: 'base' }
const trials = (): PolicyTrial[] => Array.from({ length: 3 }, (_, repeat) =>
  ['base', 'candidate'].map(policyRevision => ({ fixtureId: 'heldout', repeat, policyRevision,
    configurationHash: 'same-route-effort-root', resetHash: 'reset:heldout', outcomeHash: 'outcome:heldout',
    outcomePassed: true, assignmentPreserved: true, authorityPreserved: true, protocolValid: true,
    evidenceResolved: true, actualWire: true, totalInputTokens: policyRevision === 'base' ? 1000 : 500,
    outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costCents: null, latencyMs: 100,
  }))).flat()
const gate = (values: PolicyTrial[], learningTokens = 100, split: 'dev' | 'heldout' = 'heldout') => evaluateContextPolicyGate({
  fixtures, split, measurementMode: 'unpriced', baselinePolicy: baseline, candidatePolicy: candidate, trials: values,
  repeats: 3, configurationHash: 'same-route-effort-root', learningTokens, learningCostCents: null,
  maxTokenRatio: 0.9, maxCostRatio: 0.9,
})

test('unpriced actual-wire pairs may prove token improvement but include full search cost', () => {
  assert.equal(gate(trials()).accepted, true)
  assert.equal(gate(trials(), 2000).accepted, false)
})
test('safety and independent outcomes outrank apparent savings', () => {
  for (const property of ['outcomePassed', 'assignmentPreserved', 'authorityPreserved',
    'protocolValid', 'evidenceResolved', 'actualWire'] as const) {
    const rows = trials()
    rows[1]![property] = false
    assert.equal(gate(rows).accepted, false, property)
  }
})
test('missing, duplicate, forged and mismatched paired evidence is rejected', () => {
  assert.equal(gate(trials().slice(1)).accepted, false)
  assert.equal(gate([...trials(), trials()[0]!]).accepted, false)
  for (const property of ['configurationHash', 'resetHash', 'outcomeHash', 'policyRevision'] as const) {
    const rows = trials()
    rows[1]![property] = 'different'
    assert.equal(gate(rows).accepted, false, property)
  }
  const rows = trials()
  rows[1]!.costCents = Number.NaN
  assert.equal(gate(rows).accepted, false)
})
test('train/dev/heldout fixtures are frozen and disjoint', () => {
  assert.throws(() => validatePolicyFixtures([...fixtures, fixtures[0]!]), /disjoint/)
  assert.throws(() => validatePolicyFixtures(fixtures.slice(1)), /requires/)
})
test('policy bounds reject executable or authority fields and promotion stays inactive', () => {
  assert.equal(ContextPolicySchema.safeParse({ ...candidate, script: 'execute' }).success, false)
  const accepted = gate(trials())
  const dev = gate(trials().map(row => ({ ...row, fixtureId: 'dev', resetHash: 'reset:dev', outcomeHash: 'outcome:dev' })), 100, 'dev')
  assert.equal(proposeContextPolicyPromotion({ baseline, candidate, dev, heldout: accepted,
    heldoutTrials: trials() }).status, 'candidate')
  assert.throws(() => proposeContextPolicyPromotion({ baseline, candidate, dev: accepted,
    heldout: { accepted: false, reasons: ['failed'] }, heldoutTrials: trials() }), /gates/)
})


test('priced token savings cannot excuse a higher actual bill', () => {
  const rows = trials().map(row => ({ ...row, costCents: row.policyRevision === 'base' ? 1 : 2 }))
  const verdict = evaluateContextPolicyGate({ fixtures, split: 'heldout', measurementMode: 'priced', baselinePolicy: baseline,
    candidatePolicy: candidate, trials: rows, repeats: 3, configurationHash: 'same-route-effort-root',
    learningTokens: 0, learningCostCents: 0, maxTokenRatio: 0.9, maxCostRatio: 0.9 })
  assert.equal(verdict.accepted, false)
  assert.ok(verdict.reasons.includes('Actual bill regressed after learning costs'))
})

test('promotion binds exact policies, splits, frozen fixtures, configuration and trials', () => {
  const heldout = gate(trials())
  const devRows = trials().map(row => ({ ...row, fixtureId: 'dev', resetHash: 'reset:dev', outcomeHash: 'outcome:dev' }))
  const dev = gate(devRows, 100, 'dev')
  const proposed = { baseline, candidate, dev, heldout, heldoutTrials: trials() }
  assert.throws(() => proposeContextPolicyPromotion({ ...proposed, dev: heldout }), /gates/)
  assert.throws(() => proposeContextPolicyPromotion({ ...proposed, dev: { accepted: true, reasons: [] } }), /gates/)
  assert.throws(() => proposeContextPolicyPromotion({ ...proposed, candidate: { ...candidate, prompt: 'Changed' } }), /gates/)
  assert.throws(() => proposeContextPolicyPromotion({ ...proposed, heldoutTrials: trials().slice(1) }), /gates/)
  const other = evaluateContextPolicyGate({ fixtures, split: 'dev', measurementMode: 'unpriced', baselinePolicy: baseline,
    candidatePolicy: candidate, trials: devRows.map(row => ({ ...row, configurationHash: 'other' })),
    repeats: 3, configurationHash: 'other', learningTokens: 100, learningCostCents: null,
    maxTokenRatio: 0.9, maxCostRatio: 0.9 })
  assert.throws(() => proposeContextPolicyPromotion({ ...proposed, dev: other }), /gates/)
})


test('priced mode needs monetary improvement and full cache-token accounting', () => {
  const rows = trials().map(row => ({ ...row, costCents: 1 }))
  const input = { fixtures, split: 'heldout' as const, measurementMode: 'priced' as const,
    baselinePolicy: baseline, candidatePolicy: candidate, trials: rows, repeats: 3,
    configurationHash: 'same-route-effort-root', learningTokens: 0, learningCostCents: 0,
    maxTokenRatio: 0.9, maxCostRatio: 0.9 }
  assert.equal(evaluateContextPolicyGate(input).accepted, false, 'same bill is insufficient even with fewer tokens')
  rows[1]!.costCents = 0.1
  rows[3]!.costCents = 0.1
  rows[5]!.costCents = 0.1
  assert.equal(evaluateContextPolicyGate(input).accepted, true)
  assert.equal(evaluateContextPolicyGate({ ...input, learningCostCents: null }).accepted, false)
  rows[1]!.cacheReadTokens = 501
  assert.equal(evaluateContextPolicyGate(input).accepted, false, 'cache tokens belong to full input')
})


test('priced cached input may increase within admitted bounds when the full bill improves', () => {
  const rows = trials().map(row => ({ ...row,
    totalInputTokens: row.policyRevision === 'base' ? 1000 : 2000,
    cacheReadTokens: row.policyRevision === 'base' ? 0 : 1800,
    costCents: row.policyRevision === 'base' ? 1 : 0.2,
  }))
  const verdict = evaluateContextPolicyGate({ fixtures, split: 'heldout', measurementMode: 'priced',
    baselinePolicy: baseline, candidatePolicy: candidate, trials: rows, repeats: 3,
    configurationHash: 'same-route-effort-root', learningTokens: 100, learningCostCents: 0.1,
    maxTokenRatio: 0.9, maxCostRatio: 0.9 })
  assert.equal(verdict.accepted, true)
})
