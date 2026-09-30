import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  distilLearning,
  selectLearningContext,
  verifyLearning,
  LearningProposalError,
  type LearningDocument,
  type LearningEvidence,
  type LearningInference,
  type LearningProposal,
} from './learning.js'

const evidence: LearningEvidence[] = [{
  id: 'message-cs-1',
  kind: 'message',
  provenance: 'explicitly-confirmed',
  content: 'Hele, příště to nepiš tak strojeně; drž to krátké a lidské.',
}]

const documents: LearningDocument[] = [{
  id: 'doc-template-1', version: 4, role: 'template', markdown: '# Follow-up\nFormal draft.',
}]

const proposal = {
  transition: 'revise-document',
  documentId: 'doc-template-1',
  baseVersion: 4,
  role: 'template',
  markdown: '# Follow-up\nA short, natural draft.',
  applicability: 'Short follow-up messages for the person who made this correction.',
  uncertainty: 0.6,
  evidenceIds: ['message-cs-1'],
  outcomeEvidenceIds: [],
  supersedes: [],
}

const invocation = {
  invocationId: 'inv-1', requestId: 'request-1', provider: 'test', model: 'test',
  operationType: 'chat' as const, usage: { totalTokens: 12 }, latencyMs: 1,
}

const scriptedInference = (outputs: string[]): { infer: LearningInference; calls: Array<{ purpose: string; prompt: string }> } => {
  const calls: Array<{ purpose: string; prompt: string }> = []
  return {
    calls,
    infer: (input) => {
      calls.push({ purpose: input.purpose, prompt: input.messages[0]?.content ?? '' })
      const output = outputs.shift()
      if (!output) throw new Error('unexpected inference')
      return Promise.resolve({ outputText: output, invocations: [invocation] })
    },
  }
}

test('distils a Czech/slang correction with bounded, caller-owned references', async () => {
  const fake = scriptedInference([JSON.stringify(proposal)])
  const distilled = await distilLearning({
    evidence, documents, infer: fake.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })

  assert.deepEqual(distilled.proposal, proposal)
  assert.deepEqual(distilled.context.omittedEvidenceIds, [])
  assert.match(fake.calls[0]!.prompt, /Czech, slang/)
  assert.match(fake.calls[0]!.prompt, /příště to nepiš/u)
})

test('verification is a separate model pass and accepts only selected evidence IDs', async () => {
  const producer = scriptedInference([JSON.stringify(proposal)])
  const distilled = await distilLearning({
    evidence, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'accepted', supportedEvidenceIds: ['message-cs-1'], reasons: ['The correction is direct.'],
  })])

  const verified = await verifyLearning({
    proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
    maxInputTokens: 5_000, maxOutputTokens: 500,
  })

  assert.equal(verified.verdict, 'accepted')
  assert.equal(verifier.calls[0]!.purpose, 'verify-learning')
  assert.match(verifier.calls[0]!.prompt, /learning_proposal/)
})

test('rejects fabricated evidence and a revision against a stale base version', async () => {
  const fabricated = { ...proposal, evidenceIds: ['made-up-message'] }
  const fakeRef = scriptedInference([JSON.stringify(fabricated)])
  await assert.rejects(
    distilLearning({ evidence, documents, infer: fakeRef.infer, maxInputTokens: 5_000, maxOutputTokens: 500 }),
    LearningProposalError,
  )

  const stale = { ...proposal, baseVersion: 3 }
  const staleRef = scriptedInference([JSON.stringify(stale)])
  await assert.rejects(
    distilLearning({ evidence, documents, infer: staleRef.infer, maxInputTokens: 5_000, maxOutputTokens: 500 }),
    /base version/u,
  )

  const context = selectLearningContext({ evidence, documents, maxInputTokens: 5_000 })
  let verifierCalled = false
  const verified = await verifyLearning({
    proposal: fabricated as LearningProposal,
    context,
    infer: () => { verifierCalled = true; return Promise.resolve({ outputText: '{}', invocations: [invocation] }) },
    maxInputTokens: 5_000,
    maxOutputTokens: 500,
  })
  assert.equal(verified.verdict, 'rejected')
  assert.equal(verifierCalled, false, 'public verifier input is schema- and reference-validated first')
})

test('does not use an uncertainty threshold as a substitute for grounded verification', async () => {
  const overconfident = { ...proposal, uncertainty: 0.1 }
  const producer = scriptedInference([JSON.stringify(overconfident)])
  const distilled = await distilLearning({
    evidence, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'accepted', supportedEvidenceIds: ['message-cs-1'], reasons: ['The direct correction supports this scoped revision.'],
  })])

  const verified = await verifyLearning({
    proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
    maxInputTokens: 5_000, maxOutputTokens: 500,
  })

  assert.equal(verified.verdict, 'accepted')
})

test('only caller-derived outcome observations can satisfy outcome evidence', async () => {
  const withOutcome = {
    ...proposal, uncertainty: 0.1, outcomeEvidenceIds: ['outcome-1'], evidenceIds: ['message-cs-1', 'outcome-1'],
  }
  const observed: LearningEvidence[] = [...evidence, {
    id: 'outcome-1', kind: 'outcome', provenance: 'observed',
    outcomeObservation: 'verified-artifact', content: 'The approved message was sent and retained.',
  }]
  const producer = scriptedInference([JSON.stringify(withOutcome)])
  const distilled = await distilLearning({
    evidence: observed, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'accepted', supportedEvidenceIds: ['message-cs-1', 'outcome-1'], reasons: ['The artifact is observed by the caller.'],
  })])

  const verified = await verifyLearning({
    proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
    maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  assert.equal(verified.verdict, 'accepted')

  const genericRun = { ...withOutcome, outcomeEvidenceIds: ['generic-run'], evidenceIds: ['generic-run'] }
  const generic = scriptedInference([JSON.stringify(genericRun)])
  await assert.rejects(
    distilLearning({
      evidence: [{ id: 'generic-run', kind: 'run', provenance: 'observed', content: 'Run completed.' }],
      documents, infer: generic.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
    }),
    /independently observed/u,
  )
})

test('an accepted verifier result must support every cited proposal reference', async () => {
  const producer = scriptedInference([JSON.stringify(proposal)])
  const distilled = await distilLearning({
    evidence, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'accepted', supportedEvidenceIds: [], reasons: ['No specific support supplied.'],
  })])

  const verified = await verifyLearning({
    proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
    maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  assert.equal(verified.verdict, 'rejected')
  assert.match(verified.reasons.join(' '), /every cited proposal evidence/u)
})

test('the separate verifier decides whether an uncertain claim is unsupported', async () => {
  const producer = scriptedInference([JSON.stringify({ ...proposal, uncertainty: 0.05 })])
  const distilled = await distilLearning({
    evidence, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'rejected', supportedEvidenceIds: ['message-cs-1'],
    reasons: ['The evidence does not justify this level of certainty.'],
  })])
  const verified = await verifyLearning({
    proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
    maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  assert.equal(verified.verdict, 'rejected')
})

test('empty evidence yields an explicit no-change result without inference', async () => {
  let called = false
  const result = await distilLearning({
    evidence: [], documents, maxInputTokens: 500, maxOutputTokens: 100,
    infer: () => { called = true; return Promise.resolve({ outputText: '{}', invocations: [invocation] }) },
  })
  assert.equal(result.proposal.transition, 'no-change')
  assert.deepEqual(result.proposal.evidenceIds, [])
  assert.equal(called, false)
})

test('selection omits whole records explicitly and rejects references to omitted inputs', async () => {
  const oversized: LearningEvidence[] = [
    { id: 'fits', kind: 'message', provenance: 'observed', content: 'small evidence' },
    { id: 'omitted', kind: 'message', provenance: 'observed', content: 'x'.repeat(4_000) },
  ]
  const countedPrompts: string[] = []
  const context = selectLearningContext({
    evidence: oversized, documents: [], maxInputTokens: 2_000,
    countTokens: (messages) => {
      const prompt = messages[0]?.content ?? ''
      countedPrompts.push(prompt)
      return Math.ceil(prompt.length / 2)
    },
  })
  assert.deepEqual(context.evidence.map((item) => item.id), ['fits'])
  assert.deepEqual(context.omittedEvidenceIds, ['omitted'])
  assert.ok(context.estimatedTokens <= context.maxInputTokens)
  assert.match(countedPrompts.at(-1) ?? '', /learning_evidence/)

  const bad = { ...proposal, transition: 'new-document', role: 'experience', markdown: '# Lesson', evidenceIds: ['omitted'] }
  delete (bad as Partial<typeof bad>).documentId
  delete (bad as Partial<typeof bad>).baseVersion
  const fake = scriptedInference([JSON.stringify(bad)])
  await assert.rejects(
    distilLearning({
      evidence: oversized, documents: [], infer: fake.infer, maxInputTokens: 2_000, maxOutputTokens: 500,
      countTokens: (messages) => Math.ceil((messages[0]?.content ?? '').length / 2),
    }),
    /bounded inference context/u,
  )

  await assert.rejects(
    distilLearning({
      evidence: oversized.slice(1), documents: [], infer: fake.infer, maxInputTokens: 1_000, maxOutputTokens: 500,
    }),
    /No complete evidence record fits/u,
  )
})

test('verification measures its complete proposal prompt and refuses an over-budget request', async () => {
  const producer = scriptedInference([JSON.stringify(proposal)])
  const distilled = await distilLearning({
    evidence, documents, infer: producer.infer, maxInputTokens: 5_000, maxOutputTokens: 500,
  })
  const verifier = scriptedInference([JSON.stringify({
    verdict: 'accepted', supportedEvidenceIds: ['message-cs-1'], reasons: ['unused'],
  })])
  await assert.rejects(
    verifyLearning({
      proposal: distilled.proposal, context: distilled.context, infer: verifier.infer,
      maxInputTokens: 1, maxOutputTokens: 500,
    }),
    /exceeds its input token budget/u,
  )
  assert.equal(verifier.calls.length, 0)
})

test('requires metered inference and honors an already-aborted signal', async () => {
  const unmetered: LearningInference = () => Promise.resolve({ outputText: JSON.stringify(proposal), invocations: [] })
  await assert.rejects(
    distilLearning({ evidence, documents, infer: unmetered, maxInputTokens: 5_000, maxOutputTokens: 500 }),
    /metered invocations/u,
  )
  const controller = new AbortController()
  controller.abort(new Error('stop learning'))
  await assert.rejects(
    distilLearning({
      evidence, documents, infer: unmetered, maxInputTokens: 5_000, maxOutputTokens: 500, signal: controller.signal,
    }),
    /stop learning/u,
  )
})

for (const role of ['preference', 'constraint'] as const) {
  test(`${role} requires explicit human evidence and a separate support verifier`, async () => {
    const instruction: LearningEvidence[] = [{ ...evidence[0]!, explicitHumanInstruction: true }]
    const personal = { transition: 'new-document', role, markdown: 'Keep replies concise.',
      applicability: 'The instructing person only.', uncertainty: 0.2,
      evidenceIds: [instruction[0]!.id], outcomeEvidenceIds: [], supersedes: [] }
    const producer = scriptedInference([JSON.stringify(personal)])
    const result = await distilLearning({ evidence: instruction, documents: [], infer: producer.infer,
      maxInputTokens: 5_000, maxOutputTokens: 500 })
    const verifier = scriptedInference([JSON.stringify({ verdict: 'accepted',
      supportedEvidenceIds: personal.evidenceIds, reasons: ['Direct scoped human correction.'] })])
    assert.equal((await verifyLearning({ proposal: result.proposal, context: result.context,
      infer: verifier.infer, maxInputTokens: 5_000, maxOutputTokens: 500 })).verdict, 'accepted')
    assert.match(verifier.calls[0]!.prompt, /cannot certify a procedure or authorize activation/u)
    const inferred = scriptedInference([JSON.stringify(personal)])
    await assert.rejects(distilLearning({ evidence, documents: [], infer: inferred.infer,
      maxInputTokens: 5_000, maxOutputTokens: 500 }), /explicit human instruction/u)
    assert.throws(() => selectLearningContext({
      evidence: [{ ...instruction[0]!, provenance: 'inferred' }], documents: [], maxInputTokens: 5_000,
    }), /caller-observed human message/u)
    const forged = await verifyLearning({ proposal: result.proposal,
      context: { ...result.context, evidence: [{ ...instruction[0]!, kind: 'run' }] },
      infer: verifier.infer, maxInputTokens: 5_000, maxOutputTokens: 500 })
    assert.equal(forged.verdict, 'rejected')
  })
}
