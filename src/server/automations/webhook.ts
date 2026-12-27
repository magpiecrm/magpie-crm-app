// An automation's webhook: the run, as JSON, POSTed to an address someone in
// the workspace gave. Only https, only to a name whose addresses are all
// public (never this server's own network), never following a redirect.

import { isPublicUrl } from '../prospecting/publicPage'

const TIMEOUT_MS = 10_000
/** Of an answer, kept for later steps: the first 16 KB. */
const MAX_ANSWER = 16 * 1024

export type Resolve = (host: string) => Promise<string[]>

/** Why this address can't be a webhook, or null when it can (before looking it up). */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'Give the full address, starting https://'
  }
  if (url.protocol !== 'https:') return 'The address must start https://'
  if (url.username || url.password) return "The address can't have a name or password in it"
  return null
}

export async function postWebhook(raw: string, payload: unknown, deps: { fetchImpl?: typeof fetch; resolve?: Resolve } = {}): Promise<{ ok: true; status: number; body: unknown } | { ok: false; problem: string }> {
  const problem = webhookUrlProblem(raw)
  if (problem) return { ok: false, problem }
  const url = new URL(raw)
  if (!(await isPublicUrl(url, deps.resolve))) return { ok: false, problem: `${url.hostname} isn't a public address` }
  let res: Response
  try {
    res = await (deps.fetchImpl ?? fetch)(url.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'user-agent': 'MagpieCRM-Automations/1.0' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    const timedOut = (err as Error)?.name === 'TimeoutError'
    return { ok: false, problem: timedOut ? `${url.hostname} didn't answer within ${TIMEOUT_MS / 1000} seconds` : `Couldn't reach ${url.hostname}` }
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, problem: `${url.hostname} redirected it: give the address it ends up at` }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, problem: `${url.hostname} answered ${res.status}` }
  }
  const text = await readCapped(res, MAX_ANSWER)
  let body: unknown = text
  if (/json/i.test(res.headers.get('content-type') ?? '') || /^\s*[[{]/.test(text)) {
    try {
      body = JSON.parse(text)
    } catch {
      // Cut short or not JSON after all: kept as text.
    }
  }
  return { ok: true, status: res.status, body }
}

/** The first `max` bytes of an answer, as text. */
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
  } catch {
    // What arrived is what there is.
  } finally {
    await reader.cancel().catch(() => {})
  }
  const all = new Uint8Array(Math.min(size, max))
  let at = 0
  for (const c of chunks) {
    const part = c.subarray(0, Math.max(0, all.length - at))
    all.set(part, at)
    at += part.length
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all)
}
