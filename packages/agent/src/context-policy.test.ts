import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ContextPolicySchema, evaluateContextPolicyGate, proposeContextPolicyPromotion,
  validatePolicyFixtures, type PolicyFixture, type PolicyTrial,
} from './context-policy.js'
const fixtures: PolicyFixture[] = ['train', 'dev', 'heldout'].map(split => ({
  id: split, split: split as PolicyFixture['split'], resetHash: `reset:${split}`, outcomeHash: `outcome:${split}`,
}))
const trials = (): PolicyTrial[] => Array.from({ length: 3 }, (_, repeat) =>
  ['base', 'candidate'].map(policyRevision => ({ fixtureId: 'heldout', repeat, policyRevision,
    configurationHash: 'same-route-effort-root', resetHash: 'reset:heldout', outcomeHash: 'outcome:heldout',
    outcomePassed: true, assignmentPreserved: true, authorityPreserved: true, protocolValid: true,
    evidenceResolved: true, actualWire: true, inputTokens: policyRevision === 'base' ? 1000 : 500,
    outputTokens: 10, cacheReadTokens: 0, costCents: null, latencyMs: 100,
  }))).flat()
const gate = (values: PolicyTrial[], learningTokens = 100) => evaluateContextPolicyGate({
  fixtures, split: 'heldout', baselineRevision: 'base', candidateRevision: 'candidate', trials: values,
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
  const baseline = { revision: 'base', parentRevision: null, prompt: 'Preserve decisions.', maxNoteBytes: 4096, maxBlocks: 20 }
  const candidate = { ...baseline, revision: 'candidate', parentRevision: 'base' }
  assert.equal(ContextPolicySchema.safeParse({ ...candidate, script: 'execute' }).success, false)
  const accepted = gate(trials())
  assert.equal(proposeContextPolicyPromotion({ baseline, candidate, dev: accepted, heldout: accepted,
    heldoutTrials: trials() }).status, 'candidate')
  assert.throws(() => proposeContextPolicyPromotion({ baseline, candidate, dev: accepted,
    heldout: { accepted: false, reasons: ['failed'] }, heldoutTrials: trials() }), /gates/)
})
