import { DEFAULT_MEMORY_SOURCE, isTaintedSource } from './classification.js'
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  type KeyObject,
} from 'node:crypto'
import {
  MemoryQuerySchema,
  MemoryWriteSchema,
  type MemoryDerivation,
  type MemoryPrincipal,
  type MemoryQuery,
  type MemoryRecord,
  type MemorySearchHit,
  type MemoryStore,
  type MemoryWrite,
} from './store.js'
import type { Classification, MemorySource, Provenance } from './classification.js'

/**
 * Configuration for the remember.ninja HTTP adapter (docs/memory.md — the hosted
 * API, NOT the CLI). Auth is the real service contract: an `rk_` API key is
 * exchanged for a short-lived **DPoP-bound** access token, and every request
 * carries a fresh DPoP proof. The adapter mints + auto-refreshes tokens itself.
 */
export type RememberNinjaConfig = {
  /** Base URL of the remember.ninja API (no trailing slash needed). */
  url: string
  /** The `rk_…` API key for the product's workspace service principal. */
  apiKey: string
  /** Workspace the API key belongs to. */
  workspaceId: string
  /**
   * Feature flag. While `false` (default) every call throws
   * `RememberNinjaNotWiredError` so the adapter is safe to construct anywhere.
   */
  enabled?: boolean
  /** Search ranking mode (default `hybrid`; use `lexical` when embeddings are off). */
  searchMode?: 'hybrid' | 'lexical' | 'semantic' | 'exact'
  /** Injectable fetch for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch
}

export class RememberNinjaNotWiredError extends Error {
  override readonly name = 'RememberNinjaNotWiredError'
  constructor() {
    super('RememberNinjaStore is not enabled. Construct it with { enabled: true }.')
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

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url')

/** RFC 9449 DPoP key + proof, ES256-signed with the embedded public JWK (no jose). */
type DpopKey = { privateKey: KeyObject; publicJwk: Record<string, unknown> }

const newDpopKey = (): DpopKey => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  // Only the public members; the server derives the jkt thumbprint from these.
  return { privateKey, publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }
}

const dpopProof = (key: DpopKey, method: string, htu: string, accessToken?: string): string => {
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk }
  const payload: Record<string, unknown> = {
    htm: method.toUpperCase(),
    htu,
    iat: Math.floor(Date.now() / 1000),
    jti: randomUUID(),
  }
  if (accessToken) {
    payload.ath = createHash('sha256').update(accessToken, 'ascii').digest('base64url')
  }
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const signature = cryptoSign('sha256', Buffer.from(signingInput), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  return `${signingInput}.${b64url(signature)}`
}

const sanitizeSegment = (value: string): string =>
  value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || '_'

/** The deep.agent fields stashed in the assertion's provenance for round-tripping. */
type DeepAgentMeta = {
  namespace: string
  principal: MemoryPrincipal
  classification: Classification
  provenance: Provenance
  /** Taint marker (U6). Absent on legacy rows → fail-safe to untrusted-derived. */
  source?: MemorySource
  derivedFrom?: MemoryDerivation | null
  importance: number
  metadata: Record<string, unknown>
  writtenAt: string
}

type AssertionWire = {
  id: string
  keypath: string
  value: unknown
  provenance?: { deepAgent?: DeepAgentMeta } & Record<string, unknown>
  created_at?: string
}

type TokenWire = { data?: { access_token: string; principal_id: string; exp: number } }

const recordFromAssertion = (assertion: AssertionWire): MemoryRecord => {
  const meta = assertion.provenance?.deepAgent
  const content =
    typeof assertion.value === 'string' ? assertion.value : JSON.stringify(assertion.value)
  const writtenAt = meta?.writtenAt ?? assertion.created_at ?? new Date(0).toISOString()
  // Fail-safe: an assertion without the taint marker (legacy row, partial
  // migration) is treated as untrusted-derived, never as a trusted observation.
  const source = meta?.source ?? DEFAULT_MEMORY_SOURCE
  return {
    id: assertion.id,
    namespace: meta?.namespace ?? '',
    principal: meta?.principal ?? { user: '' },
    content,
    classification: meta?.classification ?? 'TENANT',
    provenance: meta?.provenance ?? 'imported',
    source,
    tainted: isTaintedSource(source),
    derivedFrom: meta?.derivedFrom ?? null,
    freshness: { writtenAt, lastVerifiedAt: null },
    importance: meta?.importance ?? 0.5,
    metadata: meta?.metadata ?? {},
  }
}

/**
 * `MemoryStore` backed by the remember.ninja **assertions** API. deep.agent's
 * `{namespace, principal}` record model is mapped onto assertions: each write is
 * a distinct active assertion at `mem.<namespace>.<user>.<uuid>`, with the full
 * deep.agent record carried in the assertion's `provenance.deepAgent` so reads
 * and searches round-trip losslessly. Auth is DPoP — the store mints and
 * refreshes its own access tokens.
 */
export class RememberNinjaStore implements MemoryStore {
  private readonly fetchImpl: typeof fetch
  private readonly baseUrl: string
  private readonly dpop: DpopKey
  private token: { accessToken: string; principalId: string; expEpoch: number } | null = null
  private minting: Promise<void> | null = null

  constructor(private readonly config: RememberNinjaConfig) {
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.baseUrl = config.url.replace(/\/$/, '')
    this.dpop = newDpopKey()
  }

  private ensureEnabled(): void {
    if (!this.config.enabled) throw new RememberNinjaNotWiredError()
  }

  private async mint(): Promise<void> {
    const htu = `${this.baseUrl}/v1/auth/tokens`
    const response = await this.fetchImpl(htu, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        DPoP: dpopProof(this.dpop, 'POST', htu),
      },
      body: JSON.stringify({ api_key: this.config.apiKey, workspace_id: this.config.workspaceId }),
    })
    if (!response.ok) {
      throw new RememberNinjaHttpError(response.status, `remember.ninja token mint returned ${response.status}`)
    }
    const wire = (await response.json()) as TokenWire
    if (!wire.data?.access_token) {
      throw new RememberNinjaHttpError(500, 'remember.ninja token mint returned no access_token')
    }
    this.token = {
      accessToken: wire.data.access_token,
      principalId: wire.data.principal_id,
      expEpoch: wire.data.exp,
    }
  }

  private async accessToken(): Promise<{ accessToken: string; principalId: string }> {
    const now = Math.floor(Date.now() / 1000)
    if (!this.token || now >= this.token.expEpoch - 30) {
      // Collapse concurrent refreshes into one in-flight mint.
      this.minting ??= this.mint().finally(() => {
        this.minting = null
      })
      await this.minting
    }
    const token = this.token
    if (!token) throw new RememberNinjaHttpError(500, 'remember.ninja token unavailable after mint')
    return { accessToken: token.accessToken, principalId: token.principalId }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: T }> {
    const { accessToken } = await this.accessToken()
    const htu = `${this.baseUrl}${path}`
    const response = await this.fetchImpl(htu, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        DPoP: dpopProof(this.dpop, method, htu, accessToken),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.status === 404) return { status: 404, json: null as T }
    if (!response.ok) {
      throw new RememberNinjaHttpError(response.status, `remember.ninja ${method} ${path} returned ${response.status}`)
    }
    return { status: response.status, json: (await response.json()) as T }
  }

  async write(write: MemoryWrite): Promise<MemoryRecord> {
    this.ensureEnabled()
    const parsed = MemoryWriteSchema.parse(write)
    const { principalId } = await this.accessToken()
    const meta: DeepAgentMeta = {
      namespace: parsed.namespace,
      principal: parsed.principal,
      classification: parsed.classification,
      provenance: parsed.provenance,
      source: parsed.source,
      derivedFrom: parsed.derivedFrom ?? null,
      importance: parsed.importance ?? 0.5,
      metadata: parsed.metadata ?? {},
      writtenAt: new Date().toISOString(),
    }
    const keypath = `mem.${sanitizeSegment(parsed.namespace)}.${sanitizeSegment(parsed.principal.user)}.${randomUUID()}`
    const { json } = await this.request<{ data: AssertionWire }>('POST', '/v1/assertions', {
      keypath,
      value: parsed.content,
      provenance: { source: 'deep.agent', deepAgent: meta },
      requester: { type: 'admin', id: principalId },
    })
    return recordFromAssertion(json.data)
  }

  async read(input: { namespace: string; id: string }): Promise<MemoryRecord | null> {
    this.ensureEnabled()
    const { status, json } = await this.request<{ data: AssertionWire } | null>(
      'GET',
      `/v1/assertions/${encodeURIComponent(input.id)}`,
    )
    if (status === 404 || !json?.data) return null
    const record = recordFromAssertion(json.data)
    return record.namespace === input.namespace ? record : null
  }

  async search(query: MemoryQuery): Promise<MemorySearchHit[]> {
    this.ensureEnabled()
    const parsed = MemoryQuerySchema.parse(query)
    const keypathPrefix = `mem.${sanitizeSegment(parsed.namespace)}.${sanitizeSegment(parsed.principal.user)}`
    const { json } = await this.request<{
      data: { results: { assertion: AssertionWire; score: number }[] }
    }>('POST', '/v1/assertions/search', {
      query: parsed.query,
      mode: this.config.searchMode ?? 'hybrid',
      status: ['active'],
      keypath_prefix: keypathPrefix,
      limit: parsed.limit ?? 10,
    })
    const allowed = parsed.allowedClassifications
    return json.data.results
      .map((hit) => ({ record: recordFromAssertion(hit.assertion), score: hit.score }))
      .filter((hit) => !allowed || allowed.includes(hit.record.classification))
  }
}
