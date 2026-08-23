import { randomUUID } from 'node:crypto'

const parentInvocationBrand: unique symbol = Symbol('parent-run-invocation')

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
export const createRunId = (): string => randomUUID()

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
