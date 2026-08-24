import type { InvocationRecord } from './model.js'

export const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer!)
  }
}

export const makeToolCallSignature = (name: string, args: Record<string, unknown>): string =>
  `${name}:${JSON.stringify(args)}`

/** Return only an unambiguous provider invocation for this exact tool call. */
export const invocationForToolCall = (
  invocations: readonly InvocationRecord[],
  toolCallId: string,
): InvocationRecord | undefined => {
  const matches = invocations.filter((invocation) => {
    const metadata = invocation.metadata
    const promptTrace = metadata?.promptTrace as { toolCallIds?: unknown } | undefined
    return metadata?.toolCallId === toolCallId ||
      (Array.isArray(metadata?.toolCallIds) && metadata.toolCallIds.includes(toolCallId)) ||
      (Array.isArray(promptTrace?.toolCallIds) && promptTrace.toolCallIds.includes(toolCallId))
  })
  return matches.length === 1 ? matches[0] : undefined
}
