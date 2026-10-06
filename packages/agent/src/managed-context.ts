import type { ContextBlock, ContextManifest, ContextSource } from './context-manifest.js'
import {
  admitContextBlock, ContextManifestError, hashContextContent, validateContextManifest,
} from './context-manifest.js'
import { fenceUntrusted } from './prompt-assembly.js'

/** The model selects complete groups or writes data. No role, hash or lineage input. */
export type ManagedContextSelection =
  | { type: 'retain'; id: string }
  | { type: 'note'; content: string }
  | { type: 'span'; sourceId: string; start: number; end: number }
export type ManagedContextEdit = { expectedRevision: number; blocks: ManagedContextSelection[] }
export type ManagedContextSourceText = { source: ContextSource; content: string }
export type ManagedContextEditInput = {
  manifest: ContextManifest
  edit: ManagedContextEdit
  /** Harness lineage of the invocation producing this edit, never model assertions. */
  invocationSources: ContextSource[]
  /** Already access-checked, immutable admitted versions, scoped by the product. */
  admittedTexts: ManagedContextSourceText[]
  /** Returned only after evidence writes commit and references resolve. */
  archivedBlockIds: ReadonlySet<string>
  maxNoteBytes: number
  maxBlocks: number
}

const sameSource = (a: ContextSource, b: ContextSource): boolean =>
  a.id === b.id && a.version === b.version && a.hash === b.hash

const requiredKeys = (value: object, expected: string[]): void => {
  if (Object.keys(value).some((key) => !expected.includes(key))) {
    throw new ContextManifestError('edit', 'Edit cannot assign authority, provenance or protocol fields')
  }
}

/** Pure proposal validation. The caller commits the returned view before acknowledging it. */
export const applyManagedContextEdit = (input: ManagedContextEditInput): ContextManifest => {
  const { manifest, edit } = input
  validateContextManifest(manifest)
  if (manifest.strategy !== 'agent_managed') throw new ContextManifestError('edit', 'Managed context is disabled')
  if (manifest.revision !== edit.expectedRevision) throw new ContextManifestError('revision', 'Stale view revision')
  requiredKeys(edit, ['expectedRevision', 'blocks'])
  if (!Number.isSafeInteger(input.maxBlocks) || input.maxBlocks < 1
    || !Number.isSafeInteger(input.maxNoteBytes) || input.maxNoteBytes < 1
    || edit.blocks.length > input.maxBlocks) {
    throw new ContextManifestError('edit', 'Working view exceeds the admitted edit limits')
  }
  const originals = new Map(manifest.blocks.map((block) => [block.id, block]))
  const retained = new Set<string>()
  const working: ContextBlock[] = []
  const revision = manifest.revision + 1
  for (const [index, selection] of edit.blocks.entries()) {
    if (selection.type === 'retain') {
      requiredKeys(selection, ['type', 'id'])
      const block = originals.get(selection.id)
      if (!block || retained.has(block.id) || block.retention === 'protected' || block.retention === 'archived') {
        throw new ContextManifestError('edit', 'Retain must name one distinct editable or required interaction group')
      }
      retained.add(block.id)
      working.push(structuredClone(block))
      continue
    }
    let content: string
    let sources: ContextSource[]
    if (selection.type === 'span') {
      requiredKeys(selection, ['type', 'sourceId', 'start', 'end'])
      const admitted = input.admittedTexts.find((text) => text.source.id === selection.sourceId)
      if (!admitted || !input.invocationSources.some((source) => sameSource(source, admitted.source))
        || admitted.source.hash !== hashContextContent(admitted.content)
        || !Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end)
        || selection.start < 0 || selection.end <= selection.start || selection.end > admitted.content.length) {
        throw new ContextManifestError('edit', 'Exact span must refer to an admitted immutable source')
      }
      // Offsets use UTF-16, matching JavaScript strings. Reject split surrogate pairs.
      const boundary = (offset: number): boolean => offset > 0 && offset < admitted.content.length
        && /[\uD800-\uDBFF]/.test(admitted.content[offset - 1]!)
        && /[\uDC00-\uDFFF]/.test(admitted.content[offset]!)
      if (boundary(selection.start) || boundary(selection.end)) {
        throw new ContextManifestError('edit', 'Source span splits a Unicode code point')
      }
      content = admitted.content.slice(selection.start, selection.end)
      sources = [structuredClone(admitted.source)]
    } else if (selection.type === 'note') {
      requiredKeys(selection, ['type', 'content'])
      content = selection.content
      sources = structuredClone(input.invocationSources)
    } else {
      throw new ContextManifestError('edit', 'Unknown working view operation')
    }
    if (!content || Buffer.byteLength(content, 'utf8') > input.maxNoteBytes || !sources.length) {
      throw new ContextManifestError('edit', 'Note requires bounded text and admitted invocation lineage')
    }
    working.push(admitContextBlock({
      id: `view:${revision}:${index}`, kind: 'working', trust: 'derived', retention: 'editable',
      scope: structuredClone(manifest.scope), sources,
      messages: [{ role: 'user', content: fenceUntrusted('working_context', content) }],
    }))
  }
  const protectedBlocks = manifest.blocks.filter((block) => block.retention === 'protected')
  for (const block of manifest.blocks) {
    if (block.retention === 'required' && !retained.has(block.id)) {
      throw new ContextManifestError('edit', `Unresolved interaction must remain: ${block.id}`)
    }
    if (block.retention === 'editable' && !retained.has(block.id)
      && (!block.evidenceRef || !input.archivedBlockIds.has(block.id))) {
      throw new ContextManifestError('edit', `Evidence has not committed before eviction: ${block.id}`)
    }
  }
  // Protected bytes/order are harness-owned. Bulk archives remain in the product store.
  const next: ContextManifest = { ...structuredClone(manifest), revision,
    blocks: [...structuredClone(protectedBlocks), ...working] }
  validateContextManifest(next)
  return next
}

export const inspectManagedContext = (manifest: ContextManifest): {
  revision: number; strategy: string; policyRevision: string;
  blocks: { id: string; kind: string; retention: string; bytes: number; evidenceRef?: string }[]
} => {
  validateContextManifest(manifest)
  return { revision: manifest.revision, strategy: manifest.strategy, policyRevision: manifest.policyRevision,
    blocks: manifest.blocks.map((block) => ({ id: block.id, kind: block.kind, retention: block.retention,
      bytes: Buffer.byteLength(JSON.stringify(block.messages), 'utf8'), evidenceRef: block.evidenceRef })) }
}
