import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { createPublicWebTransport } from './web-transport.js'

const page = (status: number, headers: IncomingMessage['headers'], text = ''): IncomingMessage => {
  const stream = new PassThrough()
  const response = stream as unknown as IncomingMessage
  response.statusCode = status
  response.headers = headers
  queueMicrotask(() => { stream.end(text) })
  return response
}

test('each redirect resolves again, pins the dial and reports the final URL', async () => {
  const resolved: string[] = []
  const dialed: string[] = []
  const transport = createPublicWebTransport({
    resolve: (host) => { resolved.push(host); return Promise.resolve([{ address: '93.184.216.34', family: 4 }]) },
    dial: (url, options, callback) => {
      dialed.push(url.href)
      assert.equal(options.agent, false)
      assert.equal(options.method, 'GET')
      assert(options.lookup)
      options.lookup(url.hostname, { all: false }, (_error, address) => assert.equal(address, '93.184.216.34'))
      const request = new EventEmitter() as ClientRequest
      request.end = () => {
        callback(dialed.length === 1
          ? page(302, { location: 'https://source.example/final' })
          : page(200, { 'content-type': 'text/plain' }, 'source fact'))
        return request
      }
      return request
    },
  })
  const result = await transport(new URL('https://example.com/start'), new AbortController().signal)
  assert.equal(result.url, 'https://source.example/final')
  assert.equal(Buffer.from(result.body).toString(), 'source fact')
  assert.deepEqual(resolved, ['example.com', 'source.example'])
})

test('a redirect to a private literal is refused before a second dial', async () => {
  let calls = 0
  const transport = createPublicWebTransport({
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    dial: (_url, _options, callback) => {
      calls++
      const request = new EventEmitter() as ClientRequest
      request.end = () => { callback(page(302, { location: 'http://169.254.169.254/latest' })); return request }
      return request
    },
  })
  await assert.rejects(transport(new URL('https://example.com'), new AbortController().signal), /Private/)
  assert.equal(calls, 1)
})

test('DNS cancellation returns promptly and never dials after a late resolution', async () => {
  const controller = new AbortController()
  let resolveDns: (addresses: { address: string; family: number }[]) => void = () => undefined
  let calls = 0
  const transport = createPublicWebTransport({
    resolve: () => new Promise((resolve) => { resolveDns = resolve }),
    dial: () => { calls++; throw new Error('Unexpected dial') },
  })
  const pending = transport(new URL('https://example.com'), controller.signal)
  controller.abort()
  await assert.rejects(pending)
  resolveDns([{ address: '93.184.216.34', family: 4 }])
  await Promise.resolve()
  assert.equal(calls, 0)
})

test('stream reads enforce the byte cap and reject unexpected compression', async () => {
  const transport = (encoding?: string) => createPublicWebTransport({
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    dial: (_url, _options, callback) => {
      const request = new EventEmitter() as ClientRequest
      request.end = () => { callback(page(200, { 'content-type': 'text/plain',
        ...(encoding ? { 'content-encoding': encoding } : {}) }, 'a'.repeat(600_000))); return request }
      return request
    },
  })
  const result = await transport()(new URL('https://example.com'), new AbortController().signal)
  assert.equal(result.body.length, 512_000)
  assert.equal(result.responseTruncated, true)
  await assert.rejects(transport('gzip')(new URL('https://example.com'), new AbortController().signal), /encoding/)
})
