import { createHash } from 'node:crypto'

import type { ProviderMessage } from './model.js'
import { estimateMessagesTokens } from './context-management.js'
import { hashJsonValue } from './tool-util.js'

export type ContextStrategy = 'standard' | 'agent_managed'
export type ContextBlockKind =
  | 'instructions' | 'directory' | 'assignment' | 'amendment'
  | 'authority' | 'request' | 'working' | 'exchange' | 'evidence'
export type ContextTrust = 'platform' | 'user' | 'source' | 'derived'
export type ContextRetention = 'protected' | 'required' | 'editable' | 'archived'
export type ContextSource = {
  id: string
  version: string
  hash: string
}
export type ContextScope = { principal: string; team: string; work: string }

/** Product-admitted bytes. A source is not a grant; consumers recheck access. */
export type ContextBlock = {
  id: string
  kind: ContextBlockKind
  trust: ContextTrust
  retention: ContextRetention
  scope: ContextScope
  sources: ContextSource[]
  messages: ProviderMessage[]
  hash: string
  /** Evidence persisted before a group may leave the working view. */
  evidenceRef?: string
}

export type ContextManifest = {
  version: 1
  revision: number
  strategy: ContextStrategy
  policyRevision: string
  scope: ContextScope
  blocks: ContextBlock[]
  protectedHash: string
}

export class ContextManifestError extends Error {
  constructor(readonly code: 'integrity' | 'capacity' | 'revoked' | 'revision' | 'edit', message: string) {
    super(message)
    this.name = 'ContextManifestError'
  }
}

export const hashContextContent = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex')

const PROTECTED_KINDS: readonly ContextBlockKind[] =
  ['instructions', 'directory', 'assignment', 'amendment', 'authority', 'request']

const sameScope = (a: ContextScope, b: ContextScope): boolean =>
  a.principal === b.principal && a.team === b.team && a.work === b.work

export const protectedContextHash = (blocks: readonly ContextBlock[]): string =>
  hashJsonValue(blocks.filter((block) => block.retention === 'protected'))

/** A call batch and all its results are one indivisible exchange. */
export const validateContextProtocol = (messages: readonly ProviderMessage[]): void => {
  const pending = new Set<string>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!pending.delete(message.toolCallId)) {
        throw new ContextManifestError('integrity', 'Orphaned or duplicate tool result')
      }
      continue
    }
    if (pending.size) throw new ContextManifestError('integrity', 'Unsettled tool batch')
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        if (seen.has(call.toolCallId)) throw new ContextManifestError('integrity', 'Duplicate tool call id')
        seen.add(call.toolCallId)
        pending.add(call.toolCallId)
      }
    }
  }
  if (pending.size) throw new ContextManifestError('integrity', 'Missing tool result')
}

export const admitContextBlock = (input: Omit<ContextBlock, 'hash'>): ContextBlock => {
  const block = structuredClone(input)
  return { ...block, hash: hashJsonValue(block.messages) }
}

export const validateContextManifest = (manifest: ContextManifest): void => {
  if (manifest.version !== 1 || !Number.isSafeInteger(manifest.revision) || manifest.revision < 0) {
    throw new ContextManifestError('integrity', 'Unsupported context manifest version or revision')
  }
  const ids = new Set<string>()
  for (const block of manifest.blocks) {
    if (!block.id || ids.has(block.id) || !sameScope(block.scope, manifest.scope)) {
      throw new ContextManifestError('integrity', 'Duplicate block id or inconsistent context scope')
    }
    ids.add(block.id)
    if (block.hash !== hashJsonValue(block.messages)) {
      throw new ContextManifestError('integrity', `Context bytes changed: ${block.id}`)
    }
    if (PROTECTED_KINDS.includes(block.kind) && block.retention !== 'protected') {
      throw new ContextManifestError('integrity', `Unprotected harness block: ${block.id}`)
    }
    if (block.trust !== 'platform' && block.messages.some((message) => message.role === 'system')) {
      throw new ContextManifestError('integrity', 'Source or derived content cannot acquire system authority')
    }
    if (block.trust === 'derived' && !block.sources.length) {
      throw new ContextManifestError('integrity', 'Derived content requires server-assigned lineage')
    }
    validateContextProtocol(block.messages)
  }
  if (manifest.protectedHash !== protectedContextHash(manifest.blocks)) {
    throw new ContextManifestError('integrity', 'Protected assignment or ordering changed')
  }
}

export const createContextManifest = (input: Omit<ContextManifest, 'version' | 'protectedHash'>): ContextManifest => {
  const manifest: ContextManifest = {
    ...structuredClone(input), version: 1, protectedHash: protectedContextHash(input.blocks),
  }
  validateContextManifest(manifest)
  return manifest
}

export type ContextAssemblyInput = {
  manifest: ContextManifest
  /** Current permission checks; snapshots alone never authorize a source. */
  isSourceAllowed: (source: ContextSource) => boolean
  inputTokens: number
  schemaTokens: number
  protocolTokens?: number
  estimate?: (messages: ProviderMessage[]) => number
}

/** No protected bytes are shortened. A capacity error asks the product to stop. */
export const assembleContextManifest = (input: ContextAssemblyInput): {
  messages: ProviderMessage[]; tokens: number; protectedHash: string; revision: number
} => {
  validateContextManifest(input.manifest)
  const visible = input.manifest.blocks.filter((block) => block.retention !== 'archived')
  for (const block of visible) {
    if (!block.sources.every(input.isSourceAllowed)) {
      throw new ContextManifestError('revoked', `Source access changed for context block ${block.id}`)
    }
  }
  const messages = visible.flatMap((block) => structuredClone(block.messages))
  validateContextProtocol(messages)
  const tokens = (input.estimate ?? estimateMessagesTokens)(messages)
  const overhead = input.schemaTokens + (input.protocolTokens ?? 0)
  if (![tokens, overhead, input.inputTokens].every(Number.isFinite)
    || tokens < 0 || overhead < 0 || input.inputTokens <= 0 || tokens + overhead > input.inputTokens) {
    throw new ContextManifestError('capacity', 'Admitted context exceeds the selected model input allowance')
  }
  return { messages, tokens: tokens + overhead, protectedHash: input.manifest.protectedHash,
    revision: input.manifest.revision }
}
