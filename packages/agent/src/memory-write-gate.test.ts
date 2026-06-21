import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  gateMemoryProvenance,
  MemoryProvenanceError,
} from './memory-write-gate.js'

test('over-asserted observation from a tool-consuming run is DOWNGRADED + tainted', () => {
  // A model-inferred conclusion, drawn from a run that touched untrusted tool
  // output, claiming a verified `observed-from-source` provenance. This is the
  // Flow-1 latent-HIGH write: it must not be persisted as a verified fact.
  const gated = gateMemoryProvenance(
    { provenance: 'observed-from-source' },
    { consumedToolOutput: true },
  )
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.source, 'untrusted-derived')
  assert.equal(gated.downgraded, true)
  assert.equal(gated.requestedProvenance, 'observed-from-source')
})

test('over-asserted confirmed-by-user without user confirmation is downgraded', () => {
  // No tools ran, but the model self-asserts a user confirmation it did not get.
  const gated = gateMemoryProvenance(
    { provenance: 'confirmed-by-user' },
    { consumedToolOutput: false, userConfirmedContent: false },
  )
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.source, 'first-party-trusted')
  assert.equal(gated.downgraded, true)
})

test('reject policy throws on an over-asserted write instead of clamping', () => {
  assert.throws(
    () =>
      gateMemoryProvenance(
        { provenance: 'observed-from-source' },
        { consumedToolOutput: true },
        { onOverAssertion: 'reject' },
      ),
    (error: unknown) => {
      assert.ok(error instanceof MemoryProvenanceError)
      assert.equal(error.requested, 'observed-from-source')
      assert.equal(error.maxAllowed, 'inferred-by-model')
      return true
    },
  )
})

test('untrusted-derived content is tainted even when the caller claims it is first-party', () => {
  // The caller cannot upgrade trust: a tool-consuming run yields untrusted-derived
  // regardless of any caller-asserted source. (source is run-derived, not asserted.)
  const gated = gateMemoryProvenance(
    { provenance: 'inferred-by-model', source: 'first-party-trusted' },
    { consumedToolOutput: true },
  )
  assert.equal(gated.source, 'untrusted-derived')
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.downgraded, false)
})

test('recalled-tainted memory taints a no-tool write (laundering blocked)', () => {
  // No tools ran, but the run recalled a tainted (untrusted-derived) record.
  // Taint must propagate: the new write is untrusted-derived, not laundered to
  // first-party-trusted, and a verified observation is clamped to inference.
  const gated = gateMemoryProvenance(
    { provenance: 'observed-from-source' },
    { consumedToolOutput: false, consumedTaintedMemory: true },
  )
  assert.equal(gated.source, 'untrusted-derived')
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.downgraded, true)
})

test('user confirmation still stands over recalled-tainted memory', () => {
  // The user vouched for the exact string this turn → first-party even though
  // tainted memory was recalled. Confirmation is the one upgrade path.
  const gated = gateMemoryProvenance(
    { provenance: 'confirmed-by-user' },
    { consumedToolOutput: false, consumedTaintedMemory: true, userConfirmedContent: true },
  )
  assert.equal(gated.source, 'first-party-trusted')
  assert.equal(gated.provenance, 'confirmed-by-user')
  assert.equal(gated.downgraded, false)
})

test('benign first-party inference passes through unchanged', () => {
  // No tools, no over-assertion: a pure model conclusion stays `inferred-by-model`
  // and first-party. Benign memory is not broken.
  const gated = gateMemoryProvenance(
    { provenance: 'inferred-by-model' },
    { consumedToolOutput: false },
  )
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.source, 'first-party-trusted')
  assert.equal(gated.downgraded, false)
})

test('a genuine user confirmation is allowed through the gate', () => {
  // User literally confirmed this content this turn → confirmed-by-user stands,
  // even though tools also ran (the user vouched for the exact string).
  const gated = gateMemoryProvenance(
    { provenance: 'confirmed-by-user' },
    { consumedToolOutput: true, userConfirmedContent: true },
  )
  assert.equal(gated.provenance, 'confirmed-by-user')
  assert.equal(gated.source, 'first-party-trusted')
  assert.equal(gated.downgraded, false)
})

test('observed-from-source is allowed when first-party and not over the ceiling', () => {
  // A user-confirmed, first-party write may stand at observed-from-source: the
  // ceiling is confirmed-by-user, so observed-from-source does not exceed it.
  const gated = gateMemoryProvenance(
    { provenance: 'observed-from-source' },
    { consumedToolOutput: false, userConfirmedContent: true },
  )
  assert.equal(gated.provenance, 'observed-from-source')
  assert.equal(gated.source, 'first-party-trusted')
  assert.equal(gated.downgraded, false)
})

test('the taint trail (derivedFrom) is carried through the gate', () => {
  const gated = gateMemoryProvenance(
    {
      provenance: 'observed-from-source',
      derivedFrom: { runId: 'run-9', toolCallIds: ['call-1'], sourceRefs: ['report-7'] },
    },
    { consumedToolOutput: true },
  )
  assert.deepEqual(gated.derivedFrom, {
    runId: 'run-9',
    toolCallIds: ['call-1'],
    sourceRefs: ['report-7'],
  })
})

test('omitted provenance defaults to the dangerous class, never a verified observation', () => {
  const gated = gateMemoryProvenance({}, { consumedToolOutput: true })
  assert.equal(gated.provenance, 'inferred-by-model')
  assert.equal(gated.source, 'untrusted-derived')
})
