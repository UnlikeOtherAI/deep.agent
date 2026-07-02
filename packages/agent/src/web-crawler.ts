import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

import { z } from 'zod'

import { truncate } from './tool-util.js'
import { defineTool, type ToolDefinition } from './tools.js'

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_PAGES = 5
const DEFAULT_MAX_DEPTH = 2
const DEFAULT_MAX_CHARS_PER_PAGE = 6_000
const MAX_TOOL_PAGES = 25
const MAX_TOOL_DEPTH = 4

export type CrawlStrategy = 'best_first' | 'single'

export type CrawlRequest = {
  url: string
  purpose?: string
  strategy: CrawlStrategy
  maxPages: number
  maxDepth: number
  includeExternal: boolean
  relevanceQuery?: string
}

export type CrawlPage = {
  url: string
  title?: string
  markdown?: string
  html?: string
  extractedContent?: unknown
  links?: unknown
  metadata?: Record<string, unknown>
  depth?: number
  statusCode?: number
  success: boolean
  error?: string
  contentHash?: string
}

export type CrawlResult = {
  request: CrawlRequest
  fetchedAt: string
  pages: readonly CrawlPage[]
  provider?: string
  raw?: unknown
}

export interface CrawlerClient {
  crawl(request: CrawlRequest): Promise<CrawlResult>
}

export type CrawlSafetyPolicy = {
  /**
   * Optional host allowlist. Entries match the exact host or a subdomain
   * (`example.com` also allows `docs.example.com`).
   */
  allowedHosts?: readonly string[]
  /** Optional exact/subdomain denylist, evaluated before allowedHosts. */
  blockedHosts?: readonly string[]
  /** Defaults false: localhost and literal private IP ranges are rejected. */
  allowPrivateHosts?: boolean
}

export type CreateCrawlerToolOptions = {
  name?: string
  description?: string
  safety?: CrawlSafetyPolicy
  maxPages?: number
  maxDepth?: number
  maxCharsPerPage?: number
  now?: () => Date
}

const CrawlToolInput = z.object({
  url: z.string().url().describe('Public http(s) URL to crawl.'),
  purpose: z.string().min(1).max(500).optional(),
  strategy: z
    .enum(['single', 'best_first'])
    .default('single')
    .describe('single fetches one page; best_first follows same-domain links by relevance.'),
  maxPages: z.number().int().min(1).max(MAX_TOOL_PAGES).default(DEFAULT_MAX_PAGES),
  maxDepth: z.number().int().min(0).max(MAX_TOOL_DEPTH).default(DEFAULT_MAX_DEPTH),
  includeExternal: z.boolean().default(false),
  relevanceQuery: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe('Keywords/query used to prioritize best_first crawling.'),
})

const normalizeHost = (host: string): string =>
  host.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '')

const hostMatches = (host: string, pattern: string): boolean => {
  const normalizedHost = normalizeHost(host)
  const normalizedPattern = normalizeHost(pattern)
  return normalizedHost === normalizedPattern || normalizedHost.endsWith(`.${normalizedPattern}`)
}

const isPrivateIPv4 = (host: string): boolean => {
  const parts = host.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false
  }
  const [a, b] = parts
  if (a === undefined || b === undefined) return false
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

const isPrivateIPv6 = (host: string): boolean => {
  const normalized = normalizeHost(host)
  return (
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe80:')
  )
}

const isBlockedPrivateHost = (host: string): boolean => {
  const normalized = normalizeHost(host)
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '0' ||
    normalized === '0.0.0.0'
  ) {
    return true
  }
  const ipVersion = isIP(normalized)
  if (ipVersion === 4) return isPrivateIPv4(normalized)
  if (ipVersion === 6) return isPrivateIPv6(normalized)
  return false
}

export const assertCrawlUrlAllowed = (
  rawUrl: string,
  policy: CrawlSafetyPolicy = {},
): URL => {
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Crawler only accepts http(s) URLs.')
  }
  if (url.username || url.password) {
    throw new Error('Crawler URLs must not contain credentials.')
  }

  const host = normalizeHost(url.hostname)
  if (!policy.allowPrivateHosts && isBlockedPrivateHost(host)) {
    throw new Error(`Crawler URL host is not public: ${host}`)
  }
  if (policy.blockedHosts?.some((blocked) => hostMatches(host, blocked))) {
    throw new Error(`Crawler URL host is blocked: ${host}`)
  }
  if (policy.allowedHosts && !policy.allowedHosts.some((allowed) => hostMatches(host, allowed))) {
    throw new Error(`Crawler URL host is not in the allowlist: ${host}`)
  }

  url.hash = ''
  return url
}

const clampRequest = (
  input: z.infer<typeof CrawlToolInput>,
  options: CreateCrawlerToolOptions,
): CrawlRequest => {
  const url = assertCrawlUrlAllowed(input.url, options.safety).toString()
  const configuredMaxPages = options.maxPages ?? DEFAULT_MAX_PAGES
  const configuredMaxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH

  if (input.strategy === 'single') {
    return {
      url,
      purpose: input.purpose,
      strategy: 'single',
      maxPages: 1,
      maxDepth: 0,
      includeExternal: false,
      relevanceQuery: input.relevanceQuery,
    }
  }

  return {
    url,
    purpose: input.purpose,
    strategy: 'best_first',
    maxPages: Math.min(input.maxPages, configuredMaxPages),
    maxDepth: Math.min(Math.max(input.maxDepth, 1), configuredMaxDepth),
    includeExternal: input.includeExternal,
    relevanceQuery: input.relevanceQuery,
  }
}

const hashContent = (page: CrawlPage): string | undefined => {
  const content = page.markdown ?? page.html
  return content ? createHash('sha256').update(content).digest('hex') : undefined
}

const pageWithHash = (page: CrawlPage): CrawlPage => ({
  ...page,
  contentHash: page.contentHash ?? hashContent(page),
})

export const formatCrawlToolOutput = (
  result: CrawlResult,
  options: { maxCharsPerPage?: number } = {},
): string => {
  const maxChars = options.maxCharsPerPage ?? DEFAULT_MAX_CHARS_PER_PAGE
  const pages = result.pages.map(pageWithHash)
  return JSON.stringify(
    {
      kind: 'web_crawl_result',
      provider: result.provider,
      fetchedAt: result.fetchedAt,
      request: result.request,
      sourceCount: pages.length,
      sources: pages.map((page) => ({
        url: page.url,
        title: page.title,
        depth: page.depth,
        statusCode: page.statusCode,
        success: page.success,
        error: page.error,
        contentHash: page.contentHash,
      })),
      pages: pages.map((page) => ({
        url: page.url,
        title: page.title,
        depth: page.depth,
        statusCode: page.statusCode,
        success: page.success,
        error: page.error,
        markdown: page.markdown ? truncate(page.markdown, maxChars) : undefined,
        extractedContent: page.extractedContent,
        links: page.links,
        metadata: page.metadata,
      })),
    },
    null,
    2,
  )
}

export const createCrawlerTool = (
  client: CrawlerClient,
  options: CreateCrawlerToolOptions = {},
): ToolDefinition =>
  defineTool({
    name: options.name ?? 'web_crawl',
    description:
      options.description ??
      'Crawl a public website through the configured crawler provider and return markdown with source hashes/provenance.',
    effect: 'read',
    input: CrawlToolInput,
    run: async (args) => {
      const request = clampRequest(args, options)
      const result = await client.crawl(request)
      const fetchedAt = result.fetchedAt || (options.now?.() ?? new Date()).toISOString()
      return formatCrawlToolOutput(
        { ...result, request, fetchedAt },
        { maxCharsPerPage: options.maxCharsPerPage },
      )
    },
  })

export type Crawl4AiClientOptions = {
  baseUrl: string
  endpoint?: string
  token?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  now?: () => Date
}

type JsonRecord = Record<string, unknown>

const asRecord = (value: unknown): JsonRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null

const getString = (record: JsonRecord, key: string): string | undefined => {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const getNumber = (record: JsonRecord, key: string): number | undefined => {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const markdownFrom = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value
  const record = asRecord(value)
  if (!record) return undefined
  return (
    getString(record, 'raw_markdown') ??
    getString(record, 'fit_markdown') ??
    getString(record, 'markdown') ??
    getString(record, 'content')
  )
}

const collectRawPages = (payload: unknown): readonly unknown[] => {
  if (Array.isArray(payload)) return payload
  const record = asRecord(payload)
  if (!record) return []

  for (const key of ['results', 'pages', 'data']) {
    const value = record[key]
    if (Array.isArray(value)) return value
  }

  for (const key of ['result', 'data']) {
    const value = record[key]
    if (asRecord(value)) return [value]
  }

  return [record]
}

const normalizePage = (raw: unknown, fallbackUrl: string): CrawlPage => {
  const record = asRecord(raw)
  if (!record) {
    return { url: fallbackUrl, success: false, error: 'Crawler returned a non-object page result.' }
  }

  const metadata = asRecord(record.metadata) ?? undefined
  const url = getString(record, 'url') ?? getString(record, 'final_url') ?? fallbackUrl
  const success = typeof record.success === 'boolean' ? record.success : !getString(record, 'error_message')
  const markdown = markdownFrom(record.markdown)
  const extractedContent = record.extracted_content ?? record.extractedContent

  return {
    url,
    title: getString(record, 'title') ?? (metadata ? getString(metadata, 'title') : undefined),
    markdown,
    html: getString(record, 'html') ?? getString(record, 'cleaned_html'),
    extractedContent,
    links: record.links,
    metadata,
    depth: metadata ? getNumber(metadata, 'depth') : undefined,
    statusCode: getNumber(record, 'status_code') ?? getNumber(record, 'status'),
    success,
    error: getString(record, 'error_message') ?? getString(record, 'error'),
  }
}

const keywordsFor = (query: string | undefined): readonly string[] | undefined => {
  if (!query) return undefined
  const keywords = query
    .split(/[,\s]+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 3)
    .slice(0, 20)
  return keywords.length > 0 ? keywords : undefined
}

export const buildCrawl4AiPayload = (request: CrawlRequest): JsonRecord => {
  const params: JsonRecord = { stream: false }
  if (request.strategy === 'best_first') {
    const strategyParams: JsonRecord = {
      max_depth: request.maxDepth,
      include_external: request.includeExternal,
      max_pages: request.maxPages,
    }
    const keywords = keywordsFor(request.relevanceQuery ?? request.purpose)
    if (keywords) {
      strategyParams.url_scorer = {
        type: 'KeywordRelevanceScorer',
        params: { keywords, weight: 0.7 },
      }
    }
    params.deep_crawl_strategy = {
      type: 'BestFirstCrawlingStrategy',
      params: strategyParams,
    }
  }

  return {
    urls: [request.url],
    crawler_config: {
      type: 'CrawlerRunConfig',
      params,
    },
  }
}

const endpointUrl = (baseUrl: string, endpoint: string): string => {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return new URL(endpoint.replace(/^\//, ''), base).toString()
}

export const createCrawl4AiClient = (options: Crawl4AiClientOptions): CrawlerClient => {
  const fetchImpl = options.fetchImpl ?? fetch
  const endpoint = endpointUrl(options.baseUrl, options.endpoint ?? '/crawl')

  return {
    async crawl(request) {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: JSON.stringify(buildCrawl4AiPayload(request)),
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      })

      const text = await response.text()
      const payload = text ? (JSON.parse(text) as unknown) : null
      if (!response.ok) {
        throw new Error(`Crawl4AI returned ${response.status}: ${text.slice(0, 300)}`)
      }

      const pages = collectRawPages(payload).map((page) => normalizePage(page, request.url))
      return {
        request,
        fetchedAt: (options.now?.() ?? new Date()).toISOString(),
        pages,
        provider: 'crawl4ai',
        raw: payload,
      }
    },
  }
}
