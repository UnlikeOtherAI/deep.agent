import { randomUUID } from 'node:crypto'

const parentInvocationBrand: unique symbol = Symbol('parent-run-invocation')
const runIdentityBrand: unique symbol = Symbol('run-identity')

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
export const createRunIdentity = (): RunIdentity => ({
  [runIdentityBrand]: true,
  runId: randomUUID(),
})

/** @deprecated Prefer {@link createRunIdentity} where an identity crosses a trust boundary. */
export const createRunId = (): string => createRunIdentity().runId

/** Reject a run id not minted by this package. */
export const verifyRunIdentity = (value: RunIdentity): RunIdentity => {
  if (value[runIdentityBrand] !== true || value.runId.trim() === '') {
    throw new Error('run identity must be issued by @deep/agent')
  }
  return value
}

/** Build the sealed parent identity exposed to a tool invocation. */
export const createParentRunInvocation = (
  runId: string,
  toolCallId: string,
): ParentRunInvocation => ({
  [parentInvocationBrand]: true,
  runId,
  toolCallId,
})

/**
 * Reject caller-authored or malformed parent links. The symbol is intentionally
 * module-private, so only a context emitted by this package can satisfy it.
 */
export const verifyParentRunInvocation = (
  value: ParentRunInvocation | undefined,
): ParentRunInvocation | undefined => {
  if (value === undefined) return undefined
  if (
    value[parentInvocationBrand] !== true ||
    value.runId.trim() === '' ||
    value.toolCallId.trim() === ''
  ) {
    throw new Error('parentInvocation must be issued by @deep/agent')
  }
  return value
}
