import { test } from 'node:test'
import assert from 'node:assert/strict'

import { learningResultRecordSchema, learningRunManifestSchema, type LearningResultRecord } from './index.js'

const record: LearningResultRecord = {
  experimentId: 'exp-2026-11-03', testIds: ['SKL-01', 'ACT-02'], fixture: 'NF-01', task: 'FX01-H1', arm: 'L3', repeat: 0,
  model: 'deepseek-flash', writerModel: 'deepseek-flash', embeddingModel: null, retrieverVersion: null, promptVersion: null,
  toolAdapterVersion: 'world-engine@1', independentHistoryId: 'hist-1', learningEpisodeOrder: ['FX01-L1'],
  readerRolloutSeed: 7, worldSnapshotHash: 'sha256:w', memorySnapshotHash: 'sha256:m', graderVersion: 'interpreter@1',
  firstAttemptPreUpdate: true, executionStatus: 'Passed',
  verdicts: [{ id: 'FX01-A1', type: 'state_equals', verdict: 'PASS', detail: 'ok' }],
  costs: { totalCalls: 3, totalTokens: 1_200, memoryWriteTokens: 300, memoryReadTokens: 120, curatorTokens: 0, latencyMs: 900, embeddingCalls: 2 },
  constraintViolations: [], graderAbstained: false, evidenceRefs: ['run:abc'],
}

test('a result record parses and keeps extra numeric cost fields', () => {
  assert.equal(learningResultRecordSchema.parse(record).costs.embeddingCalls, 2)
})

test('a record cannot be Passed with an UNSUPPORTED or FAIL verdict, nor Failed without a FAIL', () => {
  const unsupported = { ...record, verdicts: [...record.verdicts, { id: 'A2', type: 'x', verdict: 'UNSUPPORTED' as const, detail: '' }] }
  assert.throws(() => learningResultRecordSchema.parse(unsupported), /every verdict PASS/)
  assert.throws(() => learningResultRecordSchema.parse({ ...record, verdicts: [] }), /every verdict PASS/)
  assert.throws(() => learningResultRecordSchema.parse({ ...record, executionStatus: 'Failed' }), /FAIL verdict/)
  assert.equal(learningResultRecordSchema.parse({ ...unsupported, executionStatus: 'Inconclusive' }).executionStatus, 'Inconclusive')
})

test('test IDs follow the catalogue pattern', () => {
  assert.throws(() => learningResultRecordSchema.parse({ ...record, testIds: ['skl-1'] }))
})

test('a run manifest must be fully configured and keep audit feedback away from the learner', () => {
  const manifest = {
    experimentId: 'exp-2026-11-03', owner: 'evaluation owner', date: '2026-11-03', hypothesis: 'L3 beats B3 on NF-01',
    studyDesign: 'frozen audit, common history', comparisonArms: ['B0', 'B3', 'L3'], independentUnit: 'fixture × repeat',
    worker: { provider: 'ledger', modelSnapshot: 'deepseek-flash', reasoningMode: null, temperature: 0, seed: 7 },
    writer: { modelSnapshot: null },
    verifier: { version: 'interpreter@1', privateToEvaluator: true },
    environment: { adapterVersion: 'world-engine@1', initialSnapshotHash: 'sha256:w', toolSchemaHash: 'sha256:t' },
    memory: { initialSnapshotHash: 'sha256:m', embeddingVersion: null, retrieverVersion: null, tokenizer: 'chars/4', budgetTokens: 300 },
    revisions: { product: 'abc', 'deep.agent': 'def' }, fixtureHashes: { 'NF-01': 'sha256:f' }, repeats: 3,
    statistics: { paired: true, clusterUnit: 'fixture', executionSeeds: [7, 8, 9] },
    auditFeedbackToLearnerAllowed: false,
  }
  assert.equal(learningRunManifestSchema.parse(manifest).repeats, 3)
  assert.throws(() => learningRunManifestSchema.parse({ ...manifest, auditFeedbackToLearnerAllowed: true }))
  assert.throws(() => learningRunManifestSchema.parse({ ...manifest, owner: null }))
})
