import { lookup } from 'node:dns/promises'
import { request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'

import ipaddr from 'ipaddr.js'

export const WEB_RESPONSE_BYTES = 512_000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type WebResponse = {
  url: string
  status: number
  contentType: string
  body: Uint8Array
  responseTruncated: boolean
}

/** Trusted host adapter: enforce public egress, redirects and the byte limit. */
export type WebTransport = (url: URL, signal: AbortSignal) => Promise<WebResponse>

export const abortableWebWork = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
  signal.throwIfAborted()
  let onAbort: () => void = () => undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Web gathering cancelled.'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try { return await Promise.race([work, aborted]) }
  finally { signal.removeEventListener('abort', onAbort) }
}

export const publicWebUrl = (input: string): URL => {
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Public web gathering requires an http(s) URL without credentials.')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || (isIP(hostname) && !isPublicAddress(hostname))) {
    throw new Error('Private or local web addresses are not allowed.')
  }
  url.hash = ''
  return url
}

export const isPublicAddress = (address: string): boolean => {
  try {
    return ipaddr.process(address).range() === 'unicast'
  } catch {
    return false
  }
}

type Address = { address: string; family: number }
export type WebResolver = (hostname: string) => Promise<Address[]>

/** Every dial uses exactly the DNS answers checked here, including redirects. */
export const resolvePublicWebAddresses = async (
  url: URL,
  resolve: WebResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<Address[]> => {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await resolve(hostname)
  if (!addresses.length || addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new Error('Web host resolved to a private, local or special-use address.')
  }
  return addresses
}

type WebDial = (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest
type TransportOptions = { resolve?: WebResolver; dial?: WebDial }

const requestPage = async (url: URL, signal: AbortSignal, options: TransportOptions): Promise<{
  response: IncomingMessage
  status: number
}> => {
  const addresses = await abortableWebWork(resolvePublicWebAddresses(url, options.resolve), signal)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const dial = options.dial ?? ((target, settings, callback) =>
      (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, settings, callback))
    const request = dial(url, {
      method: 'GET', signal, agent: false,
      headers: { accept: 'text/html, text/plain, application/xhtml+xml', 'accept-encoding': 'identity' },
      lookup: (_hostname, options, callback) => {
        const first = addresses[0]!
        if (options.all) callback(null, addresses)
        else callback(null, first.address, first.family)
      },
    }, (response) => resolve({ response, status: response.statusCode ?? 0 }))
    request.on('error', reject)
    request.end()
  })
}

export const createPublicWebTransport = (options: TransportOptions = {}): WebTransport => async (initialUrl, signal) => {
  let url = publicWebUrl(initialUrl.href)
  for (let hop = 0; hop <= 5; hop += 1) {
    const { response, status } = await requestPage(url, signal, options)
    if (REDIRECT_STATUSES.has(status)) {
      const location = response.headers.location
      response.destroy()
      if (!location) throw new Error(`HTTP ${status} redirect has no location.`)
      url = publicWebUrl(new URL(location, url).href)
      continue
    }
    if (status < 200 || status >= 300) {
      response.destroy()
      throw new Error(`Web page returned HTTP ${status}.`)
    }
    const encoding = response.headers['content-encoding']
    if (encoding && encoding !== 'identity') {
      response.destroy()
      throw new Error(`Unsupported web response encoding: ${encoding}.`)
    }
    const chunks: Buffer[] = []
    let bytes = 0
    let responseTruncated = false
    for await (const raw of response) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array)
      const available = WEB_RESPONSE_BYTES - bytes
      chunks.push(chunk.subarray(0, available))
      bytes += Math.min(chunk.length, available)
      if (chunk.length > available) {
        responseTruncated = true
        response.destroy()
        break
      }
    }
    return { url: url.href, status, contentType: response.headers['content-type'] ?? 'text/html',
      body: Buffer.concat(chunks), responseTruncated }
  }
  throw new Error('Too many public web redirects.')
}

export const publicWebTransport = createPublicWebTransport()
