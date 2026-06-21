import { DEFAULT_MEMORY_SOURCE, isTaintedSource } from './classification.js'
import {
  MemoryQuerySchema,
  MemoryWriteSchema,
  type MemoryDerivation,
  type MemoryQuery,
  type MemoryRecord,
  type MemorySearchHit,
  type MemoryStore,
  type MemoryWrite,
} from './store.js'

/**
 * Configuration for the remember.ninja HTTP adapter (docs/memory.md — the hosted
 * API, NOT the CLI).
 */
export type RememberNinjaConfig = {
  /** Base URL of the remember.ninja API, e.g. `https://api.remember.ninja`. */
  url: string
  /** Bearer token for the product's remember.ninja account. */
  token: string
  /**
   * Feature flag. While `false` (the default until endpoints are wired) every
   * call throws `RememberNinjaNotWiredError` instead of hitting the network, so
   * the adapter is safe to construct in any environment.
   */
  enabled?: boolean
  /** Injectable fetch for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch
}

export class RememberNinjaNotWiredError extends Error {
  override readonly name = 'RememberNinjaNotWiredError'
  constructor() {
    super(
      'RememberNinjaStore is not enabled. Set { enabled: true } once the remember.ninja endpoints are wired.',
    )
  }
}

export class RememberNinjaHttpError extends Error {
  override readonly name = 'RememberNinjaHttpError'
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Wire shape returned by remember.ninja for a stored memory. */
type RememberNinjaRecordWire = {
  id: string
  namespace: string
  principal: MemoryRecord['principal']
  content: string
  classification: MemoryRecord['classification']
  provenance: MemoryRecord['provenance']
  /** Taint marker (U6). Absent on legacy/unmigrated rows → fail-safe to tainted. */
  source?: MemoryRecord['source']
  derivedFrom?: MemoryDerivation | null
  freshness: MemoryRecord['freshness']
  importance: number
  metadata?: Record<string, unknown>
}

const toRecord = (wire: RememberNinjaRecordWire): MemoryRecord => {
  // Fail-safe: a server that omits the taint marker (legacy row, partial
  // migration) is treated as untrusted-derived, never as a trusted observation.
  const source = wire.source ?? DEFAULT_MEMORY_SOURCE
  return {
    id: wire.id,
    namespace: wire.namespace,
    principal: wire.principal,
    content: wire.content,
    classification: wire.classification,
    provenance: wire.provenance,
    source,
    tainted: isTaintedSource(source),
    derivedFrom: wire.derivedFrom ?? null,
    freshness: wire.freshness,
    importance: wire.importance,
    metadata: wire.metadata ?? {},
  }
}

/**
 * `MemoryStore` backed by the remember.ninja API. The network calls live behind
 * the `MemoryStore` interface and behind the `enabled` flag, so consuming code
 * (and the agent loop) is identical whether memory is in-process or hosted.
 *
 * The exact request/response contract is remember.ninja's; the endpoint paths
 * below are the intended shape. Wiring them to the live service — and verifying
 * the JSON contract — is the remaining TODO; until `enabled` is set the adapter
 * fails fast rather than guessing.
 */
export class RememberNinjaStore implements MemoryStore {
  private readonly fetchImpl: typeof fetch
  private readonly baseUrl: string

  constructor(private readonly config: RememberNinjaConfig) {
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.baseUrl = config.url.replace(/\/$/, '')
  }

  private ensureEnabled(): void {
    if (!this.config.enabled) {
      throw new RememberNinjaNotWiredError()
    }
  }

  private async request<T>(
    path: string,
    init: { method: string; body?: unknown },
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
    if (!response.ok) {
      throw new RememberNinjaHttpError(
        response.status,
        `remember.ninja ${init.method} ${path} returned ${response.status}`,
      )
    }
    return (await response.json()) as T
  }

  async write(write: MemoryWrite): Promise<MemoryRecord> {
    this.ensureEnabled()
    const parsed = MemoryWriteSchema.parse(write)
    // TODO(remember.ninja): confirm the real write endpoint + payload contract.
    const wire = await this.request<RememberNinjaRecordWire>('/v1/memories', {
      method: 'POST',
      body: parsed,
    })
    return toRecord(wire)
  }

  async read(input: { namespace: string; id: string }): Promise<MemoryRecord | null> {
    this.ensureEnabled()
    // TODO(remember.ninja): confirm the real read endpoint shape.
    const wire = await this.request<RememberNinjaRecordWire | null>(
      `/v1/memories/${encodeURIComponent(input.id)}?namespace=${encodeURIComponent(input.namespace)}`,
      { method: 'GET' },
    )
    return wire ? toRecord(wire) : null
  }

  async search(query: MemoryQuery): Promise<MemorySearchHit[]> {
    this.ensureEnabled()
    const parsed = MemoryQuerySchema.parse(query)
    // TODO(remember.ninja): confirm the real recall endpoint + ranking contract.
    const wire = await this.request<{ hits: { record: RememberNinjaRecordWire; score: number }[] }>(
      '/v1/memories/search',
      { method: 'POST', body: parsed },
    )
    return wire.hits.map((hit) => ({ record: toRecord(hit.record), score: hit.score }))
  }
}
