import { createHash } from 'node:crypto'

import { z } from 'zod'

/** URLs are structural syntax here; their role is always supplied by the product. */
const EXTERNAL_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>)\]]+/gi

export const MAX_SKILL_SOURCE_BYTES = 512 * 1024
export const MAX_SNAPSHOT_BYTES = 512 * 1024
export const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024
/** Covers expanded instruction text too; frozen input bounds alone do not bound DAG expansion. */
export const MAX_MATERIALIZED_SKILL_BYTES = 4 * 1024 * 1024
export const MAX_SKILL_REFERENCES = 64
export const MAX_INSTRUCTION_REFERENCE_DEPTH = 8

export class SkillReferenceError extends Error {}
export class SkillContentMismatchError extends Error {}
export class SkillRuntimeFetchError extends Error {}
export class SkillScanRejectedError extends Error {}

export const hashSkillContent = (body: string): string =>
  createHash('sha256').update(body, 'utf8').digest('hex')

/** Finds URL tokens only. It does not decide whether a URL is an instruction. */
export const findExternalReferences = (source: string): readonly string[] => {
  const found = source.match(EXTERNAL_URL_PATTERN) ?? []
  return [...new Set(found.map((url) => url.replace(/[.,;:!?]+$/, '')))]
}

export const hasExternalReferences = (source: string): boolean =>
  findExternalReferences(source).length > 0

const ScanAuditSchema = z.object({
  passed: z.literal(true),
  findings: z.array(z.string()),
  scanner: z.object({ id: z.string().min(1), version: z.string().min(1).optional() }).optional(),
}).strict().refine((audit) => audit.findings.length === 0, {
  message: 'a passed scan cannot carry findings',
})
export type SkillScanAudit = z.infer<typeof ScanAuditSchema>

const ScannerResultSchema = z.object({
  findings: z.array(z.string()),
  scanner: z.object({ id: z.string().min(1), version: z.string().min(1).optional() }).optional(),
}).strict()
export type SkillScanner = (input: {
  kind: 'authored-source' | 'instruction-reference'
  body: string
  url?: string
  finalUrl?: string
}) => Promise<{ findings: readonly string[]; scanner?: { id: string; version?: string } }> | { findings: readonly string[]; scanner?: { id: string; version?: string } }

export const SkillReferenceDeclarationSchema = z.object({
  url: z.string().min(1),
  role: z.enum(['instruction', 'data', 'citation']),
}).strict()
export type SkillReferenceDeclaration = z.infer<typeof SkillReferenceDeclarationSchema>

export const SkillSnapshotSchema = z.object({
  url: z.string().min(1),
  finalUrl: z.string().min(1),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  body: z.string(),
  fetchedAt: z.string().min(1),
  scan: ScanAuditSchema,
}).strict()
export type SkillSnapshot = z.infer<typeof SkillSnapshotSchema>

const ManifestReferenceSchema = SkillReferenceDeclarationSchema.extend({
  snapshotHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict()

/** Version 2 is deliberately incompatible with unscanned legacy artifacts. */
export const SkillArtifactSchema = z.object({
  source: z.string(),
  classification: z.enum(['PUBLIC', 'LICENSED', 'TENANT', 'RESTRICTED']),
  sourceScan: ScanAuditSchema,
  snapshots: z.array(SkillSnapshotSchema).max(MAX_SKILL_REFERENCES),
  manifest: z.object({
    version: z.literal(2),
    sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
    references: z.array(ManifestReferenceSchema).max(MAX_SKILL_REFERENCES),
    seal: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict(),
}).strict()
export type SkillArtifact = z.infer<typeof SkillArtifactSchema>

export type SkillFetcher = (url: string) => Promise<{ finalUrl: string; body: string }>
export type SkillSnapshotStore = { get(hash: string): Promise<{ body: string } | undefined> }

export type PromoteSkillInput = {
  source: string
  classification: SkillArtifact['classification']
  /** Every URL in source or an instruction snapshot must be declared by the product. */
  references: readonly SkillReferenceDeclaration[]
  fetcher: SkillFetcher
  /** Product-injected model/security service. A missing, thrown, malformed or failed result rejects. */
  scanner: SkillScanner
  fetchedAt?: string
}

const byteLength = (value: string): number => Buffer.byteLength(value, 'utf8')

const referenceMap = (references: readonly SkillReferenceDeclaration[]): Map<string, SkillReferenceDeclaration> => {
  if (references.length > MAX_SKILL_REFERENCES) throw new SkillReferenceError('skill promotion failed: too many declared references')
  const parsed = references.map((reference) => SkillReferenceDeclarationSchema.parse(reference))
  const byUrl = new Map(parsed.map((reference) => [reference.url, reference]))
  if (byUrl.size !== parsed.length) throw new SkillReferenceError('skill promotion failed: duplicate reference declaration')
  return byUrl
}

const requireDeclared = (
  urls: readonly string[],
  references: ReadonlyMap<string, SkillReferenceDeclaration>,
  seen: Set<string>,
): void => {
  for (const url of urls) {
    if (!references.has(url)) throw new SkillReferenceError(`skill promotion failed: undeclared reference: ${url}`)
    seen.add(url)
  }
}

const scan = async (
  scanner: SkillScanner,
  input: Parameters<SkillScanner>[0],
): Promise<SkillScanAudit> => {
  let result: z.infer<typeof ScannerResultSchema>
  try {
    result = ScannerResultSchema.parse(await scanner(input))
  } catch (cause) {
    throw new SkillScanRejectedError('skill promotion failed: scanner did not complete', { cause })
  }
  if (result.findings.length > 0) {
    throw new SkillScanRejectedError(`skill promotion failed: scanner rejected ${input.kind}: ${result.findings.join('; ')}`)
  }
  return { passed: true, findings: [], ...(result.scanner ? { scanner: result.scanner } : {}) }
}

type Graph = Map<string, readonly string[]>

const assertAcyclicAndBounded = (graph: Graph): void => {
  const visiting = new Set<string>()
  const remainingDepth = new Map<string, number>()
  const visit = (url: string): number => {
    if (visiting.has(url)) throw new SkillReferenceError('skill promotion failed: cyclic instruction reference')
    const knownDepth = remainingDepth.get(url)
    if (knownDepth !== undefined) return knownDepth
    visiting.add(url)
    let depth = 1
    for (const child of graph.get(url) ?? []) depth = Math.max(depth, 1 + visit(child))
    visiting.delete(url)
    if (depth > MAX_INSTRUCTION_REFERENCE_DEPTH) throw new SkillReferenceError('skill promotion failed: instruction reference nesting is too deep')
    remainingDepth.set(url, depth)
    return depth
  }
  for (const url of graph.keys()) visit(url)
}

const canonicalSealInput = (artifact: Omit<SkillArtifact, 'manifest'> & { manifest: Omit<SkillArtifact['manifest'], 'seal'> }): string =>
  JSON.stringify({
    classification: artifact.classification,
    sourceScan: artifact.sourceScan,
    manifest: {
      version: artifact.manifest.version,
      sourceHash: artifact.manifest.sourceHash,
      references: [...artifact.manifest.references].sort((a, b) => a.url.localeCompare(b.url)),
    },
    snapshots: [...artifact.snapshots].sort((a, b) => a.url.localeCompare(b.url)).map((snapshot) => ({
      url: snapshot.url, finalUrl: snapshot.finalUrl, hash: snapshot.hash,
      fetchedAt: snapshot.fetchedAt, scan: snapshot.scan,
    })),
  })

/** The seal detects stored-artifact drift; it is not an authorization or scan-attestation authority. */
export const hashSkillArtifact = (artifact: SkillArtifact): string =>
  (() => {
    const { seal: _seal, ...manifest } = artifact.manifest
    return hashSkillContent(canonicalSealInput({ ...artifact, manifest }))
  })()

/**
 * Scan and freeze a promoted procedure. The product authorizes source/version and
 * supplies safe fetching separately; this library does not persist, schedule,
 * grant, or infer access from a declaration, classification, or scanner result.
 */
export const promoteSkill = async (input: PromoteSkillInput): Promise<SkillArtifact> => {
  if (byteLength(input.source) > MAX_SKILL_SOURCE_BYTES) throw new SkillReferenceError('skill promotion failed: source too large')
  const sourceScan = await scan(input.scanner, { kind: 'authored-source', body: input.source })
  const declarations = referenceMap(input.references)
  const seen = new Set<string>()
  const sourceUrls = findExternalReferences(input.source)
  requireDeclared(sourceUrls, declarations, seen)
  const fetchedAt = input.fetchedAt ?? new Date().toISOString()
  const snapshots: SkillSnapshot[] = []
  const queued = new Set(sourceUrls.filter((url) => declarations.get(url)?.role === 'instruction'))
  const graph: Graph = new Map()
  let totalBytes = byteLength(input.source)

  while (queued.size > 0) {
    const url = queued.values().next().value as string
    queued.delete(url)
    if (snapshots.some((snapshot) => snapshot.url === url)) continue
    let fetched: { finalUrl: string; body: string }
    try {
      fetched = await input.fetcher(url)
    } catch (cause) {
      throw new SkillReferenceError(`skill promotion failed: external reference could not be snapshotted: ${url}`, { cause })
    }
    const size = byteLength(fetched.body)
    if (size > MAX_SNAPSHOT_BYTES || totalBytes + size > MAX_ARTIFACT_BYTES) throw new SkillReferenceError(`skill promotion failed: snapshot too large: ${url}`)
    const snapshotScan = await scan(input.scanner, { kind: 'instruction-reference', url, finalUrl: fetched.finalUrl, body: fetched.body })
    const nestedUrls = findExternalReferences(fetched.body)
    requireDeclared(nestedUrls, declarations, seen)
    const children = nestedUrls.filter((nested) => declarations.get(nested)?.role === 'instruction')
    graph.set(url, children)
    for (const child of children) queued.add(child)
    totalBytes += size
    snapshots.push({ url, finalUrl: fetched.finalUrl, hash: hashSkillContent(fetched.body), body: fetched.body, fetchedAt, scan: snapshotScan })
  }

  if (seen.size !== declarations.size) throw new SkillReferenceError('skill promotion failed: declared reference is not present in the closed source graph')
  assertAcyclicAndBounded(graph)
  const references = [...declarations.values()].sort((a, b) => a.url.localeCompare(b.url)).map((reference) => ({
    ...reference,
    ...(reference.role === 'instruction' ? { snapshotHash: snapshots.find((snapshot) => snapshot.url === reference.url)?.hash } : {}),
  }))
  if (references.some((reference) => reference.role === 'instruction' && !reference.snapshotHash)) throw new SkillReferenceError('skill promotion failed: instruction reference was not snapshotted')
  const unsigned = {
    source: input.source, classification: input.classification, sourceScan, snapshots,
    manifest: { version: 2 as const, sourceHash: hashSkillContent(input.source), references },
  }
  return SkillArtifactSchema.parse({ ...unsigned, manifest: { ...unsigned.manifest, seal: hashSkillContent(canonicalSealInput(unsigned)) } })
}

const artifactReferenceMap = (artifact: SkillArtifact): Map<string, z.infer<typeof ManifestReferenceSchema>> => {
  if (artifact.manifest.references.length > MAX_SKILL_REFERENCES) throw new SkillContentMismatchError('skill artifact has too many reference declarations')
  const map = new Map(artifact.manifest.references.map((reference) => [reference.url, reference]))
  if (map.size !== artifact.manifest.references.length) throw new SkillContentMismatchError('skill artifact has duplicate reference declarations')
  return map
}

/** Verifies v2 scan evidence, role declarations, source/snapshot hashes, closure and seal. */
export const verifySkillArtifact = (artifact: SkillArtifact): SkillArtifact => {
  const parsed = SkillArtifactSchema.parse(artifact)
  if (byteLength(parsed.source) > MAX_SKILL_SOURCE_BYTES) throw new SkillContentMismatchError('skill artifact source exceeds its byte budget')
  if (hashSkillContent(parsed.source) !== parsed.manifest.sourceHash) throw new SkillContentMismatchError('skill artifact source does not match its manifest hash')
  const references = artifactReferenceMap(parsed)
  const used = new Set<string>()
  requireDeclared(findExternalReferences(parsed.source), references, used)
  const snapshots = new Map(parsed.snapshots.map((snapshot) => [snapshot.url, snapshot]))
  if (snapshots.size !== parsed.snapshots.length) throw new SkillContentMismatchError('skill artifact has duplicate snapshots')
  let totalBytes = byteLength(parsed.source)
  const graph: Graph = new Map()
  for (const snapshot of parsed.snapshots) {
    if (byteLength(snapshot.body) > MAX_SNAPSHOT_BYTES || (totalBytes += byteLength(snapshot.body)) > MAX_ARTIFACT_BYTES) throw new SkillContentMismatchError('skill artifact exceeds its byte budget')
    const reference = references.get(snapshot.url)
    if (!reference || reference.role !== 'instruction' || reference.snapshotHash !== snapshot.hash) throw new SkillContentMismatchError(`skill artifact snapshot is not bound to an instruction reference: ${snapshot.url}`)
    if (hashSkillContent(snapshot.body) !== snapshot.hash) throw new SkillContentMismatchError(`skill artifact snapshot body does not match its content address: ${snapshot.url}`)
    const nested = findExternalReferences(snapshot.body)
    requireDeclared(nested, references, used)
    graph.set(snapshot.url, nested.filter((url) => references.get(url)?.role === 'instruction'))
  }
  for (const reference of references.values()) {
    const hasSnapshot = snapshots.has(reference.url)
    if (!used.has(reference.url) || (reference.role === 'instruction') !== hasSnapshot || (reference.role !== 'instruction' && reference.snapshotHash !== undefined)) throw new SkillContentMismatchError(`skill artifact reference binding is incomplete: ${reference.url}`)
  }
  assertAcyclicAndBounded(graph)
  if (hashSkillArtifact(parsed) !== parsed.manifest.seal) throw new SkillContentMismatchError('skill artifact seal does not match its immutable manifest')
  return parsed
}

export const resolveSkillSnapshot = async (store: SkillSnapshotStore, hash: string): Promise<string> => {
  const entry = await store.get(hash)
  if (!entry) throw new SkillReferenceError(`skill snapshot unavailable and runtime fetch is forbidden: ${hash}`)
  if (hashSkillContent(entry.body) !== hash) throw new SkillContentMismatchError(`skill snapshot bytes do not match their content address: ${hash}`)
  return entry.body
}

/** Runtime loads only instruction snapshots from a content-addressed store; data/citation references are never fetched. */
export const loadSkillArtifact = async (artifact: SkillArtifact, store: SkillSnapshotStore): Promise<SkillArtifact> => {
  const verified = verifySkillArtifact(artifact)
  for (const snapshot of verified.snapshots) await resolveSkillSnapshot(store, snapshot.hash)
  return verified
}

/** Rejects only unmaterialized instruction references. Declared data/citation URLs remain valid text. */
export const assertClosedInstructions = (instructions: string, references: readonly { url: string; role: string }[]): string => {
  const instructionUrls = new Set(references.filter((reference) => reference.role === 'instruction').map((reference) => reference.url))
  const unresolved = findExternalReferences(instructions).filter((url) => instructionUrls.has(url))
  if (unresolved.length > 0) throw new SkillRuntimeFetchError(`closed-skill violation: unresolved instruction references: ${unresolved.join(', ')}`)
  return instructions
}

export {
  materializeSkillArtifact,
  materializeSkillInstructions,
  verifyMaterializedSkillInstructions,
  type MaterializedSkillInstructions,
} from './materialized-skill.js'
