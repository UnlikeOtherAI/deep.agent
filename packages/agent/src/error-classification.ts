/**
 * Ported from Nessie `worker-run/error-classification.ts` (no coupling).
 * Maps a thrown error to a failover reason and a recovery strategy so the loop
 * can retry / compact / surface / abort deterministically.
 *
 * Reconciliation notes (P1.B): the two credential reasons and the user-message
 * table are nessie's; the message *texts* are deep.agent's own product-neutral
 * wording — nessie's copy points users at a "workspace owner", a product
 * concept that does not exist at this layer (the loop emits `userMessage`
 * verbatim, so it must make sense for any consumer).
 */

export type FailoverReason =
  | 'auth'
  | 'auth_permanent'
  | 'credentials_missing'
  | 'credentials_scope'
  | 'rate_limit'
  | 'billing'
  | 'context_overflow'
  | 'timeout'
  | 'overloaded'
  | 'model_not_found'
  | 'content_filter'
  | 'format'
  | 'transient'
  | 'unknown'

export type RecoveryStrategy =
  | { action: 'retry'; delayMs: number }
  | { action: 'compact_and_retry' }
  | { action: 'surface_error'; userMessage: string }
  | { action: 'abort' }

/**
 * Single source of truth for the user-facing text of every surfaced failure.
 * `resolveRecovery` delegates to this so a reason never has two divergent
 * messages (deep.agent previously kept a second, inline copy).
 */
export const userMessageForFailureReason = (reason: FailoverReason): string => {
  switch (reason) {
    case 'credentials_missing':
      return 'No API key is configured for the model provider. Add the provider credential to the agent configuration, then try again.'
    case 'credentials_scope':
      return 'The provider credential is not permitted to use the configured model. Update its allowed model scope, then try again.'
    case 'auth_permanent':
      return 'The model provider rejected its API key. Update the provider credential, then try again.'
    case 'auth':
      return 'The model provider could not authenticate this request. Verify the provider credential, then try again.'
    case 'rate_limit':
      return 'The model provider is rate limited. Please try again shortly.'
    case 'billing':
      return 'The model provider reported a billing or quota problem. Review the provider account, then try again.'
    case 'context_overflow':
      return 'This conversation is too long for the configured model. Start a new conversation or ask a shorter follow-up.'
    case 'timeout':
    case 'transient':
      return 'The model provider is temporarily unavailable. Please try again shortly.'
    case 'overloaded':
      return 'The model provider is overloaded. Please try again in a few minutes.'
    case 'model_not_found':
      return 'The configured model was not found. Check the model configuration.'
    case 'content_filter':
      return 'The model provider blocked this request under its content policy. Try rephrasing it.'
    case 'format':
      return 'The model provider returned an invalid response. Please try again.'
    case 'unknown':
      return 'The assistant encountered an unexpected error. Please try again; if it keeps happening, check the agent logs.'
  }
}

export const classifyError = (error: unknown): FailoverReason => {
  if (!(error instanceof Error)) return 'unknown'

  const message = error.message.toLowerCase()
  const statusMatch = message.match(/status[:\s]*(\d{3})/)
  const status = statusMatch ? parseInt(statusMatch[1]!, 10) : null

  // Credential-shape checks run before the 401/403 auth checks: a missing or
  // mis-scoped key is a configuration fault (surface immediately), not an
  // authentication failure.
  if (
    (message.includes('api key') || message.includes('api_key')) &&
    (message.includes('missing') || message.includes('not configured') || message.includes('required'))
  ) {
    return 'credentials_missing'
  }
  if (
    (message.includes('product app key') || message.includes('api key')) &&
    message.includes('unsafe') &&
    message.includes('scope')
  ) {
    return 'credentials_scope'
  }
  if (status === 401 || message.includes('unauthorized')) {
    if (message.includes('invalid') || message.includes('malformed') || message.includes('revoked')) {
      return 'auth_permanent'
    }
    return 'auth'
  }
  if (status === 429 || message.includes('rate limit') || message.includes('too many requests')) {
    return 'rate_limit'
  }
  if (status === 402 || message.includes('billing') || message.includes('quota') || message.includes('insufficient')) {
    return 'billing'
  }
  if (
    message.includes('context') &&
    (message.includes('length') || message.includes('overflow') || message.includes('too long') || message.includes('maximum'))
  ) {
    return 'context_overflow'
  }
  if (message.includes('timeout') || message.includes('timed out') || message.includes('etimedout') || message.includes('econnreset')) {
    return 'timeout'
  }
  if (status === 503 || message.includes('overloaded') || message.includes('service unavailable')) {
    return 'overloaded'
  }
  if (message.includes('model') && message.includes('not found')) {
    return 'model_not_found'
  }
  if (message.includes('content_filter') || message.includes('content policy') || message.includes('safety')) {
    return 'content_filter'
  }
  if (message.includes('json') && (message.includes('parse') || message.includes('unexpected'))) {
    return 'format'
  }
  if (status && status >= 500) {
    return 'transient'
  }

  return 'unknown'
}

export type RetryBudget = {
  remaining: number
  total: number
}

export const createRetryBudget = (total = 6): RetryBudget => ({
  remaining: total,
  total,
})

export const resolveRecovery = (
  reason: FailoverReason,
  attemptCount: number,
  retryBudget: RetryBudget,
): RecoveryStrategy => {
  if (retryBudget.remaining <= 0 && reason !== 'context_overflow') {
    return { action: 'surface_error', userMessage: 'Too many retries. Please try again later.' }
  }

  switch (reason) {
    case 'rate_limit':
      return attemptCount < 3
        ? { action: 'retry', delayMs: Math.min(1000 * 2 ** attemptCount, 30_000) }
        : { action: 'surface_error', userMessage: userMessageForFailureReason(reason) }

    case 'overloaded':
      return attemptCount < 3
        ? { action: 'retry', delayMs: Math.min(5000 * 2 ** attemptCount, 60_000) }
        : { action: 'surface_error', userMessage: userMessageForFailureReason(reason) }

    case 'transient':
    case 'timeout':
      return attemptCount < 2
        ? { action: 'retry', delayMs: Math.min(2000 * 2 ** attemptCount, 30_000) }
        : { action: 'surface_error', userMessage: userMessageForFailureReason(reason) }

    case 'format':
      return attemptCount < 1
        ? { action: 'retry', delayMs: 500 }
        : { action: 'surface_error', userMessage: userMessageForFailureReason(reason) }

    case 'context_overflow':
      return { action: 'compact_and_retry' }

    case 'credentials_missing':
    case 'credentials_scope':
    case 'auth_permanent':
    case 'auth':
    case 'billing':
    case 'model_not_found':
    case 'content_filter':
      return { action: 'surface_error', userMessage: userMessageForFailureReason(reason) }

    default:
      return { action: 'abort' }
  }
}
