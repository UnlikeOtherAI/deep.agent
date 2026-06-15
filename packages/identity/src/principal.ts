import { z } from 'zod'

/**
 * The principal hierarchy issued by Unlike Other Authenticator
 * (docs/identity-and-data-separation.md):
 *
 * - **organization** — an enterprise umbrella (bespoke; optional).
 * - **team** — the signup / billing unit and the **tenant boundary** (isolation
 *   lives here); a user may belong to many teams, with a **role per team**.
 * - **user** — a person.
 *
 * The same principals, namespacing and data separation are handed to every
 * product, so a product gets multi-tenant isolation for free.
 */
export const RoleSchema = z.enum(['owner', 'admin', 'member', 'guest'])
export type Role = z.infer<typeof RoleSchema>

/** A team the user belongs to, with their role in that team. */
export const TeamMembershipSchema = z.object({
  team: z.string().min(1),
  role: RoleSchema,
  organization: z.string().min(1).nullable().optional(),
})
export type TeamMembership = z.infer<typeof TeamMembershipSchema>

export const PrincipalSchema = z.object({
  user: z.string().min(1),
  email: z.string().email().optional(),
  displayName: z.string().min(1).optional(),
  /** The active organization umbrella, if any. */
  organization: z.string().min(1).nullable().optional(),
  /** The active team — the tenant boundary for this run. */
  team: z.string().min(1).nullable().optional(),
  /** The role the user holds in the active team. */
  role: RoleSchema.optional(),
  /** Every team the user belongs to (role per team). */
  memberships: z.array(TeamMembershipSchema).default([]),
})
export type Principal = z.infer<typeof PrincipalSchema>

/** Resolve the user's role in a given team from their memberships. */
export const roleInTeam = (
  principal: Principal,
  team: string,
): Role | undefined =>
  principal.memberships.find((membership) => membership.team === team)?.role
