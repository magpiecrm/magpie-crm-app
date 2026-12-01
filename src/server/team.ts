// Teammates where the host runs sign-in (PASSWORD_LOGIN=off, e.g. MagpieCRM
// Cloud). Getting in there takes two things: the person in this workspace's
// organisation at the host's sign-in, and their email as a user of this copy,
// which a sign-in link is refused without (signInLink.ts). So inviting someone
// asks the host first, then adds them here, and gives back the link they sign
// in at. Nothing is emailed: whoever invites them sends the link themselves.
//
//   {REACHER_URL}/v1/team/*  (x-reacher-secret)  — the host's team.ts
//
// This copy's users are the list, and the limit on how many is held to here.
// A host that doesn't answer /v1/team offers none of this, and Settings says
// what it always did.

import crypto from 'crypto'
import { db, hashPassword } from './db'
import { env } from './env'

type HostCall = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>

/** A request to the host's team service, with this copy's verification token. */
const hostApi: HostCall = async (method, path, body) => {
  const url = env.reacher.url()
  const secret = env.reacher.secret()
  if (!url || !secret) return { status: 404, json: null }
  const res = await fetch(`${url}/v1/team${path}`, {
    method,
    headers: { 'x-reacher-secret': secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  return { status: res.status, json: res.status === 204 ? null : await res.json().catch(() => null) }
}

export interface TeamDeps {
  host?: HostCall
}

export interface TeamInvites {
  /** Whether people can be invited from this copy. */
  available: boolean
  /** The most people this workspace may have, counting everyone. */
  max: number
  /** The workspace's owner at the host, who is never removed here. Unknown from a host that doesn't say. */
  owner?: string
  /** Where everyone here signs in, to show again after an invite. */
  link?: string
}

const NONE: TeamInvites = { available: false, max: 0 }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ok = (status: number) => status >= 200 && status <= 299

/** Whether the host lets this copy invite people, and how many it may have. Never throws: no answer is "no". */
export async function teamInvites(deps: TeamDeps = {}): Promise<TeamInvites> {
  if (env.signIn.passwordLogin()) return NONE
  try {
    const { status, json } = await (deps.host ?? hostApi)('GET', '')
    if (!ok(status) || json?.available !== true) return NONE
    const max = Math.floor(Number(json.max))
    if (!(max > 0)) return NONE
    return {
      available: true,
      max,
      ...(typeof json.owner === 'string' && json.owner ? { owner: json.owner.trim().toLowerCase() } : {}),
      ...(typeof json.link === 'string' && json.link ? { link: json.link } : {}),
    }
  } catch {
    return NONE
  }
}

/**
 * Lets `email` in: the host adds them to this workspace's organisation, then
 * they become a user here. Returns the link they sign in at. A host that
 * refuses leaves nobody added; asked again for someone the host already has,
 * it says yes again.
 */
export function inviteTeammate(raw: string, deps: TeamDeps = {}): Promise<{ link: string }> {
  // One at a time: the limit is counted before the host is asked, so two at once would both get in.
  const next = queue.then(() => invite(raw, deps))
  queue = next.catch(() => undefined)
  return next
}

let queue: Promise<unknown> = Promise.resolve()

async function invite(raw: string, deps: TeamDeps): Promise<{ link: string }> {
  const email = raw.trim().toLowerCase()
  if (!EMAIL.test(email) || email.length > 254) throw new Error('Enter their email address.')
  const invites = await teamInvites(deps)
  if (!invites.available) throw new Error("People can't be added from here. Ask your hosting provider.")
  if (db.findUser(email)) throw new Error("They're already in this workspace.")
  if (db.getUsers().length >= invites.max) throw new Error(`This workspace can have up to ${invites.max} people. Remove someone to invite another.`)

  const { status, json } = await (deps.host ?? hostApi)('POST', '/members', { email })
  if (!ok(status) || typeof json?.link !== 'string') throw new Error(typeof json?.error === 'string' ? json.error : "They couldn't be added just now. Try again in a minute.")
  // A password nobody knows: they sign in at the host, and passwords are off here.
  db.addUser(email, hashPassword(crypto.randomBytes(32).toString('hex')))
  return { link: json.link }
}

/** Whether `email` is the workspace's owner at the host, who can't be removed from here. A host that doesn't say has none. */
export async function isOwner(email: string, deps: TeamDeps = {}): Promise<boolean> {
  const { owner } = await teamInvites(deps)
  return Boolean(owner) && owner === email.trim().toLowerCase()
}

/**
 * Tells the host someone has been removed here, so they're out of the
 * organisation too. They're already out of this copy by now, which is what
 * ends their access; false means the host wasn't told, which is safe to leave.
 */
export async function removeFromHost(email: string, deps: TeamDeps = {}): Promise<boolean> {
  try {
    const { status } = await (deps.host ?? hostApi)('DELETE', `/members/${encodeURIComponent(email.trim().toLowerCase())}`)
    // 404: a host with no team service, where there was nothing to tell.
    if (ok(status) || status === 404) return true
    console.warn(`[team] the host wasn't told of a removal: it answered ${status}`)
    return false
  } catch (err: any) {
    console.warn(`[team] the host wasn't told of a removal: ${err?.name ?? 'request failed'}`)
    return false
  }
}
