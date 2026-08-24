import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ToolRegistry } from './tools.js'
import { createParentRunInvocation } from './run-identity.js'
import {
  assertCrawlUrlAllowed,
  buildCrawl4AiPayload,
  createCrawl4AiClient,
  createCrawlerTool,
  type CrawlRequest,
} from './web-crawler.js'

const request: CrawlRequest = {
  url: 'https://example.com/',
  purpose: 'Find pricing and product positioning.',
  strategy: 'best_first',
  maxPages: 3,
  maxDepth: 2,
  includeExternal: false,
  relevanceQuery: 'pricing product positioning',
}

test('crawler safety rejects credentials and private hosts', () => {
  assert.throws(
    () => assertCrawlUrlAllowed('https://user:pass@example.com/'),
    /must not contain credentials/,
  )
  assert.throws(
    () => assertCrawlUrlAllowed('http://localhost:11235/'),
    /host is not public/,
  )
  assert.throws(
    () => assertCrawlUrlAllowed('http://192.168.1.10/'),
    /host is not public/,
  )
})

test('crawler safety supports exact and subdomain allowlists', () => {
  const url = assertCrawlUrlAllowed('https://docs.example.com/path#fragment', {
    allowedHosts: ['example.com'],
  })

  assert.equal(url.toString(), 'https://docs.example.com/path')
  assert.throws(
    () =>
      assertCrawlUrlAllowed('https://unrelated.test/', {
        allowedHosts: ['example.com'],
      }),
    /not in the allowlist/,
  )
})

test('createCrawlerTool clamps best-first crawls and emits provenance-rich JSON', async () => {
  const seen: CrawlRequest[] = []
  const tool = createCrawlerTool(
    {
      crawl: async (crawlRequest) => {
        await Promise.resolve()
        seen.push(crawlRequest)
        return {
          request: crawlRequest,
          fetchedAt: '2026-07-02T08:00:00.000Z',
          provider: 'fixture',
          pages: [
            {
              url: crawlRequest.url,
              title: 'Example',
              markdown: '# Example\n\nUseful product evidence.',
              metadata: { depth: 0 },
              depth: 0,
              statusCode: 200,
              success: true,
            },
          ],
        }
      },
    },
    {
      maxPages: 2,
      maxDepth: 1,
      maxCharsPerPage: 200,
      safety: { allowedHosts: ['example.com'] },
    },
  )

  const registry = new ToolRegistry([tool])
  const result = await registry.dispatch(
    'web_crawl',
    {
      url: 'https://example.com/#ignored',
      purpose: request.purpose,
      strategy: 'best_first',
      maxPages: 9,
      maxDepth: 4,
      relevanceQuery: request.relevanceQuery,
    },
    {
      principal: { user: 'u1', memberships: [] },
      runId: 'run-test',
      toolCallId: 'call-test',
      invocation: createParentRunInvocation('run-test', 'call-test'),
    },
  )

  assert.equal(result.success, true)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0], {
    url: 'https://example.com/',
    purpose: request.purpose,
    strategy: 'best_first',
    maxPages: 2,
    maxDepth: 1,
    includeExternal: false,
    relevanceQuery: request.relevanceQuery,
  })

  const output = JSON.parse(result.output) as {
    kind: string
    sourceCount: number
    sources: Array<{ contentHash?: string }>
    pages: Array<{ markdown?: string }>
  }
  assert.equal(output.kind, 'web_crawl_result')
  assert.equal(output.sourceCount, 1)
  assert.match(output.sources[0]?.contentHash ?? '', /^[a-f0-9]{64}$/)
  assert.match(output.pages[0]?.markdown ?? '', /Useful product evidence/)
})

test('buildCrawl4AiPayload encodes bounded best-first strategy', () => {
  const payload = buildCrawl4AiPayload(request)

  assert.deepEqual(payload.urls, ['https://example.com/'])
  assert.deepEqual(payload.crawler_config, {
    type: 'CrawlerRunConfig',
    params: {
      stream: false,
      deep_crawl_strategy: {
        type: 'BestFirstCrawlingStrategy',
        params: {
          max_depth: 2,
          include_external: false,
          max_pages: 3,
          url_scorer: {
            type: 'KeywordRelevanceScorer',
            params: {
              keywords: ['pricing', 'product', 'positioning'],
              weight: 0.7,
            },
          },
        },
      },
    },
  })
})

test('createCrawl4AiClient posts auth request and normalizes result shapes', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl: typeof fetch = (url, init) => {
    assert.ok(init)
    const calledUrl =
      typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    calls.push({ url: calledUrl, init })
    return Promise.resolve(
      new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://example.com/',
              title: 'Home',
              success: true,
              status_code: 200,
              markdown: { raw_markdown: '# Home\n\nCrawled content.' },
              metadata: { depth: 0, score: 0.9 },
              links: { internal: ['https://example.com/pricing'] },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
  }

  const client = createCrawl4AiClient({
    baseUrl: 'http://crawler.internal:11235',
    token: 'secret-token',
    fetchImpl,
    now: () => new Date('2026-07-02T09:00:00.000Z'),
  })
  const result = await client.crawl(request)

  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'http://crawler.internal:11235/crawl')
  assert.equal(calls[0]?.init.method, 'POST')
  assert.equal(
    (calls[0]?.init.headers as Record<string, string>).Authorization,
    'Bearer secret-token',
  )
  const body = calls[0]?.init.body
  if (typeof body !== 'string') {
    throw new Error('expected Crawl4AI request body to be a JSON string')
  }
  assert.deepEqual(JSON.parse(body), buildCrawl4AiPayload(request))
  assert.equal(result.provider, 'crawl4ai')
  assert.equal(result.fetchedAt, '2026-07-02T09:00:00.000Z')
  assert.equal(result.pages[0]?.url, 'https://example.com/')
  assert.equal(result.pages[0]?.markdown, '# Home\n\nCrawled content.')
  assert.deepEqual(result.pages[0]?.metadata, { depth: 0, score: 0.9 })
})
