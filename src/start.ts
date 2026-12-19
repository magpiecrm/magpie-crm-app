// TanStack Start options. Server function calls from the browser go through
// `workspaceFetch`, so a workspace that's restarting (after an update) or
// can't be reached says so, instead of the framework's "Invariant failed".
// A read (a GET server function) waits for it to come back first; a change
// never goes twice, as it may have reached the server before the line dropped.
// A page left open over an update that calls a function the new version
// doesn't have says the app was updated and offers a reload.
//
// A view-only session (see viewOnly.ts) is refused here, before anything else
// runs: every server function that isn't a GET, and every other request that
// isn't a GET, so whatever is added later is covered without saying so. Which
// session a request has is always read from its cookie, never from middleware
// context, which the browser can add to.
//
// Server functions answer this copy's own pages and nothing else (ownPages.ts).

import { createMiddleware, createStart } from '@tanstack/react-start'
import { ownPagesFunctions } from './ownPages'
import { VIEW_ONLY_REFUSED, VIEW_ONLY_REFUSED_EVENT, viewOnlyMayCall } from './viewOnly'

export const UNREACHABLE = "Couldn't reach your workspace. It may be restarting after an update: wait a few seconds and try again."

/** Said when a page from before an update calls a server function the new version doesn't have. */
export const APP_UPDATED = 'The app has been updated since this page was opened: reload the page to carry on.'
export const APP_UPDATED_EVENT = 'app-updated'

/** How long a read waits for a restarting workspace, trying again in between. */
const READ_RETRY_MS = 30_000
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** One try: a dropped connection or a proxy's error page becomes UNREACHABLE. */
async function fetchOnce(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(input, init)
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    throw new Error(UNREACHABLE)
  }
  const type = res.headers.get('content-type') ?? ''
  // The app's own replies, errors included, are JSON (or its framed stream).
  if (!type || (res.status >= 502 && res.status <= 504 && !/json|tss/i.test(type))) throw new Error(UNREACHABLE)
  if (await isUnknownFunction(res)) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(APP_UPDATED_EVENT))
    throw new Error(APP_UPDATED)
  }
  return res
}

/**
 * The server's answer to a function ID it doesn't have: a 500 outside the
 * function's own error handling, so without the `x-tss-serialized` header
 * every error a function throws carries. The page is older than the app.
 */
async function isUnknownFunction(res: Response): Promise<boolean> {
  if (res.status !== 500 || res.headers.has('x-tss-serialized') || !/json/i.test(res.headers.get('content-type') ?? '')) return false
  const body = await res.clone().json().catch(() => null)
  return body?.unhandled === true
}

/**
 * Fetch for server function calls. A dropped connection, or a reply that
 * isn't from the app (a proxy's error page while the workspace restarts:
 * no content type, or a 502-504 that isn't the app's JSON), becomes
 * UNREACHABLE. A GET is tried again for up to READ_RETRY_MS first, as reads
 * change nothing (its error then says it `waited`); anything else is tried once.
 */
export async function workspaceFetch(input: RequestInfo | URL, init?: RequestInit, wait: (ms: number) => Promise<void> = pause): Promise<Response> {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (method !== 'GET') return fetchOnce(input, init)
  const until = Date.now() + READ_RETRY_MS
  for (let gap = 1000; ; gap = Math.min(gap * 2, 5000)) {
    try {
      return await fetchOnce(input, init)
    } catch (err) {
      if ((err as Error)?.message !== UNREACHABLE || init?.signal?.aborted) throw err
      if (Date.now() + gap > until) throw Object.assign(err as Error, { waited: true })
      await wait(gap)
    }
  }
}

/** Whether asking again straight away is pointless: the page is out of date, or a read has already waited its 30 seconds. */
export const isFinalError = (err: unknown) => (err as Error)?.message === APP_UPDATED || (err as { waited?: boolean })?.waited === true

const viewOnlyFunctions = createMiddleware({ type: 'function' })
  .client(async ({ next }) => {
    try {
      return await next()
    } catch (err) {
      if (typeof window !== 'undefined' && (err as Error)?.message === VIEW_ONLY_REFUSED) window.dispatchEvent(new Event(VIEW_ONLY_REFUSED_EVENT))
      throw err
    }
  })
  .server(async ({ next, method, serverFnMeta }) => {
    if (viewOnlyMayCall(method, serverFnMeta)) return next()
    const { inViewOnlySession } = await import('./server/auth.server')
    if (inViewOnlySession()) throw new Error(VIEW_ONLY_REFUSED)
    return next()
  })

const viewOnlyRoutes = createMiddleware().server(async ({ next, request, handlerType }) => {
  if (handlerType !== 'router' || request.method === 'GET' || request.method === 'HEAD' || !request.headers.has('cookie')) return next()
  const { isViewOnly, sessionFrom } = await import('./server/auth.server')
  if (isViewOnly(sessionFrom(request))) return Response.json({ error: VIEW_ONLY_REFUSED }, { status: 403 })
  return next()
})

export const startInstance = createStart(() => ({
  serverFns: { fetch: workspaceFetch },
  functionMiddleware: [viewOnlyFunctions],
  requestMiddleware: [ownPagesFunctions, viewOnlyRoutes],
}))
