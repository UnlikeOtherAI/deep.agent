import { createHash } from 'node:crypto'

import { z } from 'zod'

/**
 * The CLOSED-SKILL artifact rule (docs/self-improving.md §Loop 2; the upstream
 * requirement filed from DeepSignal's agent-design findings §3.7):
 *
 * A **promoted skill is an immutable, closed artifact**. It may never fetch
 * instruction content from an external URL at runtime. Every external
 * reference in the skill's source is fetched and snapshotted **at promotion**,
 * scanned, content-addressed (SHA-256), and embedded in the artifact. If the
 * upstream content changes, the skill keeps running from the frozen snapshot —
 * it does NOT silently pick up the new content. Adopting changed upstream
 * content requires an explicit **re-promotion** (a new snapshot + re-scan),
 * never a runtime refresh.
 *
 * Why fail closed: a runtime fetch is a time-of-check/time-of-use hole — the
 * content scanned at approval time is not necessarily the content executed
 * later (upstream edit, DNS rebinding, MITM, redirect swap). Content-addressed
 * snapshots close it: runtime resolves bytes only by the hash recorded at
 * promotion, and any mismatch, gap, or unresolved reference is a hard error,
 * not a fetch.
 *
 * This module is the reusable promotion/runtime SEAM — and the ONLY public
 * closed-artifact API in this package. This repo deliberately has no skill
 * registry, skill scheduler, or promotion pipeline: skills are promoted from
 * a product's procedural memory and stored in the product's persistence, so
 * both live in the consuming product (docs/self-improving.md §Loop 2). Rather
 * than invent a parallel registry here, the contract is enforced where it can
 * actually be bypassed:
 *
 *  1. Promotion — the product calls {@link promoteSkill}, supplying a
 *     {@link SkillFetcher} (their HTTP layer); snapshots persist via the
 *     product's {@link SkillSnapshotStore}.
 *  2. Load — the product loads a stored artifact ONLY through
 *     {@link loadSkillArtifact}: manifest verification ({@link verifySkillArtifact})
 *     + snapshot resolution BY CONTENT ADDRESS ({@link resolveSkillSnapshot},
 *     no fetcher) + materialisation of fully-inlined, closed instructions
 *     ({@link materializeSkillInstructions}).
 *  3. Run — a skill's instructions enter an agent ONLY as a
 *     {@link MaterializedSkillInstructions} value (the optional
 *     `skillInstructions` input at `createAgent`/`assemble`). That opaque,
 *     structured value is producible ONLY by
 *     {@link materializeSkillArtifact} (verify + inline + seal); a raw
 *     string cannot satisfy the type or its runtime brand, and the value
 *     re-verifies its carried artifact/content hashes at assembly. Generic
 *     prompt fields (`systemPrompt`, `RunInput.objective`) are ordinary
 *     product/user text and are NOT guarded — a URL there is legitimate
 *     (a task can be "fetch this URL"); it is not a promoted-skill
 *     instruction seam.
 */

/** Scheme pattern used to detect external references in skill source. */
const EXTERNAL_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>)\]]+/gi

/** Upper bound on a single snapshot body, so a hostile endpoint cannot blow up memory. */
export const MAX_SNAPSHOT_BYTES = 512 * 1024

/** A skill's source contained an external reference (or one could not be resolved). */
export class SkillReferenceError extends Error {}

/** A snapshot's bytes did not match its recorded content address (tamper/corruption). */
export class SkillContentMismatchError extends Error {}

/** An attempt to fetch instruction content at runtime — always a violation. */
export class SkillRuntimeFetchError extends Error {}

/** Error raised when a promoted snapshot fails the content scan. */
export class SkillScanRejectedError extends Error {}

/** Content-address of a body: the artifact records this, runtime verifies against it. */
export const hashSkillContent = (body: string): string =>
  createHash('sha256').update(body, 'utf8').digest('hex')

/** Stable hash of the verified artifact manifest, rechecked at prompt assembly. */
export const hashSkillArtifact = (artifact: SkillArtifact): string => {
  // This seal binds policy and audit metadata too: classifying an immutable
  // artifact differently, or rewriting redirect/scan/timestamp evidence,
  // must be as detectable as editing its source bytes.
  const canonical = JSON.stringify({
    classification: artifact.classification,
    manifest: {
      sourceHash: artifact.manifest.sourceHash,
      snapshots: Object.fromEntries(Object.entries(artifact.manifest.snapshots).sort(([a], [b]) => a.localeCompare(b))),
    },
    snapshots: [...artifact.snapshots]
      .sort((a, b) => a.url.localeCompare(b.url))
      .map((snapshot) => ({
        url: snapshot.url,
        finalUrl: snapshot.finalUrl,
        hash: snapshot.hash,
        fetchedAt: snapshot.fetchedAt,
        scan: { passed: snapshot.scan.passed, findings: [...snapshot.scan.findings] },
      })),
  })
  return hashSkillContent(canonical)
}

/** Every external http(s) URL referenced in the skill source (deduped, order-preserved). */
export const findExternalReferences = (source: string): readonly string[] => {
  const found = source.match(EXTERNAL_URL_PATTERN) ?? []
  return [...new Set(found.map((url) => url.replace(/[.,;:!?]+$/, '')))]
}

/** True when the skill source references any external URL (and is therefore NOT closed). */
export const hasExternalReferences = (source: string): boolean =>
  findExternalReferences(source).length > 0

/** A fetched, content-addressed snapshot of one external reference. */
export const SkillSnapshotSchema = z.object({
  /** The original URL as it appeared in the source (never followed again at runtime). */
  url: z.string().min(1),
  /** The URL the content was actually read from after redirects — recorded for audit. */
  finalUrl: z.string().min(1),
  /** SHA-256 of `body` — the address the runtime resolves by. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The frozen bytes. The artifact carries content, not a pointer. */
  body: z.string(),
  /** When the snapshot was taken (ISO-8601). */
  fetchedAt: z.string().min(1),
  /** Scanner verdict — a snapshot that failed scan must never enter an artifact. */
  scan: z.object({
    passed: z.literal(true),
    findings: z.array(z.string()).default([]),
  }),
})
export type SkillSnapshot = z.infer<typeof SkillSnapshotSchema>

/**
 * A promoted skill: a closed, immutable artifact. `manifest` binds the
 * content-addresses of the frozen `source` and every `snapshot`, so the stored
 * record is tamper-evident: any byte change anywhere invalidates the manifest
 * and the artifact fails closed at load.
 */
export const SkillArtifactSchema = z.object({
  /** The skill's instruction content with all external content inlined. */
  source: z.string(),
  /** The classification wall label (docs/identity-and-data-separation.md). */
  classification: z.enum(['PUBLIC', 'LICENSED', 'TENANT', 'RESTRICTED']),
  /** Every external reference, snapshotted at promotion. */
  snapshots: z.array(SkillSnapshotSchema),
  /** Content-addresses binding this artifact: `{ source, snapshots: url→hash }`. */
  manifest: z.object({
    sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
    snapshots: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
  }),
})
export type SkillArtifact = z.infer<typeof SkillArtifactSchema>

/** The promotion seam: how the core fetches an external reference, exactly once. */
export type SkillFetcher = (url: string) => Promise<{
  /** The URL actually read after any redirects; recorded, never trusted blindly. */
  finalUrl: string
  body: string
}>

/** The promotion-time content scanner. Returning findings (or throwing) rejects promotion. */
export type SkillScanner = (input: {
  url: string
  finalUrl: string
  body: string
}) => readonly string[] | Promise<readonly string[]>

/** Persistence for snapshots, supplied by the product; the runtime reads, never fetches. */
export type SkillSnapshotStore = {
  get(hash: string): Promise<{ body: string } | undefined>
}

/** How promotion handles a reference the fetcher cannot resolve. */
export type UnresolvedReferencePolicy = 'reject'

export type PromoteSkillInput = {
  /** Raw skill source as authored — may contain external references. */
  source: string
  /** Classification wall label for the artifact (taint floor of its inputs). */
  classification: SkillArtifact['classification']
  fetcher: SkillFetcher
  scanner?: SkillScanner
  /** Snapshot time; injectable for deterministic tests. Defaults to now. */
  fetchedAt?: string
}

/**
 * Promotion seam: turn authored source into a closed artifact.
 *
 * Every external reference is fetched ONCE, scanned, content-addressed and
 * embedded. Fail closed: an unresolvable reference, an over-size body, a scan
 * finding, or a redirect chain that ends nowhere all REJECT promotion — there
 * is no "leave the URL in and fetch it later" path, because that path is the
 * TOCTOU hole this module exists to close.
 *
 * Redirects are followed by the product's fetcher but the outcome is pinned:
 * the artifact records both the authored URL and the `finalUrl`, and the
 * snapshot is addressed by content hash — a later redirect swap changes
 * nothing at runtime because runtime never visits the URL.
 */
export const promoteSkill = async (
  input: PromoteSkillInput,
): Promise<SkillArtifact> => {
  const fetchedAt = input.fetchedAt ?? new Date().toISOString()
  const references = findExternalReferences(input.source)
  const snapshots: SkillSnapshot[] = []

  for (const url of references) {
    let fetched: { finalUrl: string; body: string }
    try {
      fetched = await input.fetcher(url)
    } catch (cause) {
      // Fail closed: an unresolved reference can never become a runtime fetch.
      throw new SkillReferenceError(
        `skill promotion failed: external reference could not be snapshotted: ${url}`,
        { cause },
      )
    }
    if (Buffer.byteLength(fetched.body, 'utf8') > MAX_SNAPSHOT_BYTES) {
      throw new SkillReferenceError(
        `skill promotion failed: snapshot too large (${url})`,
      )
    }
    const findings = (await input.scanner?.({
      url,
      finalUrl: fetched.finalUrl,
      body: fetched.body,
    })) ?? []
    if (findings.length > 0) {
      throw new SkillScanRejectedError(
        `skill promotion failed: snapshot rejected by scan (${url}): ${findings.join('; ')}`,
      )
    }
    snapshots.push({
      url,
      finalUrl: fetched.finalUrl,
      hash: hashSkillContent(fetched.body),
      body: fetched.body,
      fetchedAt,
      scan: { passed: true, findings: [] },
    })
  }

  return SkillArtifactSchema.parse({
    source: input.source,
    classification: input.classification,
    snapshots,
    manifest: {
      sourceHash: hashSkillContent(input.source),
      snapshots: Object.fromEntries(snapshots.map((s) => [s.url, s.hash])),
    },
  })
}

/**
 * Verify a stored artifact against its manifest (tamper-evidence). Any drift —
 * edited source, swapped snapshot body, added/removed reference — fails closed.
 */
export const verifySkillArtifact = (artifact: SkillArtifact): SkillArtifact => {
  const parsed = SkillArtifactSchema.parse(artifact)
  if (hashSkillContent(parsed.source) !== parsed.manifest.sourceHash) {
    throw new SkillContentMismatchError(
      'skill artifact source does not match its manifest hash',
    )
  }
  const manifestUrls = Object.keys(parsed.manifest.snapshots)
  if (manifestUrls.length !== parsed.snapshots.length) {
    throw new SkillContentMismatchError(
      'skill artifact snapshot set does not match its manifest',
    )
  }
  for (const snapshot of parsed.snapshots) {
    const manifestHash = parsed.manifest.snapshots[snapshot.url]
    if (manifestHash === undefined || manifestHash !== snapshot.hash) {
      throw new SkillContentMismatchError(
        `skill artifact snapshot not bound by manifest: ${snapshot.url}`,
      )
    }
    if (hashSkillContent(snapshot.body) !== snapshot.hash) {
      throw new SkillContentMismatchError(
        `skill artifact snapshot body does not match its content address: ${snapshot.url}`,
      )
    }
  }
  return parsed
}

/**
 * Runtime seam: resolve one snapshot body from the store BY CONTENT ADDRESS.
 *
 * There is deliberately no fetcher parameter: runtime has no network path.
 * The store is keyed by the hash recorded at promotion; a missing entry or a
 * body that does not hash back to the requested address is a hard error
 * (fail closed) — never a fetch, never a silent skip.
 */
export const resolveSkillSnapshot = async (
  store: SkillSnapshotStore,
  hash: string,
): Promise<string> => {
  const entry = await store.get(hash)
  if (!entry) {
    throw new SkillReferenceError(
      `skill snapshot unavailable and runtime fetch is forbidden: ${hash}`,
    )
  }
  if (hashSkillContent(entry.body) !== hash) {
    throw new SkillContentMismatchError(
      `skill snapshot bytes do not match their content address: ${hash}`,
    )
  }
  return entry.body
}

/**
 * Materialise a verified artifact into closed, fully-inlined instruction text:
 * every external reference in the source is REPLACED by its frozen snapshot,
 * delimited and labelled by content address — the hash, not the network, is
 * the source of truth. The authored URL and finalUrl stay in the artifact's
 * structured snapshots for audit; the instruction text carries no live
 * reference, so the result is closed by construction. A source reference
 * with no bound snapshot (tampering that survived nothing else) leaves a URL
 * behind and is rejected here — fail closed, as always.
 */
export const materializeSkillInstructions = (
  artifact: SkillArtifact,
): string => {
  const verified = verifySkillArtifact(artifact)
  let instructions = verified.source
  for (const snapshot of verified.snapshots) {
    const inlined = [
      `[snapshot sha256:${snapshot.hash} — captured and scanned at promotion (${snapshot.fetchedAt}); the URL it replaces lives in the artifact manifest and is never revisited at runtime]`,
      snapshot.body,
      `[end snapshot sha256:${snapshot.hash}]`,
    ].join('\n')
    instructions = instructions.split(snapshot.url).join(inlined)
  }
  return assertClosedInstructions(instructions)
}

/**
 * An opaque, sealed, closed skill-instruction value — the ONLY shape the
 * `createAgent`/`assemble` `skillInstructions` seam accepts. It is
 * producible exclusively by {@link materializeSkillArtifact}: the private
 * brand field is not exported, so a raw string (or an object literal) can
 * satisfy neither the compile-time type nor the runtime brand check.
 *
 * The value carries its own integrity hashes — the source hash of the
 * artifact it was materialised from and the hash of the materialised text —
 * so assembly RE-VERIFIES the payload before inserting it: a value whose
 * text was edited after materialisation (or that embeds an external
 * reference) is rejected at the seam.
 */
const materializedBrand: unique symbol = Symbol('materialized-skill-instructions')
const issuedMaterializedSkills = new WeakSet<object>()
export type MaterializedSkillInstructions = {
  readonly [materializedBrand]: true
  /** The verified source/snapshot artifact, retained solely for assembly re-verification. */
  readonly artifact: SkillArtifact
  /** SHA-256 of the artifact's canonical manifest binding. */
  readonly artifactHash: string
  /** SHA-256 of `text` — re-checked at assembly (tamper-evidence). */
  readonly contentHash: string
  /** The closed, fully-inlined instruction text. */
  readonly text: string
}

const freezeSkillArtifact = (artifact: SkillArtifact): SkillArtifact => Object.freeze({
  source: artifact.source,
  classification: artifact.classification,
  snapshots: Object.freeze(artifact.snapshots.map((snapshot) => Object.freeze({
    url: snapshot.url,
    finalUrl: snapshot.finalUrl,
    hash: snapshot.hash,
    body: snapshot.body,
    fetchedAt: snapshot.fetchedAt,
    scan: Object.freeze({ passed: snapshot.scan.passed, findings: Object.freeze([...snapshot.scan.findings]) }),
  }))),
  manifest: Object.freeze({
    sourceHash: artifact.manifest.sourceHash,
    snapshots: Object.freeze(Object.fromEntries(Object.entries(artifact.manifest.snapshots))),
  }),
}) as SkillArtifact

/**
 * Load + verify + materialise in one step, then SEAL the result: verify the
 * artifact's manifest, resolve every snapshot by content address (never a
 * fetch), inline them, and wrap the closed text in a branded
 * {@link MaterializedSkillInstructions} carrying both content-addresses.
 * This is the only producer of that type; products pass the result to
 * `createAgent({ skillInstructions })` (or `assemble`) and nothing else can
 * reach that seam.
 */
export const materializeSkillArtifact = async (
  artifact: SkillArtifact,
  store: SkillSnapshotStore,
): Promise<MaterializedSkillInstructions> => {
  const loaded = await loadSkillArtifact(artifact, store)
  const canonicalArtifact = freezeSkillArtifact(loaded)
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

/**
 * Runtime check at the assembly seam: accept only a genuine
 * {@link MaterializedSkillInstructions} — branded (so a raw string or plain
 * object literal fails), hash-bound (re-verify the carried content hash
 * against the text), and closed (no surviving external reference). Any drift
 * is a hard error, never a fetch.
 */
export const verifyMaterializedSkillInstructions = (
  value: unknown,
): MaterializedSkillInstructions => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !issuedMaterializedSkills.has(value) ||
    !Object.isFrozen(value) ||
    (value as { readonly [materializedBrand]?: unknown })[materializedBrand] !== true
  ) {
    throw new SkillRuntimeFetchError(
      'skillInstructions must be produced by materializeSkillArtifact (load + verify + materialise); raw strings and ad-hoc objects are not accepted',
    )
  }
  const parsed = z
    .object({
      artifact: SkillArtifactSchema,
      artifactHash: z.string().regex(/^[0-9a-f]{64}$/),
      contentHash: z.string().regex(/^[0-9a-f]{64}$/),
      text: z.string(),
    })
    .safeParse(value)
  if (!parsed.success) {
    throw new SkillRuntimeFetchError(
      'skillInstructions must be produced by materializeSkillArtifact (load + verify + materialise); raw strings and ad-hoc objects are not accepted',
    )
  }
  const { artifact, artifactHash, contentHash, text } = parsed.data
  const verifiedArtifact = verifySkillArtifact(artifact)
  if (hashSkillArtifact(verifiedArtifact) !== artifactHash) {
    throw new SkillContentMismatchError(
      'materialized skill instructions do not match their artifact hash (tampered after materialisation)',
    )
  }
  const rematerialized = materializeSkillInstructions(verifiedArtifact)
  if (rematerialized !== text) {
    throw new SkillContentMismatchError(
      'materialized skill instructions do not match their verified artifact (tampered after materialisation)',
    )
  }
  if (hashSkillContent(text) !== contentHash) {
    throw new SkillContentMismatchError(
      'materialized skill instructions do not match their content hash (tampered after materialisation)',
    )
  }
  if (hasExternalReferences(text)) {
    throw new SkillRuntimeFetchError(
      'materialized skill instructions still reference an external URL — closed artifacts never do',
    )
  }
  return value as MaterializedSkillInstructions
}

/**
 * The runtime load seam for a stored artifact. Fail closed at every step:
 * manifest verification (tamper-evidence), then every manifest-bound snapshot
 * resolved BY CONTENT ADDRESS from the store — a missing entry or a hash
 * mismatch is a hard error, never a fetch. A reference recorded in the
 * manifest but absent from the artifact's snapshot set fails verification
 * before any resolution, so the result is always a complete, verified,
 * self-contained artifact.
 */
export const loadSkillArtifact = async (
  artifact: SkillArtifact,
  store: SkillSnapshotStore,
): Promise<SkillArtifact> => {
  const verified = verifySkillArtifact(artifact)
  for (const snapshot of verified.snapshots) {
    await resolveSkillSnapshot(store, snapshot.hash)
  }
  return verified
}

/**
 * The internal closed-text check: rejects instruction text that still
 * references an external http(s) URL. Applied ONLY inside this module
 * (materialisation) and by {@link verifyMaterializedSkillInstructions} — it
 * is deliberately NOT applied to generic prompt fields (`systemPrompt`,
 * `RunInput.objective`): those are ordinary product/user inputs where a URL
 * is legitimate (a task can be "summarise https://…"), not a promoted-skill
 * instruction seam.
 */
export const assertClosedInstructions = (instructions: string): string => {
  const references = findExternalReferences(instructions)
  if (references.length > 0) {
    throw new SkillRuntimeFetchError(
      `closed-skill violation: instruction content still references external URLs: ${references.join(', ')}`,
    )
  }
  return instructions
}
