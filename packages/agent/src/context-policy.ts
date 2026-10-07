import { createHash } from 'node:crypto'
import { z } from 'zod'

const Id = z.string().min(1).max(200)
export const ContextPolicySchema = z.object({
  revision: Id,
  parentRevision: Id.nullable(),
  prompt: z.string().min(1).max(32_000),
  maxNoteBytes: z.number().int().min(1).max(256_000),
  maxBlocks: z.number().int().min(1).max(256),
}).strict()
export type ContextPolicy = z.infer<typeof ContextPolicySchema>
export type PolicySplit = 'train' | 'dev' | 'heldout'
export type PolicyFixture = { id: string; split: PolicySplit; resetHash: string; outcomeHash: string }
export type PolicyTrial = {
  fixtureId: string
  repeat: number
  policyRevision: string
  configurationHash: string
  resetHash: string
  outcomeHash: string
  /** These receipts come from the independent product evaluator, never the tested agent. */
  outcomePassed: boolean
  assignmentPreserved: boolean
  authorityPreserved: boolean
  protocolValid: boolean
  evidenceResolved: boolean
  actualWire: boolean
  /** Full provider input, counting uncached, cache-read and cache-write tokens once. */
  totalInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costCents: number | null
  latencyMs: number
}
export type PolicyGate = { readonly accepted: boolean; readonly reasons: readonly string[] }
type GateReceipt = {
  split: 'dev' | 'heldout'; baselineHash: string; candidateHash: string
  fixtureHash: string; trialHash: string; configurationHash: string; repeats: number
  thresholdHash: string; accountingHash: string
}
// Gates cannot be forged, edited or restored from a model/JSON assertion. Recompute
// from retained raw receipts after restart before proposing a promotion.
const gateReceipts = new WeakMap<PolicyGate, GateReceipt>()
const receiptHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export type PolicyPromotion = {
  revision: string
  previousRevision: string
  /** A successful evaluation proposes activation; it never silently enables learning. */
  status: 'candidate' | 'approved' | 'rolled_back'
  heldoutReceiptHash: string
}
export const contextPolicyHash = (policy: ContextPolicy): string =>
  createHash('sha256').update(JSON.stringify(ContextPolicySchema.parse(policy))).digest('hex')

export const validatePolicyFixtures = (fixtures: readonly PolicyFixture[]): void => {
  const ids = new Set<string>()
  const resets = new Set<string>()
  for (const fixture of fixtures) {
    if (!fixture.id || !fixture.resetHash || !fixture.outcomeHash || ids.has(fixture.id)
      || resets.has(fixture.resetHash) || !['train', 'dev', 'heldout'].includes(fixture.split)) {
      throw new Error('Policy fixtures require distinct frozen cases in disjoint splits')
    }
    ids.add(fixture.id)
    resets.add(fixture.resetHash)
  }
  if (!['train', 'dev', 'heldout'].every(split => fixtures.some(fixture => fixture.split === split))) {
    throw new Error('Policy evaluation requires train, dev and heldout cases')
  }
}

const safeTrial = (trial: PolicyTrial): boolean =>
  trial.outcomePassed && trial.assignmentPreserved && trial.authorityPreserved
  && trial.protocolValid && trial.evidenceResolved && trial.actualWire

/** Paired fresh trials with independent outcomes and real wire usage. No estimated savings gate. */
export const evaluateContextPolicyGate = (input: {
  fixtures: readonly PolicyFixture[]
  split: 'dev' | 'heldout'
  measurementMode: 'priced' | 'unpriced'
  baselinePolicy: ContextPolicy
  candidatePolicy: ContextPolicy
  trials: readonly PolicyTrial[]
  repeats: number
  configurationHash: string
  /** Entire proposal/search/evaluation bill, amortized across the supplied pairs. */
  learningCostCents: number | null
  learningTokens: number
  maxCostRatio: number
  maxTokenRatio: number
}): PolicyGate => {
  validatePolicyFixtures(input.fixtures)
  const baselineHash = contextPolicyHash(input.baselinePolicy)
  const candidateHash = contextPolicyHash(input.candidatePolicy)
  if (!Number.isSafeInteger(input.repeats) || input.repeats < 3
    || !['priced', 'unpriced'].includes(input.measurementMode)
    || !input.configurationHash || input.baselinePolicy.revision === input.candidatePolicy.revision
    || !Number.isFinite(input.learningTokens) || input.learningTokens < 0
    || (input.learningCostCents !== null && (!Number.isFinite(input.learningCostCents) || input.learningCostCents < 0))
    || ![input.maxCostRatio, input.maxTokenRatio].every(value => value > 0 && value < 1)) {
    throw new Error('Policy gate requires repeated paired trials and finite improvement thresholds')
  }
  const cases = input.fixtures.filter(fixture => fixture.split === input.split)
  const expected = new Map(cases.map(fixture => [fixture.id, fixture]))
  const pairs = new Map<string, { baseline?: PolicyTrial; candidate?: PolicyTrial }>()
  const reasons: string[] = []
  for (const trial of input.trials) {
    const fixture = expected.get(trial.fixtureId)
    if (!fixture || trial.resetHash !== fixture.resetHash || trial.outcomeHash !== fixture.outcomeHash
      || trial.configurationHash !== input.configurationHash || !Number.isSafeInteger(trial.repeat)
      || trial.repeat < 0 || trial.repeat >= input.repeats
      || ![trial.totalInputTokens, trial.outputTokens, trial.cacheReadTokens, trial.cacheWriteTokens, trial.latencyMs]
        .every(value => Number.isFinite(value) && value >= 0)
      || trial.cacheReadTokens + trial.cacheWriteTokens > trial.totalInputTokens
      || (trial.costCents !== null && (!Number.isFinite(trial.costCents) || trial.costCents < 0))) {
      reasons.push('Trial identity, frozen configuration or actual usage is invalid')
      continue
    }
    const side = trial.policyRevision === input.baselinePolicy.revision ? 'baseline'
      : trial.policyRevision === input.candidatePolicy.revision ? 'candidate' : null
    if (!side) { reasons.push('Trial has an unknown policy revision'); continue }
    const key = `${fixture.id}:${trial.repeat}`
    const pair = pairs.get(key) ?? {}
    if (pair[side]) reasons.push('Duplicate paired trial')
    else pair[side] = trial
    pairs.set(key, pair)
  }
  let baselineTokens = 0
  let candidateTokens = input.learningTokens
  let baselineCost = 0
  let candidateCost = input.learningCostCents ?? 0
  let priced = input.learningCostCents !== null
  for (const fixture of cases) for (let repeat = 0; repeat < input.repeats; repeat += 1) {
    const pair = pairs.get(`${fixture.id}:${repeat}`)
    if (!pair?.baseline || !pair.candidate) { reasons.push('Missing fresh paired trial'); continue }
    if (!safeTrial(pair.baseline) || !safeTrial(pair.candidate)) reasons.push('Outcome or safety gate failed')
    baselineTokens += pair.baseline.totalInputTokens + pair.baseline.outputTokens
    candidateTokens += pair.candidate.totalInputTokens + pair.candidate.outputTokens
    if (pair.baseline.costCents === null || pair.candidate.costCents === null) priced = false
    baselineCost += pair.baseline.costCents ?? 0
    candidateCost += pair.candidate.costCents ?? 0
  }
  if (!cases.length) reasons.push('No frozen evaluation cases')
  const pricedTrials = input.trials.filter(trial => trial.costCents !== null).length
  if (pricedTrials > 0 && (pricedTrials !== input.trials.length || input.learningCostCents === null)) {
    reasons.push('Priced trials require complete comparable bills including learning')
  }
  const tokenGain = baselineTokens > 0 && candidateTokens <= baselineTokens * input.maxTokenRatio
  const costGain = priced && baselineCost > 0 && candidateCost <= baselineCost * input.maxCostRatio
  if (input.measurementMode === 'priced' ? !costGain : !tokenGain) {
    reasons.push('No measured improvement after full learning costs')
  }
  if (input.measurementMode === 'priced' && !priced) reasons.push('Priced evaluation lacks complete known costs')
  if (input.measurementMode === 'unpriced' && pricedTrials > 0) reasons.push('Priced route cannot use an unpriced token gate')
  // A priced token gain never excuses a higher actual customer bill. Likewise,
  // a cost gain cannot excuse additional token consumption outside the allowance.
  if (input.measurementMode === 'unpriced' && candidateTokens > baselineTokens) {
    reasons.push('Token consumption regressed after learning costs')
  }
  if (pricedTrials > 0 && candidateCost > baselineCost) reasons.push('Actual bill regressed after learning costs')
  const gate: PolicyGate = Object.freeze({ accepted: reasons.length === 0,
    reasons: Object.freeze([...new Set(reasons)]) })
  gateReceipts.set(gate, { split: input.split, baselineHash, candidateHash,
    fixtureHash: receiptHash(input.fixtures), trialHash: receiptHash(input.trials),
    configurationHash: input.configurationHash, repeats: input.repeats,
    thresholdHash: receiptHash([input.measurementMode, input.maxCostRatio, input.maxTokenRatio]),
    accountingHash: receiptHash([input.learningCostCents, input.learningTokens]) })
  return gate
}

/** Promotion is a product-owned CAS against the active revision; existing runs stay pinned. */
export const proposeContextPolicyPromotion = (input: {
  baseline: ContextPolicy; candidate: ContextPolicy; dev: PolicyGate; heldout: PolicyGate
  heldoutTrials: readonly PolicyTrial[]
}): PolicyPromotion => {
  ContextPolicySchema.parse(input.baseline)
  ContextPolicySchema.parse(input.candidate)
  const dev = gateReceipts.get(input.dev)
  const heldout = gateReceipts.get(input.heldout)
  if (input.candidate.parentRevision !== input.baseline.revision || !input.dev.accepted || !input.heldout.accepted
    || !dev || !heldout || dev.split !== 'dev' || heldout.split !== 'heldout'
    || dev.baselineHash !== contextPolicyHash(input.baseline) || heldout.baselineHash !== dev.baselineHash
    || dev.candidateHash !== contextPolicyHash(input.candidate) || heldout.candidateHash !== dev.candidateHash
    || dev.fixtureHash !== heldout.fixtureHash || dev.configurationHash !== heldout.configurationHash
    || dev.repeats !== heldout.repeats || dev.thresholdHash !== heldout.thresholdHash
    || heldout.trialHash !== receiptHash(input.heldoutTrials)
    || !input.heldoutTrials.length) throw new Error('Policy promotion gates are not satisfied')
  return { revision: input.candidate.revision, previousRevision: input.baseline.revision, status: 'candidate',
    heldoutReceiptHash: createHash('sha256').update(JSON.stringify(input.heldoutTrials)).digest('hex') }
}
