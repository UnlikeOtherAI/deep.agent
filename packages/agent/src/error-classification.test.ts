import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyError,
  resolveRecovery,
  userMessageForFailureReason,
  type FailoverReason,
} from './error-classification.js'

test('a missing provider key classifies as credentials_missing with actionable copy', () => {
  const error = new Error('Missing API key for provider anthropic')

  assert.equal(classifyError(error), 'credentials_missing')
  assert.equal(
    userMessageForFailureReason(classifyError(error)),
    'No API key is configured for the model provider. Add the provider credential to the agent configuration, then try again.',
  )
})

test('credentials_missing surfaces immediately instead of retrying', () => {
  const recovery = resolveRecovery('credentials_missing', 0, { remaining: 6, total: 6 })

  assert.equal(recovery.action, 'surface_error')
})

test('an unsafe credential scope classifies as credentials_scope, not auth', () => {
  const error = new Error(
    'openai model error 403: {"error":{"message":"Product app key has an unsafe wildcard scope for kimi"}}',
  )

  assert.equal(classifyError(error), 'credentials_scope')
  assert.deepEqual(resolveRecovery(classifyError(error), 0, { remaining: 6, total: 6 }), {
    action: 'surface_error',
    userMessage:
      'The provider credential is not permitted to use the configured model. Update its allowed model scope, then try again.',
  })
})

test('a rejected provider key classifies as auth_permanent and surfaces', () => {
  const error = new Error('Provider responded with status 401: invalid API key')

  assert.equal(classifyError(error), 'auth_permanent')
  assert.equal(resolveRecovery(classifyError(error), 0, { remaining: 6, total: 6 }).action, 'surface_error')
})

test('resolveRecovery and userMessageForFailureReason agree for every surfaced reason', () => {
  const surfaced: FailoverReason[] = [
    'credentials_missing',
    'credentials_scope',
    'auth_permanent',
    'auth',
    'billing',
    'model_not_found',
    'content_filter',
  ]

  for (const reason of surfaced) {
    assert.deepEqual(resolveRecovery(reason, 0, { remaining: 6, total: 6 }), {
      action: 'surface_error',
      userMessage: userMessageForFailureReason(reason),
    })
  }
})

test('exhausted retry budget surfaces with a distinct too-many-retries message', () => {
  assert.deepEqual(resolveRecovery('rate_limit', 0, { remaining: 0, total: 6 }), {
    action: 'surface_error',
    userMessage: 'Too many retries. Please try again later.',
  })
})

test('context_overflow still compacts after the retry budget is exhausted', () => {
  assert.deepEqual(resolveRecovery('context_overflow', 3, { remaining: 0, total: 6 }), {
    action: 'compact_and_retry',
  })
})

test('unknown reasons abort rather than looping forever', () => {
  assert.deepEqual(resolveRecovery('unknown', 0, { remaining: 6, total: 6 }), { action: 'abort' })
})
