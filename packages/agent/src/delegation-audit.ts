import { createHash } from 'node:crypto'

import type { Classification } from '@deep/memory'
import type { Principal } from '@deep/identity'

import {
  verifyParentRunInvocation,
  verifyRunIdentity,
  type ParentRunInvocation,
  type RunIdentity,
} from './run-identity.js'

const auditValueBrand: unique symbol = Symbol('delegation-audit-value')
const auditEdgeBrand: unique symbol = Symbol('delegation-audit-edge')
const issuedAuditValues = new WeakSet<object>()
const issuedAuditEdges = new WeakSet<object>()

export const MAX_AUDIT_PREVIEW_CHARS = 512
export const MAX_GRANTED_TOOLS = 32
export const MAX_PAID_REFERENCES = 32

type AuditValue = {
  readonly [auditValueBrand]: true
  readonly hash: string
  readonly preview: string
}

export type DelegationAuditDetails = {
  skill: string
  task: AuditValue
  args: AuditValue
  grantedTools: readonly string[]
  ceiling: number
  result: AuditValue
  classification: Classification
  status: 'succeeded' | 'failed'
  paidReferences?: readonly string[]
}

export type DelegationAuditEdge = {
  readonly [auditEdgeBrand]: true
  readonly parent: ParentRunInvocation
  readonly child: RunIdentity
  readonly principal: Pick<Principal, 'user' | 'organization' | 'team'>
  readonly details: DelegationAuditDetails
}

const classifications: readonly Classification[] = ['PUBLIC', 'LICENSED', 'TENANT', 'RESTRICTED']
const statuses = ['succeeded', 'failed'] as const

const stableValue = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return JSON.stringify(value, Object.keys(value).sort())
  }
  return JSON.stringify(value) ?? String(value)
}

/** Hash and cap an audit value before it can enter an invocation record. */
export const redactDelegationAuditValue = (value: unknown): AuditValue => {
  const serialized = stableValue(value)
  const auditValue = Object.freeze({
    [auditValueBrand]: true as const,
    hash: createHash('sha256').update(serialized, 'utf8').digest('hex'),
    preview: serialized.slice(0, MAX_AUDIT_PREVIEW_CHARS),
  })
  issuedAuditValues.add(auditValue)
  return auditValue
}

/**
 * Construct a sealed edge from code-issued parent and child identities. Tools
 * cannot attach arbitrary run ids or raw audit values to provider metadata.
 */
export const createDelegationAuditEdge = (
  parent: ParentRunInvocation,
  child: RunIdentity,
  principal: Principal,
  details: DelegationAuditDetails,
): DelegationAuditEdge => {
  verifyParentRunInvocation(parent)
  verifyRunIdentity(child)
  const canonicalDetails = Object.freeze({
    skill: details.skill,
    task: details.task,
    args: details.args,
    grantedTools: Object.freeze([...details.grantedTools]),
    ceiling: details.ceiling,
    result: details.result,
    classification: details.classification,
    status: details.status,
    paidReferences: details.paidReferences === undefined ? undefined : Object.freeze([...details.paidReferences]),
  })
  const edge = Object.freeze({
    [auditEdgeBrand]: true as const,
    parent,
    child,
    principal: Object.freeze({ user: principal.user, organization: principal.organization, team: principal.team }),
    details: canonicalDetails,
  })
  issuedAuditEdges.add(edge)
  return edge
}

const samePrincipal = (
  left: Pick<Principal, 'user' | 'organization' | 'team'>,
  right: Principal,
): boolean => left.user === right.user && left.organization === right.organization && left.team === right.team

/** Validate the sealed edge and return only safe, bounded persistence data. */
export const verifyDelegationAuditEdge = (
  edge: unknown,
  parent: ParentRunInvocation,
  principal: Principal,
): Record<string, unknown> => {
  if (
    typeof edge !== 'object' || edge === null ||
    !issuedAuditEdges.has(edge) || !Object.isFrozen(edge) ||
    (edge as DelegationAuditEdge)[auditEdgeBrand] !== true
  ) {
    throw new Error('delegation audit edge must be issued by @deep/agent')
  }
  const candidate = edge as DelegationAuditEdge
  const details = candidate.details
  try {
    verifyRunIdentity(candidate.child)
  } catch {
    throw new Error('invalid delegation audit edge')
  }
  if (
    candidate.parent !== parent ||
    candidate.child.runId === parent.runId ||
    !samePrincipal(candidate.principal, principal) ||
    !Object.isFrozen(candidate.principal) || !Object.isFrozen(details) ||
    !Object.isFrozen(details.grantedTools) ||
    (details.paidReferences !== undefined && !Object.isFrozen(details.paidReferences)) ||
    !details.skill.trim() || details.skill.length > 160 ||
    !Number.isSafeInteger(details.ceiling) || details.ceiling < 0 ||
    details.grantedTools.length > MAX_GRANTED_TOOLS ||
    details.grantedTools.length > details.ceiling ||
    details.grantedTools.some((tool) => !tool.trim() || tool.length > 160) ||
    new Set(details.grantedTools).size !== details.grantedTools.length ||
    details.paidReferences !== undefined && (
      details.paidReferences.length > MAX_PAID_REFERENCES ||
      details.paidReferences.some((reference) => !reference.trim() || reference.length > 160)
    ) ||
    !statuses.includes(details.status) ||
    !classifications.includes(details.classification) ||
    !issuedAuditValues.has(details.task) || !Object.isFrozen(details.task) || details.task[auditValueBrand] !== true ||
    !issuedAuditValues.has(details.args) || !Object.isFrozen(details.args) || details.args[auditValueBrand] !== true ||
    !issuedAuditValues.has(details.result) || !Object.isFrozen(details.result) || details.result[auditValueBrand] !== true
  ) {
    throw new Error('invalid delegation audit edge')
  }
  const value = (entry: AuditValue) => {
    if (!/^[0-9a-f]{64}$/.test(entry.hash) || entry.preview.length > MAX_AUDIT_PREVIEW_CHARS) {
      throw new Error('invalid delegation audit value')
    }
    return { hash: entry.hash, preview: entry.preview }
  }
  return {
    parentRunId: parent.runId,
    parentToolCallId: parent.toolCallId,
    childRunId: candidate.child.runId,
    skill: details.skill,
    task: value(details.task),
    args: value(details.args),
    principal: candidate.principal,
    grantedTools: [...details.grantedTools],
    ceiling: details.ceiling,
    result: value(details.result),
    classification: details.classification,
    status: details.status,
    paidReferences: [...(details.paidReferences ?? [])],
  }
}
