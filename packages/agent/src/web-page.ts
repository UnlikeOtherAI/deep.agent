import { createHash } from 'node:crypto'

import { convert } from 'html-to-text'

import { abortableWebWork, publicWebTransport, publicWebUrl, WEB_RESPONSE_BYTES, type WebTransport } from './web-transport.js'

export type WebPage = {
  requestedUrl: string
  url: string
  status: number
  contentType: string
  fetchedAt: string
  contentHash: string
  text: string
  responseTruncated: boolean
}

export type WebPageOptions = {
  /** Host-owned transport. Never supplied by model arguments. */
  transport?: WebTransport
  signal?: AbortSignal
  now?: () => Date
}

/** Conservative cleanup: retain article headers, footnotes, caveats and citations. */
export const cleanWebHtml = (html: string, url: string): string => convert(html, {
  wordwrap: false,
  formatters: {
    sourceLink: (element, walk, builder) => {
      walk(element.children, builder)
      const attributes: unknown = element.attribs
      if (!attributes || typeof attributes !== 'object') return
      const href = (attributes as Record<string, unknown>).href
      if (typeof href !== 'string' || !href.trim()) return
      try {
        const target = new URL(href, url)
        if (!['http:', 'https:', 'mailto:', 'tel:'].includes(target.protocol)) return
        const child = element.children.length === 1 ? element.children[0] : undefined
        const label: unknown = child?.type === 'text' ? child.data : undefined
        if (label !== target.href) builder.addInline(` [${target.href}]`)
      } catch { /* A malformed target must not erase the visible label. */ }
    },
  },
  selectors: [
    { selector: 'nav', format: 'skip' },
    { selector: '[hidden]', format: 'skip' },
    { selector: '[aria-hidden="true"]', format: 'skip' },
    { selector: 'template', format: 'skip' },
    { selector: 'form', format: 'block' },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({ selector, options: { uppercase: false } })),
    { selector: 'a', format: 'sourceLink' },
  ],
})

/** Local extraction only: no browser, model call, OCR or crawler service. */
export const readWebPage = async (input: string, options: WebPageOptions = {}): Promise<WebPage> => {
  const requestedUrl = publicWebUrl(input).href
  const signal = AbortSignal.any([
    AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : []),
  ])
  signal.throwIfAborted()
  const response = await abortableWebWork((options.transport ?? publicWebTransport)(new URL(requestedUrl), signal), signal)
  signal.throwIfAborted()
  const url = publicWebUrl(response.url).href
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Web page returned HTTP ${response.status}.`)
  }
  const mime = response.contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  const html = mime === 'text/html' || mime === 'application/xhtml+xml'
  if (!html && !mime.startsWith('text/') && !['application/json', 'application/xml'].includes(mime)) {
    throw new Error(`Unsupported public web content type: ${mime}.`)
  }
  const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(response.contentType)?.[1] ?? 'utf-8'
  const bytes = response.body.subarray(0, WEB_RESPONSE_BYTES)
  const decoded = new TextDecoder(charset).decode(bytes)
  const text = html ? cleanWebHtml(decoded, url) : decoded
  signal.throwIfAborted()
  return { requestedUrl, url, status: response.status, contentType: response.contentType,
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    contentHash: createHash('sha256').update(text).digest('hex'),
    responseTruncated: response.responseTruncated || response.body.byteLength > WEB_RESPONSE_BYTES, text }
}
