import { estimateMessagesTokens, trimConversationToFit } from './context-management.js'
import { classifyError, resolveRecovery, type RetryBudget } from './error-classification.js'
import type { InferenceResult, ProviderMessage } from './model.js'

const MAX_COMPACTION_RETRIES = 2
const OVERFLOW_TRIM_FRACTION = 0.6

/** Retry one model inference, compacting a rejected transcript before retrying. */
export const callInferenceWithRetry = async (
  messages: ProviderMessage[],
  runInference: (messages: ProviderMessage[]) => Promise<InferenceResult>,
  retryBudget: RetryBudget,
  compactContext: ((input: { messages: ProviderMessage[]; targetTokens: number }) => Promise<ProviderMessage[] | null>) | undefined,
  targetTokens: number,
): Promise<InferenceResult> => {
  let lastError: unknown
  let compactionRetries = 0
  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      return await runInference(messages)
    } catch (error) {
      lastError = error
      const recovery = resolveRecovery(classifyError(error), attempt, retryBudget)
      if (recovery.action === 'retry') {
        retryBudget.remaining -= 1
        await new Promise((resolve) => setTimeout(resolve, recovery.delayMs))
        continue
      }
      if (recovery.action === 'compact_and_retry') {
        if (compactionRetries >= MAX_COMPACTION_RETRIES) {
          throw new Error('Context overflow: unable to compact messages further')
        }
        compactionRetries += 1
        const compacted = compactContext
          ? await compactContext({ messages, targetTokens }).catch(() => null)
          : null
        const rebuilt = compacted ?? trimConversationToFit(
          messages,
          Math.min(targetTokens, Math.floor(estimateMessagesTokens(messages) * OVERFLOW_TRIM_FRACTION)),
        )
        messages.length = 0
        messages.push(...rebuilt)
        continue
      }
      if (recovery.action === 'surface_error') {
        return { correlationId: undefined, finishReason: 'error', invocations: [], model: '', outputText: recovery.userMessage, provider: 'unknown', requestId: '', toolCalls: [] }
      }
      throw error
    }
  }
  throw lastError
}
