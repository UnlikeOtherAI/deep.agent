import type { Principal } from './principal.js'

/**
 * Resolves a shared-SSO token into a {@link Principal}. Products MUST NOT bring
 * their own identity (docs/identity-and-data-separation.md): every product
 * authenticates against the one shared SSO and receives the same principals, so
 * isolation and namespacing are identical everywhere.
 */
export interface IdentityProvider {
  /** Map an SSO access token to the principal it identifies. */
  resolve(input: { token: string }): Promise<Principal>
}

/**
 * A fixed-principal provider for tests, local development and single-tenant
 * deployments where the principal is known out-of-band rather than via SSO.
 */
export class StaticIdentityProvider implements IdentityProvider {
  constructor(private readonly principal: Principal) {}

  resolve(_input: { token: string }): Promise<Principal> {
    return Promise.resolve(this.principal)
  }
}
