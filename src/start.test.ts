import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OTHER_SITE_REFUSED, ownPagesRoute } from './ownPages'
import { APP_UPDATED, UNREACHABLE, isFinalError, startInstance, workspaceFetch } from './start'

const reply = (status: number, type: string | null) =>
  new Response(status === 204 ? null : 'x', { status, headers: type ? { 'content-type': type } : {} })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

type Middleware = { options: { server: (ctx: unknown) => Promise<Response> } }

/** Runs a middleware on a call to this address, as the server would: by default the first request middleware. */
async function call(
  headers: Record<string, string>,
  { url = 'http://hq.example.com/_serverFn/x', handlerType = 'serverFn', method = 'POST', middleware = undefined as Middleware | undefined } = {},
) {
  const options = await startInstance.getOptions()
  const [first] = options.requestMiddleware as unknown as [Middleware]
  return (middleware ?? first).options.server({
    request: new Request(url, { method, headers }),
    pathname: new URL(url).pathname,
    context: {},
    handlerType,
    next: async () => new Response('ran'),
  })
}

const refused = async (res: Response) => res.status === 403 && (await res.text()) === OTHER_SITE_REFUSED
const ran = async (res: Response) => res.status === 200 && (await res.text()) === 'ran'
const caddy = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hq.example.com' }

describe('server function calls from elsewhere', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it("lets this copy's own pages through", async () => {
    expect(await ran(await call({ 'sec-fetch-site': 'same-origin', origin: 'http://hq.example.com' }))).toBe(true)
    expect(await ran(await call({ 'sec-fetch-site': 'same-origin' }, { method: 'GET' }))).toBe(true)
  })

  it('refuses another site, and a sibling subdomain, which counts as the same site', async () => {
    expect(await refused(await call({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }))).toBe(true)
    expect(await refused(await call({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.com' }))).toBe(true)
    expect(await refused(await call({ 'sec-fetch-site': 'cross-site' }, { method: 'GET' }))).toBe(true)
  })

  it('refuses a call that says nothing about where it came from', async () => {
    expect(await refused(await call({}))).toBe(true)
  })

  it('goes by Origin and Referer for a browser with no Sec-Fetch-Site, behind a proxy or not', async () => {
    expect(await ran(await call({ origin: 'http://hq.example.com' }))).toBe(true)
    // Behind Caddy the request reads http://, where the browser used https.
    expect(await ran(await call({ ...caddy, origin: 'https://hq.example.com' }))).toBe(true)
    expect(await ran(await call({ ...caddy, referer: 'https://hq.example.com/marketing/lists' }))).toBe(true)
    const others: Record<string, string>[] = [
      { origin: 'https://evil.example' },
      { origin: 'http://hq.example.com.evil.example' },
      { referer: 'https://other.example.com/page' },
      // A plain http page on the same name isn't the https site.
      { origin: 'http://hq.example.com' },
    ]
    for (const bad of others) {
      expect(await refused(await call({ ...caddy, ...bad }))).toBe(true)
    }
  })

  it('takes the first entry when proxies are chained', async () => {
    expect(await ran(await call({ 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'hq.example.com, inner', origin: 'https://hq.example.com' }))).toBe(true)
  })

  it('accepts PUBLIC_URL, for a proxy that changes the Host', async () => {
    vi.stubEnv('PUBLIC_URL', 'https://crm.example.com/')
    expect(await ran(await call({ origin: 'https://crm.example.com' }, { url: 'http://app:3000/_serverFn/x' }))).toBe(true)
  })

  it('leaves routes to themselves: the public and token ones are called from elsewhere', async () => {
    const elsewhere = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }
    expect(await ran(await call(elsewhere, { url: 'http://hq.example.com/api/subscribe', handlerType: 'router' }))).toBe(true)
  })
})

describe('routes that go by the session cookie', () => {
  const route = { url: 'http://hq.example.com/api/uploads/', handlerType: 'router', middleware: ownPagesRoute as unknown as Middleware }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it("lets this copy's own pages through", async () => {
    expect(await ran(await call({ 'sec-fetch-site': 'same-origin' }, route))).toBe(true)
    expect(await ran(await call({ ...caddy, origin: 'https://hq.example.com' }, route))).toBe(true)
  })

  it('refuses anywhere else, as JSON, which is what their callers read', async () => {
    const res = await call({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.com' }, route)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: OTHER_SITE_REFUSED })
  })

  it('is on every one of them that changes anything, so a new one fails here until it is', () => {
    const routes = (readdirSync('src/routes', { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
    const sources = routes.map((file) => readFileSync(join('src/routes', file), 'utf8'))
    const byCookie = sources.filter((source) => source.includes('requireAuth') && /\b(POST|PUT|PATCH|DELETE):/.test(source))
    expect(byCookie.length).toBeGreaterThanOrEqual(4)
    for (const source of byCookie) expect(source).toContain('middleware: [ownPagesRoute]')
  })
})

const POST = { method: 'POST' }

describe('workspaceFetch', () => {
  it("passes the app's own replies through, errors included", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(500, 'application/json')))
    expect((await workspaceFetch('/_serverFn/x')).status).toBe(500)
  })

  it('says a change could not reach the workspace, without sending it again, for a dropped connection or a proxy error page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(workspaceFetch('/_serverFn/x', POST)).rejects.toThrow(UNREACHABLE)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 502 })))
    await expect(workspaceFetch('/_serverFn/x', POST)).rejects.toThrow(UNREACHABLE)
    vi.stubGlobal('fetch', vi.fn(async () => reply(502, 'text/plain')))
    await expect(workspaceFetch('/_serverFn/x', POST)).rejects.toThrow(UNREACHABLE)
    vi.stubGlobal('fetch', vi.fn(async () => reply(503, 'text/html; charset=utf-8')))
    await expect(workspaceFetch('/_serverFn/x', POST)).rejects.toThrow(UNREACHABLE)
  })

  it('waits for a restarting workspace before a read gives up, and sends a change only once', async () => {
    const fetch = vi.fn(async () => (fetch.mock.calls.length < 3 ? reply(502, 'text/plain') : reply(200, 'application/json')))
    vi.stubGlobal('fetch', fetch)
    const wait = vi.fn(async (_ms: number) => {})
    expect((await workspaceFetch('/_serverFn/x', { method: 'GET' }, wait)).status).toBe(200)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000])

    fetch.mockClear()
    vi.stubGlobal('fetch', vi.fn(async () => reply(502, 'text/plain')))
    await expect(workspaceFetch('/_serverFn/x', POST, wait)).rejects.toThrow(UNREACHABLE)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('stops waiting on a read after 30 seconds', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const wait = vi.fn(async (ms: number) => void (now += ms))
    await expect(workspaceFetch('/_serverFn/x', undefined, wait)).rejects.toThrow(UNREACHABLE)
    expect(now).toBeLessThanOrEqual(30_000)
    expect(now).toBeGreaterThan(20_000)
    // So React Query doesn't put it through the same wait three more times.
    const gaveUp = await workspaceFetch('/_serverFn/x', undefined, wait).catch((err) => err)
    expect(isFinalError(gaveUp)).toBe(true)
    expect(isFinalError(await workspaceFetch('/_serverFn/x', POST).catch((err) => err))).toBe(false)
  })

  it("says the app was updated when the server doesn't have the function a page calls", async () => {
    vi.stubGlobal('window', new EventTarget())
    const heard = vi.fn()
    window.addEventListener('app-updated', heard)
    const unknown = () => new Response('{"status":500,"unhandled":true,"message":"HTTPError"}', { status: 500, headers: { 'content-type': 'application/json' } })
    vi.stubGlobal('fetch', vi.fn(async () => unknown()))
    await expect(workspaceFetch('/_serverFn/x', POST)).rejects.toThrow(APP_UPDATED)
    expect(heard).toHaveBeenCalledTimes(1)
    // A function's own error is serialized, and stays the function's.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"t":25}', { status: 500, headers: { 'content-type': 'application/json', 'x-tss-serialized': 'true' } })))
    expect((await workspaceFetch('/_serverFn/x', POST)).status).toBe(500)
  })

  it('lets a cancelled request stay cancelled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    await expect(workspaceFetch('/_serverFn/x')).rejects.toThrow('aborted')
  })
})
