import {
  PrincipalSchema,
  RoleSchema,
  type Principal,
  type Role,
  type TeamMembership,
} from './principal.js'
import type { IdentityProvider } from './provider.js'

/**
 * Unlike Other Authenticator (UOA) — `authentication.unlikeotherai.com`.
 *
 * Ported from Nessie's `uoa-auth.ts` token→identity logic. UOA is not standard
 * OIDC; a relying party exchanges an authorization code server-to-server and
 * receives an access token whose claims (`sub`, `email`, …) identify the user.
 * Per UOA's contract the RP does not verify the access token cryptographically —
 * trust derives from the authenticated backend channel.
 *
 * Nessie's coupling is stripped: the `nessie://auth/callback` desktop redirect
 * and the membership lookup against Prisma are gone; tenancy now comes from the
 * token claims, and the `IdentityProvider` interface is the seam.
 */
export type UoaConfig = {
  /** UOA base URL; defaults to the shared authenticator. */
  baseUrl?: string
  /**
   * Feature flag for the code-exchange network call. While `false` (default),
   * {@link UoaIdentityProvider.exchangeCode} throws instead of hitting the
   * network. `resolve` (token-claims → principal) never needs the network and
   * works regardless.
   */
  enabled?: boolean
  /** SHA256(domain + clientSecret) bearer credential for token exchange. */
  clientHash?: string
  /** Injectable fetch for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch
}

export const UOA_DEFAULT_BASE_URL = 'https://authentication.unlikeotherai.com'

export class UoaNotWiredError extends Error {
  override readonly name = 'UoaNotWiredError'
  constructor() {
    super('UOA code exchange is not enabled. Set { enabled: true, clientHash } to wire it.')
  }
}

/** Decode the (unverified — see class doc) claims segment of a JWT. */
const decodeJwtClaims = (token: string): Record<string, unknown> => {
  const segment = token.split('.')[1]
  if (!segment) {
    throw new Error('[uoa] access token is not a JWT')
  }
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

const firstRole = (claims: Record<string, unknown>): Role | undefined => {
  const raw: unknown = claims.roles ?? claims.role
  const candidate: unknown = Array.isArray(raw) ? (raw as unknown[])[0] : raw
  const parsed = RoleSchema.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

/**
 * Build a {@link Principal} from decoded access-token claims. Mirrors the claim
 * names Nessie's `auth.ts` read: `sub` (user), `email`, `name`, `org`, `team`,
 * `roles`. Optional `memberships` (UOA may carry the team list) become the
 * role-per-team set.
 */
export const principalFromClaims = (claims: Record<string, unknown>): Principal => {
  const user = asString(claims.sub)
  if (!user) {
    throw new Error('[uoa] access token did not carry a sub claim')
  }

  const team = asString(claims.team) ?? null
  const organization = asString(claims.org) ?? null
  const role = firstRole(claims)

  const memberships: TeamMembership[] = []
  const rawMemberships = claims.memberships
  if (Array.isArray(rawMemberships)) {
    for (const entry of rawMemberships) {
      if (typeof entry !== 'object' || entry === null) continue
      const record = entry as Record<string, unknown>
      const membershipTeam = asString(record.team)
      const membershipRole = RoleSchema.safeParse(record.role)
      if (membershipTeam && membershipRole.success) {
        memberships.push({
          team: membershipTeam,
          role: membershipRole.data,
          organization: asString(record.org) ?? null,
        })
      }
    }
  }
  if (memberships.length === 0 && team && role) {
    memberships.push({ team, role, organization })
  }

  return PrincipalSchema.parse({
    user,
    email: asString(claims.email)?.toLowerCase(),
    displayName: asString(claims.name) ?? asString(claims.preferred_username),
    organization,
    team,
    role,
    memberships,
  })
}

type UoaTokenResponse = { access_token?: string }

export class UoaIdentityProvider implements IdentityProvider {
  private readonly fetchImpl: typeof fetch
  private readonly baseUrl: string

  constructor(private readonly config: UoaConfig = {}) {
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.baseUrl = (config.baseUrl ?? UOA_DEFAULT_BASE_URL).replace(/\/$/, '')
  }

  /** Resolve an already-issued SSO access token into a principal. */
  resolve(input: { token: string }): Promise<Principal> {
    return Promise.resolve(principalFromClaims(decodeJwtClaims(input.token)))
  }

  /**
   * Exchange an authorization code for an access token, then resolve the
   * principal from its claims. Ported from `exchangeUoaCode`; gated behind the
   * `enabled` flag so the provider is safe to construct without secrets.
   */
  async exchangeCode(input: {
    code: string
    codeVerifier: string
    redirectUri: string
    configUrl: string
  }): Promise<Principal> {
    if (!this.config.enabled || !this.config.clientHash) {
      throw new UoaNotWiredError()
    }
    const tokenUrl = new URL(`${this.baseUrl}/auth/token`)
    tokenUrl.searchParams.set('config_url', input.configUrl)

    const response = await this.fetchImpl(tokenUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${this.config.clientHash}`,
      },
      body: JSON.stringify({
        code: input.code,
        redirect_url: input.redirectUri,
        code_verifier: input.codeVerifier,
      }),
    })
    if (!response.ok) {
      throw new Error(`[uoa] token endpoint returned ${response.status}`)
    }
    const payload = (await response.json()) as UoaTokenResponse
    if (!payload.access_token) {
      throw new Error('[uoa] token response missing access_token')
    }
    return principalFromClaims(decodeJwtClaims(payload.access_token))
  }
}
