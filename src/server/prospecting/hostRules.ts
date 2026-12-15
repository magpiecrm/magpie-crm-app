// How this copy treats addresses that can't be verified: when a company's
// format counts as confirmed, and how campaigns hold unverified addresses
// back (guessedRecipients.ts). A hosted copy (PROSPECTING_MANAGED) reads them
// from its host, which sets them in its admin portal:
//
//   GET {REACHER_URL}/v1/prospecting  (x-reacher-secret)
//     → { rules, formatSharing, eventsPending, …, inboxWarmup }
//
// refreshed every 10 minutes by the email scheduler. Anywhere else, and until
// the host first answers, the defaults below apply.

import { env } from '../env'
import type { MailProvider } from './proxyRouter'

export interface ProspectingRules {
  /** Confidence at which a guess at a catch-all company is `format_confirmed`. */
  formatConfirmed: number
  /** Unverified addresses a campaign sends before holding the rest. */
  firstBatch: number
  /** Least time the rest are held for. */
  holdHours: number
  /** Hard-bounce share of the first batch above which the rest stay held. */
  maxBounceRate: number
}

export const DEFAULT_RULES: ProspectingRules = { formatConfirmed: 0.85, firstBatch: 50, holdHours: 1, maxBounceRate: 0.02 }

/** What the host said last. */
interface HostAnswer {
  rules: ProspectingRules
  /** Whether this copy takes part in sharing company email formats (sharedFormats.ts). */
  formatSharing: boolean
  /** Bounces from the host's mail server are still on their way to this copy. */
  eventsPending: boolean
  /** This copy's share of the host's verification, to pace its checks to (runtime.ts). */
  checks: CheckShare | null
  /** Daily sending limits the host has set for this copy itself, in place of the ramp (sendingLimits.ts). */
  sendLimits: SendLimits | null
  /** The host's shared database of business contacts (sharedPeople.ts); null when it has none, or it isn't open. */
  pool: SharedDatabase | null
  /** The host answers profile lookups at no cost to it, so a search looks everyone up rather than guessing employers (search.ts). */
  profileLookupsFree: boolean
  /** The host runs a web search this copy can use to find a company's website (webSearch.ts). */
  webSearch: boolean
  /** The host looks up hiring and funding signals for this copy's searches (companySignals.ts). */
  signals: boolean
  /** Small companies may be searched once with no job title (search.ts); on unless the host turns it off. */
  noTitleBatches: boolean
  /** A verified search's page goes on until it has the people asked for (verifiedPeopleSource.ts). */
  fillPage: boolean
  /**
   * Companies one round of a verified search may go inside (search.ts warmRound), where the host
   * searches each company once for all the job titles; null where it searches title by title.
   */
  companiesPerRound: number | null
  /** People are found by the host's web search of public LinkedIn profiles (webSource.ts) rather than SocialFetch's people search. */
  webPeopleSearch: boolean
  /** The host runs a verified people search (liscrape over OpenSERP): each person is confirmed against their live profile. Slower, streamed. */
  verifiedPeopleSearch: boolean
  /** The host's inbox warmup, when it's offered to this copy (inboxWarmup.ts). */
  inboxWarmup: InboxWarmup | null
  /** Inbox warmup that isn't on this copy's plan but can be added to it. */
  warmupPurchase: WarmupPurchase | null
}

export interface InboxWarmup {
  /** Senders this copy may warm at once (one, on a hosted plan). */
  maxSenders: number
  /**
   * How this copy's warming senders stand, for the sending ramp
   * (sendingLimits.ts): trouble when any is landing in spam or held by the
   * pool, healthy when all are doing well, null with none warming or too
   * little to go on.
   */
  signal: 'trouble' | 'healthy' | null
}

/** Inbox warmup as a paid add-on the plan doesn't have yet (Settings → Plan and billing). */
export interface WarmupPurchase {
  /** A month, already written in the plan's currency ("£5", "$7"). */
  price: string
  /** Warmup emails a day the sender works up to. */
  perDay: number
}

export interface SharedDatabase {
  /** Whether copies can join it now. */
  canJoin: boolean
  /** Whether searches here are told who it holds, and can be given their emails. */
  search: boolean
  /** Whether this copy sends it the verified contacts it saves from prospect search. */
  contributing: boolean
  /** The host has every copy contribute under its terms until someone there switches it off, rather than asking each to join. */
  byDefault: boolean
  /** The Contributor Terms contributing is under, and where to read them. */
  termsVersion: string
  termsUrl: string | null
}

/** Emails a day of each kind; a kind left out follows the ramp. */
export interface SendLimits {
  cold?: number
  optIn?: number
}

export interface CheckShare {
  perMinute: number
  perDay: number
  /** Per mail provider, what the host's IPs can take a minute, at most `perMinute`. */
  perProvider?: Record<MailProvider, number>
}

const TIMEOUT_MS = 5_000
// globalThis so the answer survives Vite's module re-evaluation on HMR.
const g = globalThis as { __hostRules?: HostAnswer }

const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : null)

function checkShareFrom(c: any): CheckShare | null {
  const perMinute = whole(c?.perMinute)
  const perDay = whole(c?.perDay)
  if (!perMinute || !perDay) return null
  const p = c?.perProvider
  const google = whole(p?.google)
  const microsoft = whole(p?.microsoft)
  const other = whole(p?.other)
  return {
    perMinute,
    perDay,
    ...(google && microsoft && other ? { perProvider: { google: Math.min(google, perMinute), microsoft: Math.min(microsoft, perMinute), other: Math.min(other, perMinute) } } : {}),
  }
}

const inRange = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback

function sendLimitsFrom(l: any): SendLimits | null {
  const limit = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1_000_000 ? Math.floor(v) : undefined)
  const cold = limit(l?.cold)
  const optIn = limit(l?.optIn)
  return cold === undefined && optIn === undefined ? null : { ...(cold !== undefined ? { cold } : {}), ...(optIn !== undefined ? { optIn } : {}) }
}

function sharedDatabaseFrom(p: any): SharedDatabase | null {
  const canJoin = p?.available === true
  const search = p?.search === true
  if ((!canJoin && !search) || typeof p.termsVersion !== 'string') return null
  const termsUrl = typeof p.termsUrl === 'string' && /^https:\/\//.test(p.termsUrl) ? p.termsUrl : null
  return { canJoin, search, contributing: p.contributing === true, byDefault: p.byDefault === true, termsVersion: p.termsVersion, termsUrl }
}

// Anything but `available: true` is no warmup, so a copy from before warmup
// was sold doesn't take an offer to buy it for warmup itself.
function inboxWarmupFrom(w: any): InboxWarmup | null {
  if (w?.available !== true) return null
  return { maxSenders: whole(w.maxSenders) ?? 1, signal: w.signal === 'trouble' || w.signal === 'healthy' ? w.signal : null }
}

/** `{ price: "£5", perDay: 20 }` from the host (its prospecting rules, or its warmup service), or null. */
export function warmupPurchaseFrom(p: any): WarmupPurchase | null {
  const price = typeof p?.price === 'string' ? p.price.trim() : ''
  const perDay = p?.perDay
  if (!price || price.length > 16 || !Number.isInteger(perDay) || perDay < 1 || perDay > 1000) return null
  return { price, perDay }
}

/** Daily sending limits the host set for this copy, if any. */
export function hostSendLimits(): SendLimits | null {
  return env.sendingManaged() ? (g.__hostRules?.sendLimits ?? null) : null
}

/** The host's inbox warmup, when it's offered to this copy: only where the host's mail server sends. */
export function hostInboxWarmup(): InboxWarmup | null {
  return env.sendingManaged() ? (g.__hostRules?.inboxWarmup ?? null) : null
}

/** Inbox warmup the host sells but this copy's plan doesn't have: its price, to offer it. */
export function hostWarmupPurchase(): WarmupPurchase | null {
  return env.sendingManaged() ? (g.__hostRules?.warmupPurchase ?? null) : null
}

export function prospectingRules(): ProspectingRules {
  return g.__hostRules?.rules ?? DEFAULT_RULES
}

/**
 * This copy's share of its host's verification, checks per minute and per
 * day, or null before the host has said (or outside a hosted copy).
 */
export function hostCheckShare(): CheckShare | null {
  return env.prospectingManaged() ? (g.__hostRules?.checks ?? null) : null
}

/** Whether this copy reports and asks for company email formats: hosted, and not left out. */
export function formatSharingOn(): boolean {
  return env.prospectingManaged() && g.__hostRules?.formatSharing === true
}

/** Whether this copy's host answers profile lookups at no cost to it. */
/** Whether the host offers a web search for finding a company's website. */
export function hostWebSearch(): boolean {
  return env.prospectingManaged() && g.__hostRules?.webSearch === true
}

/** Whether the host looks up hiring and funding signals for this copy (companySignals.ts). */
export function hostSignals(): boolean {
  return env.prospectingManaged() && g.__hostRules?.signals === true
}

/** Whether the host has people found by its web search of public LinkedIn profiles (webSource.ts). */
export function hostWebPeopleSearch(): boolean {
  return env.prospectingManaged() && g.__hostRules?.webSearch === true && g.__hostRules?.webPeopleSearch === true
}

/** Whether the host runs the verified people search (liscrape): people search streams verified profiles instead of SocialFetch/web (verifiedPeopleSource.ts). */
export function hostVerifiedPeopleSearch(): boolean {
  return env.prospectingManaged() && g.__hostRules?.verifiedPeopleSearch === true
}

/** Whether small companies may be searched once with no job title (search.ts): on unless a host has turned it off. */
export function noTitleBatches(): boolean {
  return g.__hostRules?.noTitleBatches !== false
}

/** Most companies a host's request takes (the cloud's liscrapeSource.ts MAX_COMPANIES). */
const MAX_COMPANIES_PER_ROUND = 25

function perRoundFrom(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.min(MAX_COMPANIES_PER_ROUND, Math.floor(v)) : null
}

/**
 * How many companies a round of a verified search goes inside, where the host has said: it
 * searches each once for all the job titles, so a round holds far more than title by title.
 */
export function hostCompaniesPerRound(): number | null {
  return env.prospectingManaged() ? (g.__hostRules?.companiesPerRound ?? null) : null
}

/** Whether the host has said a verified search's page goes on until it's full. */
export function hostFillPage(): boolean {
  return env.prospectingManaged() && g.__hostRules?.fillPage === true
}

export function profileLookupsFree(): boolean {
  return env.prospectingManaged() && g.__hostRules?.profileLookupsFree === true
}

/** The host's shared database, when it has one open to this copy. */
export function sharedDatabase(): SharedDatabase | null {
  return env.prospectingManaged() ? (g.__hostRules?.pool ?? null) : null
}

/**
 * Asks the host for its rules now. Null outside a hosted copy, or when the
 * host doesn't answer (the last answer, or the defaults, stay in use).
 */
export async function refreshHostRules(fetchImpl: typeof fetch = fetch): Promise<HostAnswer | null> {
  const url = env.reacher.url()
  const secret = env.reacher.secret()
  if (!env.prospectingManaged() || !url || !secret) return null
  try {
    const res = await fetchImpl(`${url}/v1/prospecting`, { headers: { 'x-reacher-secret': secret }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) return null
    const body = (await res.json()) as any
    const r = body?.rules ?? {}
    const answer: HostAnswer = {
      rules: {
        formatConfirmed: inRange(r.formatConfirmed, 0.75, 0.99, DEFAULT_RULES.formatConfirmed),
        firstBatch: Math.round(inRange(r.firstBatch, 10, 1000, DEFAULT_RULES.firstBatch)),
        holdHours: inRange(r.holdHours, 0.5, 72, DEFAULT_RULES.holdHours),
        maxBounceRate: inRange(r.maxBounceRate, 0, 0.1, DEFAULT_RULES.maxBounceRate),
      },
      formatSharing: body?.formatSharing === true,
      eventsPending: body?.eventsPending === true,
      checks: checkShareFrom(body?.checks),
      sendLimits: sendLimitsFrom(body?.sendLimits),
      pool: sharedDatabaseFrom(body?.pool),
      profileLookupsFree: body?.profileLookupsFree === true,
      webSearch: body?.webSearch === true,
      signals: body?.signals === true,
      noTitleBatches: body?.noTitleBatches !== false,
      fillPage: body?.fillPage === true,
      companiesPerRound: perRoundFrom(body?.companiesPerRound),
      webPeopleSearch: body?.peopleSearch === 'web',
      verifiedPeopleSearch: body?.verifiedPeopleSearch === true,
      inboxWarmup: inboxWarmupFrom(body?.inboxWarmup),
      warmupPurchase: body?.inboxWarmup?.available === true ? null : warmupPurchaseFrom(body?.inboxWarmup?.purchasable),
    }
    g.__hostRules = answer
    return answer
  } catch {
    return null
  }
}
