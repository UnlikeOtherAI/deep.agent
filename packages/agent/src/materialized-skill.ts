import { z } from 'zod'

import {
  assertClosedInstructions,
  hashSkillArtifact,
  hashSkillContent,
  loadSkillArtifact,
  MAX_MATERIALIZED_SKILL_BYTES,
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

const URL_CANDIDATE_PATTERN = /\bhttps?:\/\/[^\s"'<>)\]]+/gi
const TRAILING_URL_PUNCTUATION = /[.,;:!?]+$/

/** Inline frozen instruction snapshots while preserving declared data/citation URLs. */
export const materializeSkillInstructions = (artifact: SkillArtifact): string => {
  const verified = verifySkillArtifact(artifact)
  const references = new Map(verified.manifest.references.map((reference) => [reference.url, reference]))
  const snapshots = new Map(verified.snapshots.map((snapshot) => [snapshot.url, snapshot]))
  const chunks: string[] = []
  let usedBytes = 0
  const append = (value: string): void => {
    const nextBytes = Buffer.byteLength(value, 'utf8')
    if (usedBytes + nextBytes > MAX_MATERIALIZED_SKILL_BYTES) {
      throw new SkillRuntimeFetchError('closed-skill violation: materialized instructions exceed their byte budget')
    }
    usedBytes += nextBytes
    chunks.push(value)
  }
  const inline = (url: string, trail: readonly string[] = []): string => {
    if (trail.includes(url)) throw new SkillRuntimeFetchError('closed-skill violation: cyclic instruction reference')
    const snapshot = snapshots.get(url)
    if (!snapshot) throw new SkillRuntimeFetchError(`closed-skill violation: instruction snapshot missing: ${url}`)
    append(`[snapshot sha256:${snapshot.hash} — captured and scanned at promotion (${snapshot.fetchedAt}); the URL it replaces lives in the artifact manifest and is never revisited at runtime]\n`)
    inlineText(snapshot.body, [...trail, url])
    append(`\n[end snapshot sha256:${snapshot.hash}]`)
    return ''
  }
  const inlineText = (text: string, trail: readonly string[]): void => {
    let cursor = 0
    const urlPattern = new RegExp(URL_CANDIDATE_PATTERN)
    for (let match = urlPattern.exec(text); match !== null; match = urlPattern.exec(text)) {
      append(text.slice(cursor, match.index))
      const candidate = match[0]
      const url = candidate.replace(TRAILING_URL_PUNCTUATION, '')
      const suffix = candidate.slice(url.length)
      if (references.get(url)?.role === 'instruction') {
        inline(url, trail)
        if (suffix) append(suffix)
      } else append(candidate)
      cursor = match.index + candidate.length
    }
    append(text.slice(cursor))
  }
  inlineText(verified.source, [])
  const instructions = chunks.join('')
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
