export {
  PrincipalSchema,
  RoleSchema,
  TeamMembershipSchema,
  roleInTeam,
  type Principal,
  type Role,
  type TeamMembership,
} from './principal.js'

export {
  StaticIdentityProvider,
  type IdentityProvider,
} from './provider.js'

export {
  UoaIdentityProvider,
  UoaNotWiredError,
  UOA_DEFAULT_BASE_URL,
  principalFromClaims,
  type UoaConfig,
} from './uoa-identity-provider.js'
