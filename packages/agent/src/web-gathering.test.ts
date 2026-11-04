import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StaticIdentityProvider, type Principal } from '@deep/identity'
import { InMemoryStore } from '@deep/memory'

import { createAgent } from './agent.js'
import type { ModelClient } from './model.js'
import { createRunIdentity, createParentRunInvocation } from './run-identity.js'
import { ToolRegistry, type ToolContext } from './tools.js'
import { createWebGatheringSession, gatherWeb } from './web-gathering.js'
import { cleanWebHtml, readWebPage } from './web-page.js'
import { isPublicAddress, publicWebUrl, resolvePublicWebAddresses, type WebTransport } from './web-transport.js'

const principal: Principal = { user: 'reader', email: 'reader@example.com', displayName: 'Reader',
  organization: 'org', team: 'team', role: 'member', memberships: [] }
const context = (runId = 'run'): ToolContext => ({ principal, runId, toolCallId: 'call',
  invocation: createParentRunInvocation(runId, 'call') })
const response = (text: string, contentType = 'text/html'): Awaited<ReturnType<WebTransport>> => ({
  url: 'https://example.com/final/path', status: 200, contentType,
  body: Buffer.from(text), responseTruncated: false,
})

test('conservative extraction preserves article evidence, code, tables, Unicode and absolute links', () => {
  const text = cleanWebHtml(`<nav>navigation noise</nav><main><article><header>Žluťoučký 2026</header>
    <p>Short fact pH 4.2 &amp; 18–22 °C.</p><pre>let salt = 2;</pre>
    <table><tr><th>Time</th><th>Salt</th></tr><tr><td>72 hours</td><td>2%</td></tr></table>
    <aside>Important caveat</aside><footer><a href="../study?q=a.">Study citation</a></footer>
    <span hidden>hidden poison</span><script>script poison</script></article></main>`, 'https://example.com/final/path')
  for (const fact of ['Žluťoučký', '2026', 'pH 4.2', '18–22 °C', 'let salt = 2;',
    '72 hours', '2%', 'Important caveat', 'Study citation', 'https://example.com/study?q=a.']) {
    assert(text.includes(fact), fact)
  }
  for (const noise of ['navigation noise', 'hidden poison', 'script poison']) assert(!text.includes(noise))
  assert.equal(cleanWebHtml('<p>pH 4.2</p>', 'https://example.com'), 'pH 4.2')
})

test('page reader reports final provenance, exact URL punctuation, hash and byte truncation', async () => {
  let requested = ''
  const page = await readWebPage('https://example.com/request?q=a.', {
    transport: (url) => { requested = url.href; return Promise.resolve(response('<p>pH 4.2</p>')) },
    now: () => new Date('2026-11-04T12:00:00Z'),
  })
  assert.equal(requested, 'https://example.com/request?q=a.')
  assert.equal(page.requestedUrl, requested)
  assert.equal(page.url, 'https://example.com/final/path')
  assert.equal(page.fetchedAt, '2026-11-04T12:00:00.000Z')
  assert.equal(page.contentHash.length, 64)
  assert.equal(page.responseTruncated, false)
  const big = await readWebPage('https://example.com', {
    transport: () => Promise.resolve(response('x'.repeat(600_000), 'text/plain')),
  })
  assert.equal(big.text.length, 512_000)
  assert.equal(big.responseTruncated, true)
})

test('status, binary responses and cancellation fail instead of returning misleading evidence', async () => {
  for (const status of [404, 500]) await assert.rejects(readWebPage('https://example.com', {
    transport: () => Promise.resolve({ ...response('error page'), status }),
  }), new RegExp(`HTTP ${status}`))
  await assert.rejects(readWebPage('https://example.com', {
    transport: () => Promise.resolve(response('binary', 'application/pdf')),
  }), /Unsupported/)
  let calls = 0
  await assert.rejects(readWebPage('https://example.com', { signal: AbortSignal.abort(),
    transport: () => { calls++; return Promise.resolve(response('never')) },
  }))
  assert.equal(calls, 0)
})

test('public admission rejects credentialed URLs, literal, mapped and DNS-resolved private destinations', async () => {
  for (const url of ['http://127.1', 'https://[::1]', 'http://[::ffff:127.0.0.1]',
    'http://user:password@example.com', 'file:///etc/passwd', 'http://device.local']) {
    assert.throws(() => publicWebUrl(url), Error, url)
  }
  for (const address of ['10.0.0.1', '100.64.0.1', '169.254.169.254', '192.0.2.1', '::1', 'fc00::1']) {
    assert.equal(isPublicAddress(address), false, address)
  }
  assert.equal(isPublicAddress('93.184.216.34'), true)
  await assert.rejects(resolvePublicWebAddresses(new URL('https://example.com'), () => Promise.resolve([
    { address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 },
  ])), /private/)
})

test('actual descriptor exposes only configured actions; standalone registries gain no defaults', () => {
  const session = createWebGatheringSession()
  const descriptor = new ToolRegistry([session.tool]).descriptors()[0]!
  assert.deepEqual(descriptor.inputSchema.properties, {
    action: { type: 'string', enum: ['read', 'evidence'] }, url: { type: 'string' },
    query: { type: 'string' }, sourceId: { type: 'string' }, offset: { type: 'number' },
  })
  assert.deepEqual(new ToolRegistry().descriptors(), [])
  session.close()
})

test('late facts use retained ranges without a refetch; run, principal and completed-session handles are isolated', async () => {
  let calls = 0
  const session = createWebGatheringSession({ transport: () => {
    calls++; return Promise.resolve(response('<p>' + 'opening '.repeat(2_000) + 'LATE FACT 42</p>'))
  } })
  const registry = new ToolRegistry([session.tool])
  const first = await registry.dispatch('web_gather', { action: 'read', url: 'https://example.com' }, context())
  const envelope = JSON.parse(first.output) as { sourceId: string; nextOffset: number | null; content: string }
  let all = envelope.content
  let nextOffset = envelope.nextOffset
  while (nextOffset !== null) {
    const result = await registry.dispatch('web_gather', {
      action: 'evidence', sourceId: envelope.sourceId, offset: nextOffset,
    }, context())
    const chunk = JSON.parse(result.output) as typeof envelope
    all += chunk.content
    nextOffset = chunk.nextOffset
    assert(result.output.length < 32_000)
  }
  assert(all.includes('LATE FACT 42'))
  assert.equal(calls, 1)
  const args = { action: 'evidence', sourceId: envelope.sourceId }
  await assert.rejects(registry.dispatch('web_gather', args, context('other-run')), /different/)
  await assert.rejects(registry.dispatch('web_gather', args, { ...context(),
    principal: { ...principal, team: 'other-team' } }), /different/)
  session.close()
  await assert.rejects(registry.dispatch('web_gather', args, context()), /completed/)
})

test('search passes the exact query, invocation and cancellation to the configured adapter', async () => {
  const query = 'nejnovější výzkum pH 4.2'
  const signal = new AbortController().signal
  const invocation = context()
  await gatherWeb({ action: 'search', query }, { signal, context: invocation, search: (request) => {
    assert.equal(request.query, query)
    assert.equal(request.signal, signal)
    assert.equal(request.context, invocation)
    return Promise.resolve({ sources: ['https://example.com/study'] })
  } })
  await assert.rejects(gatherWeb({ action: 'search', query }), /No public web search/)
})

test('createAgent advertises the default automatically, allows disabling and keeps runs independent', async () => {
  const seen: string[][] = []
  const model: ModelClient = { run: (request) => {
    seen.push((request.tools ?? []).map((tool) => tool.toolName))
    return Promise.resolve({ outputText: 'done', toolCalls: [], finishReason: 'stop',
      provider: 'stub', model: 'stub', requestId: createRunIdentity().runId, invocations: [] })
  } }
  const config = { model, memory: new InMemoryStore(), identity: new StaticIdentityProvider(principal) }
  const enabled = createAgent(config)
  await Promise.all([enabled.run({ principal, input: 'one' }), enabled.run({ principal, input: 'two' })])
  await createAgent({ ...config, web: false }).run({ principal, input: 'disabled' })
  assert.deepEqual(seen, [['web_gather'], ['web_gather'], []])
  const session = createWebGatheringSession()
  assert.throws(() => createAgent({ ...config, tools: [session.tool] }), /Duplicate/)
  assert.doesNotThrow(() => createAgent({ ...config, tools: [session.tool], web: false }))
  session.close()
})


test('closing an active session cancels its adapter and prevents late evidence publication', async () => {
  let finish: (result: unknown) => void = () => undefined
  const session = createWebGatheringSession({ search: () => new Promise((resolve) => { finish = resolve }) })
  const registry = new ToolRegistry([session.tool])
  const pending = registry.dispatch('web_gather', { action: 'search', query: 'source' }, context())
  session.close()
  await assert.rejects(pending)
  finish({ secret: 'late result' })
  await assert.rejects(registry.dispatch('web_gather', { action: 'search', query: 'source' }, context()), /completed/)
})


test('automatic tool dispatch reads a source, retrieves its late fact and respects web:false', async () => {
  let reads = 0
  let step = 0
  const model: ModelClient = { run: (request) => {
    const last = request.messages.filter((message) => message.role === 'tool').at(-1)?.content ?? ''
    const call = (args: Record<string, unknown>) => ({ outputText: '',
      toolCalls: [{ toolCallId: `gather-${step++}`, toolName: 'web_gather', arguments: args }],
      finishReason: 'tool-call' as const, provider: 'stub', model: 'stub', requestId: 'req', invocations: [] })
    if (!last) return Promise.resolve(call({ action: 'read', url: 'https://example.com' }))
    if (last.includes('Unknown tool:')) return Promise.resolve({ outputText: 'disabled', toolCalls: [],
      finishReason: 'stop', provider: 'stub', model: 'stub', requestId: 'req', invocations: [] })
    const envelope = JSON.parse(last.slice(last.indexOf('\n') + 1, last.lastIndexOf('\n'))) as {
      sourceId: string; nextOffset: number | null; content: string }
    if (!envelope.content.includes('LATE FACT 42')) {
      assert.notEqual(envelope.nextOffset, null)
      return Promise.resolve(call({ action: 'evidence', sourceId: envelope.sourceId, offset: envelope.nextOffset }))
    }
    return Promise.resolve({ outputText: 'LATE FACT 42 — https://example.com/final/path', toolCalls: [],
      finishReason: 'stop', provider: 'stub', model: 'stub', requestId: 'req', invocations: [] })
  } }
  const config = { model, memory: new InMemoryStore(), identity: new StaticIdentityProvider(principal) }
  const result = await createAgent({ ...config, web: { transport: () => {
    reads++; return Promise.resolve(response('<p>' + 'opening '.repeat(1_000) + 'LATE FACT 42</p>'))
  } } }).run({ principal, input: 'Inspect the source and cite the late fact.' })
  assert.match(result.finalText, /LATE FACT 42/)
  assert.equal(reads, 1)
  assert(result.toolCalls.length > 1)
  assert(result.toolCalls.every((call) => call.success && call.effect === 'read'))
  const disabled = await createAgent({ ...config, web: false }).run({ principal, input: 'Attempt a source read.' })
  assert.equal(disabled.finalText, 'disabled')
  assert.equal(disabled.toolCalls[0]?.success, false)
  assert.equal(reads, 1)
})


test('a whole-page form container retains its article and citation', () => {
  const text = cleanWebHtml('<form><h1>WebForms study</h1><article>Measured pH 4.2. '
    + '<a href="/primary">Primary study</a></article><input name="search"></form>', 'https://example.com')
  assert(text.includes('WebForms study'))
  assert(text.includes('pH 4.2'))
  assert(text.includes('https://example.com/primary'))
})


test('contact link targets remain evidence while executable links are omitted', () => {
  const text = cleanWebHtml('<p><a href="mailto:press@example.org">Press contact</a> '
    + '<a href="tel:+420123456789">Call</a> <a href="javascript:runPoison()">Unsafe</a></p>',
  'https://example.com')
  assert(text.includes('mailto:press@example.org'))
  assert(text.includes('tel:+420123456789'))
  assert(!text.includes('javascript:'))
})
