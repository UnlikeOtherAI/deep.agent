import { randomUUID } from 'node:crypto'

const parentInvocationBrand: unique symbol = Symbol('parent-run-invocation')
const runIdentityBrand: unique symbol = Symbol('run-identity')
const issuedRunIdentities = new WeakSet<object>()
const issuedParentInvocations = new WeakSet<object>()

/** Opaque identity for a run created by this package. */
export type RunIdentity = {
  readonly [runIdentityBrand]: true
  readonly runId: string
}

/**
 * A code-issued link from a child run to the exact parent tool invocation that
 * created it. Products receive this from a tool context; they do not author it.
 */
export type ParentRunInvocation = {
  readonly [parentInvocationBrand]: true
  readonly runId: string
  readonly toolCallId: string
}

/** Create a fresh orchestration run identifier. */
export const createRunIdentity = (): RunIdentity => {
  const identity = Object.freeze({ [runIdentityBrand]: true as const, runId: randomUUID() })
  issuedRunIdentities.add(identity)
  return identity
}

/** @deprecated Prefer {@link createRunIdentity} where an identity crosses a trust boundary. */
export const createRunId = (): string => createRunIdentity().runId

/** Reject a run id not minted by this package. */
export const verifyRunIdentity = (value: RunIdentity): RunIdentity => {
  if (
    !issuedRunIdentities.has(value) ||
    !Object.isFrozen(value) ||
    value[runIdentityBrand] !== true ||
    value.runId.trim() === ''
  ) {
    throw new Error('run identity must be issued by @deep/agent')
  }
  return value
}

/** Build the sealed parent identity exposed to a tool invocation. */
export const createParentRunInvocation = (
  runId: string,
  toolCallId: string,
): ParentRunInvocation => {
  if (!runId.trim() || !toolCallId.trim()) throw new Error('run and tool call ids are required')
  const invocation = Object.freeze({ [parentInvocationBrand]: true as const, runId, toolCallId })
  issuedParentInvocations.add(invocation)
  return invocation
}

/**
 * Reject caller-authored or malformed parent links. The symbol is intentionally
 * module-private, so only a context emitted by this package can satisfy it.
 */
export const verifyParentRunInvocation = (
  value: ParentRunInvocation | undefined,
): ParentRunInvocation | undefined => {
  if (value === undefined) return undefined
  if (
    !issuedParentInvocations.has(value) ||
    !Object.isFrozen(value) ||
    value[parentInvocationBrand] !== true ||
    value.runId.trim() === '' ||
    value.toolCallId.trim() === ''
  ) {
    throw new Error('parentInvocation must be issued by @deep/agent')
  }
  return value
}
