import { describe, expect, it } from 'vitest'
import { isPublicUrl, readPublicPage } from './publicPage'

const publicDns = async () => ['93.184.216.34']
const html = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const same = (host: string) => host.endsWith('larkspurlabs.co.uk')

describe('isPublicUrl', () => {
  it('takes a name on the internet over http(s)', async () => {
    expect(await isPublicUrl(new URL('https://www.larkspurlabs.co.uk/'), publicDns)).toBe(true)
  })

  it('refuses private addresses, numbers for a name, odd ports and other schemes', async () => {
    expect(await isPublicUrl(new URL('https://intranet.larkspurlabs.co.uk/'), async () => ['10.0.0.4'])).toBe(false)
    expect(await isPublicUrl(new URL('https://mixed.larkspurlabs.co.uk/'), async () => ['93.184.216.34', '127.0.0.1'])).toBe(false)
    expect(await isPublicUrl(new URL('http://127.0.0.1/'), publicDns)).toBe(false)
    expect(await isPublicUrl(new URL('http://[::1]/'), publicDns)).toBe(false)
    expect(await isPublicUrl(new URL('https://www.larkspurlabs.co.uk:8443/'), publicDns)).toBe(false)
    expect(await isPublicUrl(new URL('ftp://www.larkspurlabs.co.uk/'), publicDns)).toBe(false)
    expect(await isPublicUrl(new URL('https://nas.local/'), publicDns)).toBe(false)
    expect(await isPublicUrl(new URL('https://gone.larkspurlabs.co.uk/'), async () => [])).toBe(false)
  })
})

describe('readPublicPage', () => {
  it('reads a page, following redirects on the same site', async () => {
    const seen: string[] = []
    const fetchImpl = (async (url: string) => {
      seen.push(url)
      return url === 'https://larkspurlabs.co.uk/' ? html('', 301, { location: 'https://www.larkspurlabs.co.uk/' }) : html('<p>Hello</p>')
    }) as unknown as typeof fetch
    const a = await readPublicPage('https://larkspurlabs.co.uk/', same, { fetchImpl, resolve: publicDns })
    expect(a.page).toEqual({ url: 'https://www.larkspurlabs.co.uk/', html: '<p>Hello</p>' })
    expect(seen).toEqual(['https://larkspurlabs.co.uk/', 'https://www.larkspurlabs.co.uk/'])
  })

  it('gives back where a redirect off the site went, without going there', async () => {
    const fetchImpl = (async () => html('', 302, { location: 'https://jobs.lever.co/larkspur' })) as unknown as typeof fetch
    expect(await readPublicPage('https://www.larkspurlabs.co.uk/careers', same, { fetchImpl, resolve: publicDns })).toEqual({ page: null, offSite: 'https://jobs.lever.co/larkspur' })
  })

  it('never connects to a private address, even by a redirect', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return html('', 302, { location: 'https://admin.larkspurlabs.co.uk/' })
    }) as unknown as typeof fetch
    const resolve = async (host: string) => (host.startsWith('admin.') ? ['192.168.1.1'] : ['93.184.216.34'])
    expect(await readPublicPage('https://www.larkspurlabs.co.uk/', same, { fetchImpl, resolve })).toEqual({ page: null })
    expect(calls).toBe(1)
  })

  it('reads only HTML, and only so much of it', async () => {
    const pdf = (async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })) as unknown as typeof fetch
    expect((await readPublicPage('https://www.larkspurlabs.co.uk/', same, { fetchImpl: pdf, resolve: publicDns })).page).toBeNull()
    const big = (async () => html('x'.repeat(5000))) as unknown as typeof fetch
    expect((await readPublicPage('https://www.larkspurlabs.co.uk/', same, { fetchImpl: big, resolve: publicDns, maxBytes: 100 })).page?.html.length).toBe(100)
  })

  it('stops after a few redirects', async () => {
    let n = 0
    const fetchImpl = (async () => html('', 302, { location: `https://www.larkspurlabs.co.uk/${++n}` })) as unknown as typeof fetch
    expect(await readPublicPage('https://www.larkspurlabs.co.uk/', same, { fetchImpl, resolve: publicDns })).toEqual({ page: null })
    expect(n).toBe(5)
  })
})
