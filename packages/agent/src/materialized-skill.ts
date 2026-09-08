import { z } from 'zod'

import {
  assertClosedInstructions,
  hashSkillArtifact,
  hashSkillContent,
  loadSkillArtifact,
  SkillContentMismatchError,
  SkillRuntimeFetchError,
  SkillArtifactSchema,
  verifySkillArtifact,
  type SkillArtifact,
  type SkillSnapshotStore,
} from './skill-artifact.js'

const materializedBrand: unique symbol = Symbol('materialized-skill-instructions')
const issuedMaterializedSkills = new WeakSet<object>()

/** A sealed, closed instruction value accepted at the explicit skill seam only. */
export type MaterializedSkillInstructions = {
  readonly [materializedBrand]: true
  readonly artifact: SkillArtifact
  readonly artifactHash: string
  readonly contentHash: string
  readonly text: string
}

const freezeSkillArtifact = (artifact: SkillArtifact): SkillArtifact => Object.freeze({
  source: artifact.source,
  classification: artifact.classification,
  sourceScan: Object.freeze({
    passed: artifact.sourceScan.passed,
    findings: Object.freeze([...artifact.sourceScan.findings]),
    ...(artifact.sourceScan.scanner ? { scanner: Object.freeze({ ...artifact.sourceScan.scanner }) } : {}),
  }),
  snapshots: Object.freeze(artifact.snapshots.map((snapshot) => Object.freeze({
    url: snapshot.url,
    finalUrl: snapshot.finalUrl,
    hash: snapshot.hash,
    body: snapshot.body,
    fetchedAt: snapshot.fetchedAt,
    scan: Object.freeze({
      passed: snapshot.scan.passed,
      findings: Object.freeze([...snapshot.scan.findings]),
      ...(snapshot.scan.scanner ? { scanner: Object.freeze({ ...snapshot.scan.scanner }) } : {}),
    }),
  }))),
  manifest: Object.freeze({
    version: artifact.manifest.version,
    sourceHash: artifact.manifest.sourceHash,
    references: Object.freeze(artifact.manifest.references.map((reference) => Object.freeze({ ...reference }))),
    seal: artifact.manifest.seal,
  }),
}) as SkillArtifact

/** Inline frozen instruction snapshots while preserving declared data/citation URLs. */
export const materializeSkillInstructions = (artifact: SkillArtifact): string => {
  const verified = verifySkillArtifact(artifact)
  const references = new Map(verified.manifest.references.map((reference) => [reference.url, reference]))
  const snapshots = new Map(verified.snapshots.map((snapshot) => [snapshot.url, snapshot]))
  const inline = (url: string, trail: readonly string[] = []): string => {
    if (trail.includes(url)) throw new SkillRuntimeFetchError('closed-skill violation: cyclic instruction reference')
    const snapshot = snapshots.get(url)
    if (!snapshot) throw new SkillRuntimeFetchError(`closed-skill violation: instruction snapshot missing: ${url}`)
    const inlined = [
      `[snapshot sha256:${snapshot.hash} — captured and scanned at promotion (${snapshot.fetchedAt}); the URL it replaces lives in the artifact manifest and is never revisited at runtime]`,
      snapshot.body.replace(/\bhttps?:\/\/[^\s"'<>)\]]+/gi, (candidate) => {
        const urlToken = candidate.replace(/[.,;:!?]+$/, '')
        return references.get(urlToken)?.role === 'instruction' ? inline(urlToken, [...trail, url]) : candidate
      }),
      `[end snapshot sha256:${snapshot.hash}]`,
    ].join('\n')
    return inlined
  }
  const instructions = verified.source.replace(/\bhttps?:\/\/[^\s"'<>)\]]+/gi, (candidate) => {
    const url = candidate.replace(/[.,;:!?]+$/, '')
    return references.get(url)?.role === 'instruction' ? inline(url) : candidate
  })
  return assertClosedInstructions(instructions, verified.manifest.references)
}

/** Load, close, and seal a promoted skill; runtime has no fetch path. */
export const materializeSkillArtifact = async (
  artifact: SkillArtifact,
  store: SkillSnapshotStore,
): Promise<MaterializedSkillInstructions> => {
  const canonicalArtifact = freezeSkillArtifact(await loadSkillArtifact(artifact, store))
  const text = materializeSkillInstructions(canonicalArtifact)
  const materialized = Object.freeze({
    [materializedBrand]: true as const,
    artifact: canonicalArtifact,
    artifactHash: hashSkillArtifact(canonicalArtifact),
    contentHash: hashSkillContent(text),
    text,
  })
  issuedMaterializedSkills.add(materialized)
  return materialized
}

/** Reverify an issued sealed value immediately before prompt assembly. */
export const verifyMaterializedSkillInstructions = (
  value: unknown,
): MaterializedSkillInstructions => {
  if (
    typeof value !== 'object' || value === null ||
    !issuedMaterializedSkills.has(value) || !Object.isFrozen(value) ||
    (value as { readonly [materializedBrand]?: unknown })[materializedBrand] !== true
  ) {
    throw new SkillRuntimeFetchError(
      'skillInstructions must be produced by materializeSkillArtifact (load + verify + materialise); raw strings and ad-hoc objects are not accepted',
    )
  }
  const parsed = z.object({
    artifact: SkillArtifactSchema,
    artifactHash: z.string().regex(/^[0-9a-f]{64}$/),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    text: z.string(),
  }).safeParse(value)
  if (!parsed.success) {
    throw new SkillRuntimeFetchError(
      'skillInstructions must be produced by materializeSkillArtifact (load + verify + materialise); raw strings and ad-hoc objects are not accepted',
    )
  }
  const { artifact, artifactHash, contentHash, text } = parsed.data
  const verifiedArtifact = verifySkillArtifact(artifact)
  if (hashSkillArtifact(verifiedArtifact) !== artifactHash) {
    throw new SkillContentMismatchError('materialized skill instructions do not match their artifact hash (tampered after materialisation)')
  }
  if (materializeSkillInstructions(verifiedArtifact) !== text) {
    throw new SkillContentMismatchError('materialized skill instructions do not match their verified artifact (tampered after materialisation)')
  }
  if (hashSkillContent(text) !== contentHash) {
    throw new SkillContentMismatchError('materialized skill instructions do not match their content hash (tampered after materialisation)')
  }
  assertClosedInstructions(text, verifiedArtifact.manifest.references)
  return value as MaterializedSkillInstructions
}
