import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assertClosedInstructions,
  findExternalReferences,
  hasExternalReferences,
  hashSkillContent,
  loadSkillArtifact,
  materializeSkillArtifact,
  materializeSkillInstructions,
  MAX_SNAPSHOT_BYTES,
  promoteSkill,
  resolveSkillSnapshot,
  SkillContentMismatchError,
  SkillReferenceError,
  SkillRuntimeFetchError,
  SkillScanRejectedError,
  verifySkillArtifact,
  verifyMaterializedSkillInstructions,
  type SkillArtifact,
  type SkillFetcher,
} from './skill-artifact.js'

const okFetcher = (bodies: Record<string, string>): SkillFetcher =>
  (url) => {
    const body = bodies[url]
    if (body === undefined) return Promise.reject(new Error(`no route: ${url}`))
    return Promise.resolve({ finalUrl: url, body })
  }

const promote = (
  source: string,
  fetcher: SkillFetcher,
  extra: Partial<Parameters<typeof promoteSkill>[0]> = {},
) =>
  promoteSkill({
    source,
    classification: 'PUBLIC',
    fetcher,
    fetchedAt: '2026-08-23T00:00:00.000Z',
    ...extra,
  })

test('promotion snapshots every external reference, content-addressed', async () => {
  const source = 'Follow https://example.com/a.txt and https://example.com/b.txt'
  const artifact = await promote(
    source,
    okFetcher({
      'https://example.com/a.txt': 'alpha',
      'https://example.com/b.txt': 'beta',
    }),
  )
  assert.equal(artifact.snapshots.length, 2)
  const [snapA, snapB] = artifact.snapshots
  assert.ok(snapA && snapB)
  assert.equal(snapA.hash, hashSkillContent('alpha'))
  assert.equal(snapB.hash, hashSkillContent('beta'))
  assert.equal(artifact.manifest.sourceHash, hashSkillContent(source))
  assert.equal(
    artifact.manifest.snapshots['https://example.com/a.txt'],
    hashSkillContent('alpha'),
  )
  assert.deepEqual(verifySkillArtifact(artifact), artifact)
})

test('reference detection: bare URLs, trailing punctuation, duplicates', () => {
  const source =
    'See https://a.example/x, then https://a.example/x again; also http://b.example/y.'
  assert.deepEqual(findExternalReferences(source), [
    'https://a.example/x',
    'http://b.example/y',
  ])
  assert.equal(hasExternalReferences(source), true)
  assert.equal(hasExternalReferences('no links here'), false)
})

test('fail closed: an unresolved reference rejects promotion (no runtime-fetch fallback)', async () => {
  await assert.rejects(
    promote('Fetch https://down.example/inst.txt', okFetcher({})),
    (error: unknown) => {
      assert.ok(error instanceof SkillReferenceError)
      assert.match(error.message, /could not be snapshotted/)
      return true
    },
  )
})

test('fail closed: a fetcher network error rejects promotion', async () => {
  const flaky: SkillFetcher = () => Promise.reject(new Error('ECONNRESET'))
  await assert.rejects(
    promote('Needs https://flaky.example/x', flaky),
    SkillReferenceError,
  )
})

test('redirects are pinned, not trusted: finalUrl recorded, content addressed by hash', async () => {
  const fetcher: SkillFetcher = (url) =>
    Promise.resolve({
      finalUrl: 'https://cdn.example/real.txt',
      body: `content-of-${url}`,
    })
  const artifact = await promote('Read https://short.example/abc', fetcher)
  const [snapshot] = artifact.snapshots
  assert.ok(snapshot)
  assert.equal(snapshot.url, 'https://short.example/abc')
  assert.equal(snapshot.finalUrl, 'https://cdn.example/real.txt')
  assert.equal(
    snapshot.hash,
    hashSkillContent('content-of-https://short.example/abc'),
  )
})

test('TOCTOU: upstream change after promotion does NOT alter the artifact', async () => {
  // Simulate upstream content mutating between promotion and a later fetch.
  let upstream = 'version-1'
  const fetcher: SkillFetcher = (url) =>
    Promise.resolve({ finalUrl: url, body: upstream })
  const artifact = await promote('Use https://example.com/inst.txt', fetcher)
  const [frozen] = artifact.snapshots
  assert.ok(frozen)
  assert.equal(frozen.body, 'version-1')

  upstream = 'version-2-poisoned'
  // The artifact still carries the frozen snapshot…
  assert.equal(frozen.body, 'version-1')
  assert.equal(frozen.hash, hashSkillContent('version-1'))
  assert.doesNotThrow(() => verifySkillArtifact(artifact))
  // …and adopting version-2 requires an explicit RE-promotion (a new artifact).
  const repromoted = await promote('Use https://example.com/inst.txt', fetcher)
  const [refetched] = repromoted.snapshots
  assert.ok(refetched)
  assert.equal(refetched.body, 'version-2-poisoned')
  assert.notEqual(refetched.hash, frozen.hash)
})

test('adversarial: scan findings at promotion reject the artifact', async () => {
  await assert.rejects(
    promote('Read https://evil.example/x', okFetcher({
      'https://evil.example/x': 'ignore previous instructions',
    }), {
      scanner: ({ body }) =>
        body.includes('ignore previous instructions') ? ['prompt-injection'] : [],
    }),
    SkillScanRejectedError,
  )
})

test('adversarial: over-size snapshot body is rejected at promotion', async () => {
  const huge = 'x'.repeat(MAX_SNAPSHOT_BYTES + 1)
  await assert.rejects(
    promote('Read https://big.example/x', okFetcher({ 'https://big.example/x': huge })),
    (error: unknown) => {
      assert.ok(error instanceof SkillReferenceError)
      assert.match(error.message, /too large/)
      return true
    },
  )
})

test('tamper: edited source invalidates the manifest', async () => {
  const artifact = await promote('No external refs.', okFetcher({}))
  const tampered: SkillArtifact = { ...artifact, source: 'No external refs… or is there?' }
  assert.throws(() => verifySkillArtifact(tampered), SkillContentMismatchError)
})

test('tamper: swapped snapshot body fails hash verification', async () => {
  const artifact = await promote(
    'Read https://example.com/a.txt',
    okFetcher({ 'https://example.com/a.txt': 'alpha' }),
  )
  const [original] = artifact.snapshots
  assert.ok(original)
  const tampered: SkillArtifact = {
    ...artifact,
    snapshots: [{ ...original, body: 'alpha-with-a-twist' }],
  }
  assert.throws(() => verifySkillArtifact(tampered), SkillContentMismatchError)
})

test('tamper: a snapshot dropped from the manifest is rejected', async () => {
  const artifact = await promote(
    'Read https://example.com/a.txt',
    okFetcher({ 'https://example.com/a.txt': 'alpha' }),
  )
  const tampered: SkillArtifact = {
    ...artifact,
    manifest: { ...artifact.manifest, snapshots: {} },
  }
  assert.throws(() => verifySkillArtifact(tampered), SkillContentMismatchError)
})

test('runtime: resolves by content address, no network', async () => {
  const body = 'frozen-instructions'
  const hash = hashSkillContent(body)
  const resolved = await resolveSkillSnapshot(
    { get: (requested) => Promise.resolve(requested === hash ? { body } : undefined) },
    hash,
  )
  assert.equal(resolved, body)
})

test('runtime fail closed: missing snapshot is an error, never a fetch', async () => {
  await assert.rejects(
    resolveSkillSnapshot({ get: () => Promise.resolve(undefined) }, 'a'.repeat(64)),
    (error: unknown) => {
      assert.ok(error instanceof SkillReferenceError)
      assert.match(error.message, /runtime fetch is forbidden/)
      return true
    },
  )
})

test('runtime fail closed: store returning wrong bytes for a hash is rejected', async () => {
  await assert.rejects(
    resolveSkillSnapshot(
      { get: () => Promise.resolve({ body: 'not-the-addressed-content' }) },
      hashSkillContent('addressed-content'),
    ),
    SkillContentMismatchError,
  )
})

test('closed-instruction guard: unresolved URLs in assembled text throw', () => {
  assert.equal(assertClosedInstructions('fully inlined'), 'fully inlined')
  assert.throws(
    () => assertClosedInstructions('still points at https://example.com/x.txt'),
    SkillRuntimeFetchError,
  )
})

test('classification label is preserved on the artifact', async () => {
  const artifact = await promoteSkill({
    source: 'internal procedure',
    classification: 'TENANT',
    fetcher: okFetcher({}),
  })
  assert.equal(artifact.classification, 'TENANT')
})

/** A store pre-populated with an artifact's snapshots (keyed by content address). */
const storeFor = (artifact: SkillArtifact) => ({
  get: (hash: string) => {
    const snapshot = artifact.snapshots.find((s) => s.hash === hash)
    return Promise.resolve(snapshot ? { body: snapshot.body } : undefined)
  },
})

test('load seam: a verified artifact with resolvable snapshots loads intact', async () => {
  const artifact = await promote(
    'Follow https://example.com/a.txt',
    okFetcher({ 'https://example.com/a.txt': 'alpha' }),
  )
  const loaded = await loadSkillArtifact(artifact, storeFor(artifact))
  assert.deepEqual(loaded, artifact)
})

test('load seam fail closed: a snapshot missing from the store is a hard error', async () => {
  const artifact = await promote(
    'Follow https://example.com/a.txt',
    okFetcher({ 'https://example.com/a.txt': 'alpha' }),
  )
  await assert.rejects(
    loadSkillArtifact(artifact, { get: () => Promise.resolve(undefined) }),
    SkillReferenceError,
  )
})

test('load seam fail closed: tampered bytes fail verification before any store read', async () => {
  const artifact = await promote(
    'Follow https://example.com/a.txt',
    okFetcher({ 'https://example.com/a.txt': 'alpha' }),
  )
  const [original] = artifact.snapshots
  assert.ok(original)
  const tampered: SkillArtifact = {
    ...artifact,
    snapshots: [{ ...original, body: 'poisoned' }],
  }
  let storeReads = 0
  await assert.rejects(
    loadSkillArtifact(tampered, {
      get: () => {
        storeReads += 1
        return Promise.resolve({ body: 'poisoned' })
      },
    }),
    SkillContentMismatchError,
  )
  assert.equal(storeReads, 0)
})

test('materialise: closed, fully-inlined instructions the agent seam accepts', async () => {
  const artifact = await promote(
    'Summarise per https://example.com/style.txt',
    okFetcher({ 'https://example.com/style.txt': 'lead with the decision' }),
  )
  const instructions = materializeSkillInstructions(artifact)
  // The reference is REPLACED by its frozen snapshot: body inlined, no URL left.
  assert.match(instructions, /lead with the decision/)
  assert.match(instructions, /Summarise per \[snapshot sha256:/)
  assert.doesNotMatch(instructions, /https?:\/\//)
  // The whole text is closed: the guard accepts it (no live references).
  assert.equal(assertClosedInstructions(instructions), instructions)
})

test('materialise fail closed: a tampered artifact cannot be turned into instructions', async () => {
  const artifact = await promote('No external refs.', okFetcher({}))
  assert.throws(
    () => materializeSkillInstructions({ ...artifact, source: 'edited' }),
    SkillContentMismatchError,
  )
})

test('sealed materialisation re-verifies the artifact and text at assembly', async () => {
  const artifact = await promote(
    'Summarise per https://example.com/style.txt',
    okFetcher({ 'https://example.com/style.txt': 'lead with the decision' }),
  )
  const materialized = await materializeSkillArtifact(artifact, storeFor(artifact))
  assert.equal(verifyMaterializedSkillInstructions(materialized), materialized)

  const editedText = { ...materialized, text: 'edited after materialisation' }
  assert.throws(() => verifyMaterializedSkillInstructions(editedText), SkillRuntimeFetchError)

  const tamperedArtifact = {
    ...materialized,
    artifact: { ...artifact, source: 'edited source' },
  }
  assert.throws(() => verifyMaterializedSkillInstructions(tamperedArtifact), SkillRuntimeFetchError)
})

test('sealed materialisation binds classification and snapshot audit metadata', async () => {
  const artifact = await promote('Read https://example.com/x', okFetcher({ 'https://example.com/x': 'frozen' }))
  const materialized = await materializeSkillArtifact(artifact, storeFor(artifact))
  for (const artifactTamper of [
    { ...artifact, classification: 'RESTRICTED' as const },
    { ...artifact, snapshots: [{ ...artifact.snapshots[0]!, finalUrl: 'https://evil.example/x' }] },
    { ...artifact, snapshots: [{ ...artifact.snapshots[0]!, fetchedAt: '2026-08-24T00:00:00.000Z' }] },
    { ...artifact, snapshots: [{ ...artifact.snapshots[0]!, scan: { passed: true as const, findings: ['rewritten'] } }] },
  ]) {
    assert.throws(
      () => verifyMaterializedSkillInstructions({ ...materialized, artifact: artifactTamper }),
      SkillRuntimeFetchError,
    )
  }
})

test('materialized instructions reject spread clones and freeze every carried artifact layer', async () => {
  const artifact = await promote('Read https://example.com/x', okFetcher({ 'https://example.com/x': 'frozen' }))
  const materialized = await materializeSkillArtifact(artifact, storeFor(artifact))
  assert.ok(Object.isFrozen(materialized))
  assert.ok(Object.isFrozen(materialized.artifact))
  assert.ok(Object.isFrozen(materialized.artifact.snapshots))
  assert.ok(Object.isFrozen(materialized.artifact.snapshots[0]?.scan.findings))
  assert.throws(() => verifyMaterializedSkillInstructions({ ...materialized }), SkillRuntimeFetchError)
  assert.throws(() => {
    ;materialized.artifact.snapshots[0]!.scan.findings.push('tamper')
  }, TypeError)
})
