// Reads a page of a company's own website, for what it links to (jobBoards.ts).
//
// The address comes from a search result or a workspace, so it's only read
// where it's on the internet: a name (never an address typed as numbers)
// whose every address is public, over the usual ports, checked again at each
// redirect. A redirect to another site isn't followed: where it went is
// given back, since a careers page that sends you to a job board says which
// board. Only HTML, only the first MAX_BYTES of it.
//
// The name is looked up here and again by fetch, so a name that changes its
// answer in between could still reach a private address; what comes back is
// only searched for links, never shown or passed on.

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isPrivateAddress } from '../publicAddress'

export interface PublicPage {
  /** Where the page was read from, after redirects on the same site. */
  url: string
  html: string
}

export interface PageAnswer {
  page: PublicPage | null
  /** Where a redirect to another site pointed, not followed. */
  offSite?: string
}

export interface PageDeps {
  fetchImpl?: typeof fetch
  resolve?: (host: string) => Promise<string[]>
  timeoutMs?: number
  maxBytes?: number
}

const MAX_BYTES = 1_000_000
const MAX_REDIRECTS = 4
const TIMEOUT_MS = 8_000
const USER_AGENT = 'Mozilla/5.0 (compatible; MagpieCRM/1.0; +https://magpiecrm.com)'

const resolveAll = async (host: string) => (await lookup(host, { all: true })).map((r) => r.address)

/** Whether a URL is one we'll connect to: http(s), the usual port, a name with only public addresses. */
export async function isPublicUrl(url: URL, resolve: (host: string) => Promise<string[]> = resolveAll): Promise<boolean> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.port && url.port !== '443' && url.port !== '80') return false
  if (url.username || url.password) return false
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host.includes('.') || isIP(host) || /\.(local|internal|localhost|lan|home|corp)$/i.test(host)) return false
  const addresses = await resolve(host).catch(() => [] as string[])
  return addresses.length > 0 && !addresses.some(isPrivateAddress)
}

/** The first `max` bytes of a body, as text. */
async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < max) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(value)
      size += value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const all = new Uint8Array(Math.min(size, max))
  let at = 0
  for (const c of chunks) {
    const part = c.subarray(0, Math.max(0, all.length - at))
    all.set(part, at)
    at += part.length
    if (at >= all.length) break
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all)
}

/**
 * A page of the site `sameSite` says is the company's, or where a redirect
 * off it pointed. Null page for anything else: an address that isn't
 * public, an error, not HTML.
 */
export async function readPublicPage(start: string, sameSite: (host: string) => boolean, deps: PageDeps = {}): Promise<PageAnswer> {
  const doFetch = deps.fetchImpl ?? fetch
  let url: URL
  try {
    url = new URL(start)
  } catch {
    return { page: null }
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!sameSite(url.hostname.toLowerCase())) return { page: null, offSite: url.toString() }
    if (!(await isPublicUrl(url, deps.resolve))) return { page: null }
    let res: Response
    try {
      res = await doFetch(url.toString(), {
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
        signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
      })
    } catch {
      return { page: null }
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => {})
      if (!location) return { page: null }
      try {
        url = new URL(location, url)
      } catch {
        return { page: null }
      }
      continue
    }
    if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel().catch(() => {})
      return { page: null }
    }
    return { page: { url: url.toString(), html: await readCapped(res, deps.maxBytes ?? MAX_BYTES) } }
  }
  return { page: null }
}
