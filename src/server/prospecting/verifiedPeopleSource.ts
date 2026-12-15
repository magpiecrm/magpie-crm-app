// Verified people search (Stage 2). When the host has it on
// (hostRules.ts hostVerifiedPeopleSearch), a people search is answered by the
// host's liscrape search over OpenSERP: it finds LinkedIn profiles by job title
// and confirms each against the live profile (title mask, location, employer
// industry/size) before returning them. It's slower than the index/web path —
// minutes, streamed — but every person is checked, so there's no off-title,
// enrichment or wrong-company. Each batch still goes through search.ts's funnel
// (verifiedFunnel) before it's shown, and more people are asked for than the
// page wants, since that leaves out about half of them or more. A country, or
// a search with none, also searches cities, a few at a time (searchPlaces.ts).
//
// A batch the time limit cuts short isn't cancelled: it goes on at the host
// for a few minutes more, and the next page of the same search (Load more, or
// the same search run again) takes who it found, stops it if it's still going,
// and searches its own cities (createCutShortBatches). It isn't read on: what's
// left of a batch by then is mostly the deeper pages of the same queries.
//
// The host searches by job title, place, industry, size and employer only.
// What else a search asks for is applied here, before anyone is shown or
// charged: a keyword (keywordFilter: its words in the person's job title,
// employer or the employer's industry), and the Signals filter, in the
// funnel (search.ts verifiedFunnel: each employer's hiring and funding looked
// up, and Warm searched inside the workspace's warm companies, a batch of them
// a round in place of cities).
//
// It talks to the host over the SocialFetch channel (SOCIALFETCH_BASE_URL +
// x-api-key), which the relay proxies to liscrape's async people API
// (start -> poll -> done). search.ts delegates here, so allowance, the search
// log, usage and streaming all stay in one place.

import { env } from '../env'
import { hostFillPage } from './hostRules'
import { requireSocialFetchKey } from './settings'
import { classifySeniority } from './seniority'
import { logSearch, newSearchId } from './searchLog'
import { HELD_CURSOR, stillChecking } from './signals'
import type { PlacesPlan } from './searchPlaces'
import { HEADCOUNT_BUCKETS, PERSON_ORIGINS, originOf, type HeadcountBucket, type Page, type PeopleFilters, type PersonResult } from './types'

/** How long to keep polling one search before returning what it has. */
const MAX_WAIT_MS = 7 * 60_000
const POLL_EVERY_MS = 4_000
const POLL_SIZE = 50
const DEFAULT_COUNT = 25
/**
 * People asked of the host for each the page wants: the funnel hid 44-53% of
 * those found before this search, and 16 of its first 21 (hq, 2026-10). The
 * search is cancelled once the page is full, so this is only ever a ceiling.
 * The host charges a search by what the page wants, not this (the cloud's
 * liscrapeSource.ts ASKED_PER_SHOWN).
 */
const ASKED_PER_SHOWN = 4
/**
 * The same with a keyword, Hiring or Raised funding, which the host can't
 * search by: they're applied here, and leave out more of who it finds.
 */
const ASKED_PER_SHOWN_FILTERED = 8
/** Most people one search can ask for (the cloud's liscrapeSource.ts MAX_LIMIT). */
const MAX_ASKED = 200
/**
 * Batches of cities one search works through to fill its page, while someone's
 * watching. A narrow filter gives few people a batch, and fewer each time
 * (14, 10 and 3 new on hq's filters, 2026-10-31), so a fourth isn't worth its
 * proxy data: Load more takes up where this stops.
 */
const MAX_ROUNDS = 3
/** No further batch is started after this long, so a search ends within about 15 minutes. */
const NO_NEW_ROUND_AFTER_MS = 8 * 60_000
/**
 * Where the host says a page is filled (hostRules.ts `hostFillPage`), a search goes on by
 * itself until it has the people asked for: 8 in 90 of the dev copy's pages filled (Dec 2026),
 * and the rest stopped at three batches, at one that found nobody, or at a batch's seven
 * minutes, with Load more the only way on. It works through the cities or companies left,
 * each batch to its end, whether or not anyone's still watching (the result is kept:
 * searchRuns.ts), and stops only when the page is full, nothing is left to search, or this
 * long has gone. The host runs two searches at a time for every workspace, which is why
 * it's the host's to allow.
 */
const FILL_MS = 25 * 60_000
/** No further batch is started after this long of filling a page. */
const FILL_NO_NEW_ROUND_AFTER_MS = 20 * 60_000
const FILL_MAX_ROUNDS = 12
/** Batches in a row that find nobody before a page being filled gives up on the rest. */
const FILL_EMPTY_ROUNDS = 2
/**
 * How long a batch the time limit cut short goes on at the host after its page
 * is shown. Some are reading their last profiles and websites by then (6 of
 * hq's 21 verified searches, 2026-11), others have run half their searches
 * (one on the dev copy, 2026-11-06, whose rest found 2 people in 7 minutes).
 * The host runs two searches at a time for every workspace, so it isn't left longer.
 */
const FINISH_MS = 4 * 60_000
/** How long who it found is held for the next page, as searchPool.ts holds a search's unused hits. */
const HELD_MS = 60 * 60_000
/** Most cut-short batches held at once; the oldest go first. */
const MAX_HELD = 50
const BUSY = 'Verified people search is busy right now — try again in a moment.'

/** App size buckets (HEADCOUNT_BUCKETS) -> liscrape size bands (SIZE_BANDS). */
const BUCKET_TO_BANDS: Record<string, string[]> = {
  '1-10': ['1', '2-10'],
  '11-50': ['11-50'],
  '51-200': ['51-200'],
  '201-500': ['201-500'],
  '501-1000': ['501-1000'],
  '1001-5000': ['1001-5000'],
  '5001-10000': ['5001-10000'],
  '10001+': ['10001+'],
}
/** liscrape band -> the app's bucket (1 and 2-10 both fall in 1-10). */
function bandToBucket(band: string | null): HeadcountBucket | undefined {
  if (!band) return undefined
  if (band === '1' || band === '2-10') return '1-10'
  return (HEADCOUNT_BUCKETS as readonly string[]).includes(band) ? (band as HeadcountBucket) : undefined
}

/** Lower case, accents and punctuation gone, words one space apart. */
const plainWords = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * Shorthands people search by that LinkedIn's industries spell out: each also
 * matches as any of these phrases. "fintech" is the keyword field's own example.
 */
const KEYWORD_SHORTHANDS: Record<string, string[]> = {
  saas: ['software'],
  fintech: ['financial services', 'banking', 'financial technology'],
  insurtech: ['insurance'],
  proptech: ['real estate'],
  healthtech: ['health'],
  medtech: ['medical'],
  edtech: ['education', 'e learning'],
  martech: ['marketing'],
  adtech: ['advertising'],
  legaltech: ['legal'],
  hrtech: ['human resources'],
  cleantech: ['renewable', 'environmental services'],
  ai: ['artificial intelligence'],
}

/** Whether `w` begins a word of `words`, or is spelled across words in a row ("healthcare" in "health care"). */
function beginsWord(words: string[], w: string): boolean {
  for (let i = 0; i < words.length; i++) {
    let joined = words[i]
    // Join the next words on while they still spell the start of it.
    for (let j = i + 1; j < words.length && joined.length < w.length && w.startsWith(joined); j++) joined += words[j]
    if (joined.startsWith(w)) return true
  }
  return false
}

/**
 * The keyword, as a filter the host can't apply itself (it searches by job
 * title, place, industry, size and employer, never free text): each of its
 * words has to begin a word of the person's job title, their employer's name
 * or the employer's industry, so "software" keeps a VP Sales at a Software
 * Development company and "logistic" one at Bramblefield Logistics. A word
 * written as one that's two there counts ("healthcare" for Health Care), and
 * so do the shorthands above ("saas" for Software Development). Null with no
 * keyword.
 */
export function keywordFilter(keyword: string | null | undefined): ((person: { title?: string | null; company?: { name?: string | null; industry?: string | null } | null }) => boolean) | null {
  const words = plainWords(keyword ?? '').split(' ').filter(Boolean)
  if (!words.length) return null
  const wordsOf = (text: string | null | undefined) => plainWords(text ?? '').split(' ').filter(Boolean)
  return (person) => {
    // Each apart, so words in a row don't run from one into the next.
    const employer = [wordsOf(person.company?.name), wordsOf(person.company?.industry)]
    const fields = [wordsOf(person.title), ...employer]
    const anyOf = (where: string[][], w: string) => where.some((f) => beginsWord(f, w))
    // A shorthand is for an industry: it's looked for in the employer, never the job ("martech" isn't every Head of Marketing).
    const has = (w: string) => anyOf(fields, w) || (KEYWORD_SHORTHANDS[w] ?? []).some((phrase) => employer.some((f) => phrase.split(' ').every((p) => beginsWord(f, p))))
    return words.every(has)
  }
}

function splitName(full: string): [string, string] {
  const parts = full.trim().split(/\s+/)
  return [parts[0] ?? '', parts.slice(1).join(' ')]
}

/** Bare registrable host from a website URL, e.g. "https://www.acme.co/x" -> "acme.co". Null when unusable. */
function hostOf(website: string | null): string | null {
  if (!website) return null
  try {
    const h = new URL(website.includes('://') ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, '')
    return h.includes('.') ? h : null
  } catch {
    return null
  }
}

/** The host relay's minimised person (liscrapeSource.ts toPerson). */
interface HostPerson {
  profileUrl: string
  name: string
  title: string
  titleVerified: boolean
  /** Found on their company's website rather than a profile (the host's sitefounders). */
  fromWebsite?: boolean
  /** The search's keyword is on what the host read of them: their profile, their job, or their employer's name or industry. */
  keywordFound?: boolean
  /** Where the host found them, when it says: its routes beyond profiles (website, registry, web). */
  origin?: string
  country: string | null
  company: { name: string; slug: string | null; url: string | null; industry: string | null; sizeBand: string | null; employees: number | null; website: string | null } | null
}

/** One host person -> a PersonResult carrying only the fields the UI and save/reveal use. */
function mapPerson(row: HostPerson, searchId: string): PersonResult {
  const [firstName, lastName] = splitName(row.name)
  const c = row.company
  // A host that names no origin still marks its website people.
  const origin = PERSON_ORIGINS.find((o) => o === row.origin) ?? (row.fromWebsite ? 'website' : null)
  return {
    profileUrl: row.profileUrl,
    firstName,
    lastName,
    title: row.title,
    seniority: classifySeniority(row.title),
    company: c?.name ?? '',
    companyRef: c?.slug ?? null,
    companySlug: c?.slug ?? null,
    companyDomain: hostOf(c?.website ?? null),
    country: row.country,
    source: 'web',
    // The title was confirmed against the live profile's mask.
    titleExact: row.titleVerified,
    // liscrape already confirmed the employer against the live profile, so saving needn't pay to look it up again.
    // Someone found on a company's own site has no profile to look up, and works where the site says.
    profileChecked: true,
    ...(origin ? { fromWebsite: true, origin } : {}),
    ...(c?.sizeBand ? { companySize: bandToBucket(c.sizeBand) } : {}),
    ...(c ? {} : { noCompany: true }),
    searchId,
  }
}

/** What the host's search did, for the search log: counts and fixed reasons, nobody's details. */
interface HostStats {
  searches: number
  engineErrors: number
  siteIgnored: number
  candidates: number
  rejected: Record<string, number>
  /** The proxy data the search has used so far, as the host reckons it: what the search cost. */
  bytes?: number
  /** The same by where the host looked, from a host that looks in more than one place (its source router). */
  bySource?: Record<string, { bytes?: number }>
}

interface HostPage {
  status: string
  found: number
  nextCursor: number | null
  people: HostPerson[]
  stats?: HostStats | null
}

interface HostCalls {
  start: (body: unknown) => Promise<{ id: string } | null>
  poll: (id: string, cursor: number) => Promise<HostPage | null>
  cancel?: (id: string) => Promise<unknown>
}

/** Each place's data from two sets of stats, added or (`sign` -1) the second taken from the first. */
function sourceBytes(a: HostStats, b: HostStats, sign: 1 | -1): Record<string, { bytes: number }> | undefined {
  if (!a.bySource && !b.bySource) return undefined
  const out: Record<string, { bytes: number }> = {}
  for (const source of new Set([...Object.keys(a.bySource ?? {}), ...Object.keys(b.bySource ?? {})])) {
    out[source] = { bytes: Math.max(0, (a.bySource?.[source]?.bytes ?? 0) + sign * (b.bySource?.[source]?.bytes ?? 0)) }
  }
  return out
}

function addStats(a: HostStats | null, b: HostStats | null): HostStats | null {
  if (!a || !b) return a ?? b
  const rejected = { ...a.rejected }
  for (const [why, n] of Object.entries(b.rejected ?? {})) rejected[why] = (rejected[why] ?? 0) + n
  return {
    searches: a.searches + b.searches,
    engineErrors: a.engineErrors + b.engineErrors,
    siteIgnored: a.siteIgnored + b.siteIgnored,
    candidates: a.candidates + b.candidates,
    rejected,
    bytes: (a.bytes ?? 0) + (b.bytes ?? 0),
    bySource: sourceBytes(a, b, 1),
  }
}

/** What the host did after `b`, from its running totals `a`. */
function subStats(a: HostStats | null, b: HostStats | null): HostStats | null {
  if (!a || !b) return a
  const rejected: Record<string, number> = {}
  for (const [why, n] of Object.entries(a.rejected ?? {})) if (n > (b.rejected?.[why] ?? 0)) rejected[why] = n - (b.rejected?.[why] ?? 0)
  return {
    searches: Math.max(0, a.searches - b.searches),
    engineErrors: Math.max(0, a.engineErrors - b.engineErrors),
    siteIgnored: Math.max(0, a.siteIgnored - b.siteIgnored),
    candidates: Math.max(0, a.candidates - b.candidates),
    rejected,
    bytes: Math.max(0, (a.bytes ?? 0) - (b.bytes ?? 0)),
    bySource: sourceBytes(a, b, -1),
  }
}

function statCounts(stats: HostStats | null): Record<string, number> {
  if (!stats) return {}
  return {
    serpSearches: stats.searches,
    serpErrors: stats.engineErrors,
    serpSiteIgnored: stats.siteIgnored,
    candidates: stats.candidates,
    ...(stats.bytes ? { hostBytes: stats.bytes } : {}),
    ...Object.fromEntries(Object.entries(stats.bySource ?? {}).map(([source, s]) => [`bytes.${source}`, s.bytes ?? 0])),
    ...Object.fromEntries(Object.entries(stats.rejected ?? {}).map(([why, n]) => [`rejected: ${why}`, n])),
  }
}

/** The host relay calls over the SocialFetch channel (default), overridable for tests. */
function hostCalls(fetchImpl: typeof fetch): HostCalls {
  const base = env.socialfetch.baseUrl()
  const headers = () => ({ 'x-api-key': requireSocialFetchKey(), accept: 'application/json' })
  return {
    async start(body) {
      const res = await fetchImpl(new URL('/v2/linkedin/people/searches', base), {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) return null
      const j = (await res.json()) as { id?: string }
      return j.id ? { id: j.id } : null
    },
    async poll(id, cursor) {
      const url = new URL(`/v2/linkedin/people/searches/${encodeURIComponent(id)}`, base)
      url.searchParams.set('cursor', String(cursor))
      url.searchParams.set('limit', String(POLL_SIZE))
      const res = await fetchImpl(url, { headers: headers(), signal: AbortSignal.timeout(30_000) })
      if (!res.ok) return null
      const j = (await res.json()) as { status?: string; found?: number; next_cursor?: number | null; nextCursor?: number | null; people?: HostPerson[]; stats?: HostStats | null }
      return {
        status: j.status ?? 'running',
        found: typeof j.found === 'number' ? j.found : 0,
        nextCursor: j.next_cursor ?? j.nextCursor ?? null,
        people: Array.isArray(j.people) ? j.people : [],
        stats: j.stats ?? null,
      }
    },
    async cancel(id) {
      await fetchImpl(new URL(`/v2/linkedin/people/searches/${encodeURIComponent(id)}`, base), {
        method: 'DELETE',
        headers: headers(),
        signal: AbortSignal.timeout(15_000),
      })
    },
  }
}

/**
 * Asks the host to get its search browsers past Google's challenge before a
 * search, which otherwise takes about 45 s off the first one after a quiet
 * spell before anyone shows. Sent while someone chooses filters
 * (warmPeopleSearchFn). The host does it once a minute at most for a
 * workspace. Only a hint, so any failure is ignored, and nothing about anyone
 * goes with it.
 */
export async function warmUpHostSearch(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(new URL('/v2/linkedin/people/warm', env.socialfetch.baseUrl()), {
      method: 'POST',
      headers: { 'x-api-key': requireSocialFetchKey(), accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok
  } catch {
    return false
  }
}

/** A batch the time limit cut short: it finishes at the host, and the next page of the same search takes who it found. */
interface CutShort {
  id: string
  /** Where reading it at the host carries on. */
  cursor: number
  /** Who it found after its page was shown, on no page yet: the host's minimised fields only. */
  rows: HostPerson[]
  /** The host's running totals: people found, and its counts. */
  found: number
  stats: HostStats | null
  /** The same totals when its page was shown: the next page counts only what came after. */
  base: { found: number; stats: HostStats | null }
  /** Still searching at the host: the next page reads who it has found since from `cursor`, then stops it. */
  running: boolean
  /** A page has it, or it was dropped: finishing stops, without cancelling. */
  taken: boolean
  at: number
  cancel: () => Promise<unknown>
}

/**
 * Cut-short batches, by the point of a search they're for (VerifiedFunnel.at):
 * in memory only, held for HELD_MS at most, capped, gone on restart.
 */
export function createCutShortBatches(now: () => number = Date.now) {
  const held = new Map<string, CutShort>()
  const drop = (key: string) => {
    const batch = held.get(key)
    held.delete(key)
    if (!batch || batch.taken) return
    batch.taken = true
    if (batch.running) void batch.cancel().catch(() => {})
  }
  return {
    /** Holds `batch` for whichever page starts at `key`, in place of any held there. */
    put(key: string, batch: CutShort) {
      for (const [k, b] of held) if (now() - b.at >= HELD_MS) drop(k)
      drop(key)
      held.set(key, batch)
      while (held.size > MAX_HELD) drop(held.keys().next().value!)
    },
    /** The batch held for a page starting at `key`, which that page now has; null if none. */
    take(key: string): CutShort | null {
      const batch = held.get(key)
      if (!batch) return null
      if (now() - batch.at >= HELD_MS) {
        drop(key)
        return null
      }
      held.delete(key)
      batch.taken = true
      return batch
    },
    /** For tests. */
    size: () => held.size,
  }
}

export type CutShortBatches = ReturnType<typeof createCutShortBatches>

const CUT_SHORT = createCutShortBatches()

/** Reads a cut-short batch on until it finishes at the host or FINISH_MS has passed, then cancels it if it's still going. */
async function finishBatch(batch: CutShort, calls: HostCalls, sleep: (ms: number) => Promise<void>, now: () => number) {
  const until = now() + FINISH_MS
  while (!batch.taken && batch.running && now() < until) {
    const page = await calls.poll(batch.id, batch.cursor).catch(() => null)
    // A page took it meanwhile, and reads these people itself from where this had got to.
    if (batch.taken) return
    if (!page) break
    batch.rows.push(...page.people.filter((row) => row?.profileUrl))
    batch.found = page.found
    batch.stats = page.stats ?? batch.stats
    if (page.nextCursor != null) batch.cursor = page.nextCursor
    if (page.status !== 'running' && (page.nextCursor == null || !page.people.length)) batch.running = false
    else if (page.people.length < POLL_SIZE) await sleep(POLL_EVERY_MS)
  }
  if (batch.taken || !batch.running) return
  batch.running = false
  await batch.cancel().catch(() => {})
}

/** What's done to the host's people before they're shown (search.ts verifiedFunnel). */
export interface VerifiedFunnel {
  /** One batch made ready to show: some left out, and those who can't be verified marked. */
  prepare(people: PersonResult[]): Promise<PersonResult[]>
  /** Marked, and hidden by the page: doesn't fill it, and isn't charged for. */
  hidden(person: PersonResult): boolean
  /** Whose email is likeliest to be found, first, for when there's less room than people. */
  findableFirst(people: PersonResult[]): PersonResult[]
  /**
   * People whose employers' hiring or funding is still being looked up, an
   * earlier page's first: `prepare` asks about them again, with no new people
   * too, and shows those that pass.
   */
  waiting?(): number
  /**
   * The cities this batch of the search takes in its country (searchPlaces.ts),
   * or the companies it searches inside instead (the Warm filter: the
   * workspace's warm companies, a batch at a time).
   */
  plan: Pick<PlacesPlan, 'places' | 'placesOnly'> & {
    companies?: Array<{ ref: string; name: string }>
    /** Inside companies: how many this search has already shown, whom the host will find again first, so it's asked for that many more. */
    skip?: number
  }
  /** Moves `plan` on to the next cities; false where there are none. */
  nextRound(): boolean
  /**
   * Everyone the search kept, whether it ran, and whether it searched its own
   * cities (not where an earlier page's cut-short batch filled it, or the host
   * was busy after it), and whether the page filled before its round ran out:
   * what the funnel did, for the log, usage and the page, and where the next
   * search takes up.
   */
  finish(items: PersonResult[], ran: boolean, citiesSearched?: boolean, full?: boolean): { counts: Record<string, number>; usage: Parameters<typeof import('../usage').recordUsage>[0]; details: string[]; resumed: boolean; nextCursor: string | null }
  /**
   * Where this search starts (a page's cursor, or where the last one stopped),
   * and a key for any point of a search with these filters: a batch the time
   * limit cut short finishes for the page that starts where its own left off.
   * Without it, such a batch is cancelled.
   */
  at?: { start: string | null; key(cursor: string | null): string }
}

const NO_FUNNEL: VerifiedFunnel = {
  prepare: async (people) => people,
  hidden: () => false,
  findableFirst: (people) => people,
  plan: { places: [], placesOnly: false },
  nextRound: () => false,
  finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }),
}

export interface VerifiedDeps {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Override the host transport (tests). */
  calls?: HostCalls
  funnel?: VerifiedFunnel
  /** Where cut-short batches are held (tests). */
  cutShort?: CutShortBatches
  /** Whether a page goes on until it's full (the host's rule; tests). */
  fillPage?: () => boolean
}

/**
 * Runs a verified people search to completion (or until `count` people worth
 * showing or the time cap), streaming each batch through `onPeople`, and
 * cancels it at the host if it's still going, unless the time cap cut it
 * short: that batch finishes for the next page. Where the page isn't full and
 * `listening` says someone's still there, it goes on to the country's next
 * cities, up to MAX_ROUNDS, stopping early at cities that find nobody. Returns
 * the same Page shape search.ts returns, so the UI and callers are unchanged.
 */
export async function verifiedPeopleSearch(
  input: PeopleFilters & { company?: { ref: string; name: string } | null },
  opts: { onPeople?: (found: { items: PersonResult[]; refined: string[] }) => void; listening?: () => boolean } = {},
  deps: VerifiedDeps = {},
): Promise<Page<PersonResult> & { refined: string[]; resumed: boolean }> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const calls = deps.calls ?? hostCalls(fetchImpl)
  const funnel = deps.funnel ?? NO_FUNNEL

  const { remaining, requireAllowance } = await import('../allowance')
  const left = remaining('prospects')
  if (left < 1) requireAllowance('prospects')

  const titles = (input.titles ?? []).map((t) => t.trim()).filter(Boolean)
  // A credit per person shown, so a page asks for no more than are left.
  const count = Math.min(Math.max(1, input.count ?? DEFAULT_COUNT), Math.floor(left))
  const empty = (warnings: string[] = []): Page<PersonResult> & { refined: string[]; resumed: boolean } => ({
    items: [],
    nextCursor: null,
    reportedTotal: 0,
    warnings,
    details: [],
    requests: 1,
    refined: [],
    resumed: false,
  })
  if (!titles.length) return empty()

  const searchId = newSearchId()
  const startedAt = now()
  const fill = (deps.fillPage ?? hostFillPage)()
  const company = input.company ?? null
  const sizes = [...new Set((input.companySizes ?? []).flatMap((b) => BUCKET_TO_BANDS[b] ?? []))]
  // Applied here rather than by the host, so more are asked for (only ever a ceiling).
  const matchesKeyword = keywordFilter(input.keyword)
  const keyword = matchesKeyword ? (input.keyword ?? '').trim().slice(0, 60) : ''
  const askedPerShown = matchesKeyword || input.signals?.some((k) => k === 'hiring' || k === 'funding') ? ASKED_PER_SHOWN_FILTERED : ASKED_PER_SHOWN
  const body = () => {
    // Inside one company, or the batch of companies this round searches (Warm).
    const inside = company ? [company] : funnel.plan.companies
    return {
      titles,
      locations: input.country?.trim() ? [input.country.trim()] : [],
      // The host puts it in its own searches, so it finds people the keyword fits rather than everyone with the title
      // (one that doesn't take a keyword yet ignores it, and the filter below does all the work, as before).
      ...(keyword ? { keyword } : {}),
      // Inside companies: the host names each in the query and keeps only those whose live
      // employer is one of them (by name or company page), so their industry, size and website don't apply.
      ...(inside
        ? {
            industries: [],
            sizes: [],
            companies: inside.map((c) => c.name),
            // Page names only: a numeric LinkedIn id (an older search's) matches no company page, and the name still does.
            companySlugs: inside.map((c) => c.ref).filter((ref) => ref && !/^\d+$/.test(ref)),
          }
        : {
            industries: input.industries ?? [],
            sizes,
            ...(funnel.plan.places.length ? { places: funnel.plan.places, placesOnly: funnel.plan.placesOnly } : {}),
            // The host also reads company websites, where it runs that and the filter suits it.
            founderSites: true,
          }),
      limit: Math.min(MAX_ASKED, (count - usable()) * askedPerShown + (funnel.plan.skip ?? 0)),
    }
  }

  const items: PersonResult[] = []
  const seen = new Set<string>()
  // Hidden people don't fill the page.
  const usable = () => items.filter((p) => !funnel.hidden(p)).length
  const resumedSearch = funnel.plan.placesOnly
  let found = 0
  let stats: HostStats | null = null
  let places = 0
  let rounds = 0
  let stop = 'time limit'
  /** The host stopped answering while a batch was running, rather than not starting one. */
  let cutOff = false
  let roundFound = 0
  let websiteFound = 0
  const foundBy: Record<string, number> = {}
  /** Left out for not matching the keyword, before anything else was done for them. */
  let noKeyword = 0

  /** Makes `people` ready and adds them to the page, as far as there's room. */
  const take = async (people: PersonResult[]) => {
    const ready = people.length || funnel.waiting?.() ? await funnel.prepare(people) : []
    // One an earlier page left waiting for their employer's signals is this search's now.
    for (const p of ready) p.searchId = searchId
    // When there's less room than people, those whose email is likeliest to be found take it.
    const shown = ready.filter((p) => !funnel.hidden(p))
    const chosen = new Set(funnel.findableFirst(shown).slice(0, Math.max(0, count - usable())).map((p) => p.profileUrl))
    if (shown.length > chosen.size) leftUnread = true
    const taken = ready.filter((p) => funnel.hidden(p) || chosen.has(p.profileUrl))
    items.push(...taken)
    if (taken.length) opts.onPeople?.({ items: taken, refined: [] })
  }

  /** This page's last batch, where the time limit cut it short while the host was still searching. */
  // Set inside runRound, which control flow here can't see.
  let cutShort = null as Pick<CutShort, 'id' | 'cursor' | 'found' | 'stats'> | null
  /** People this page took from a batch an earlier page cut short. */
  let heldOver = 0
  /** The page filled with people found but not taken, or before the host had given everyone: Load more has more to read. */
  let leftUnread = false

  /** One batch of cities, to the end of its host search, or who one an earlier page cut short has found, stopping it; false if it couldn't start. */
  const runRound = async (earlier?: CutShort): Promise<boolean> => {
    const started = earlier ? { id: earlier.id } : await calls.start(body()).catch(() => null)
    if (!started) return false
    if (!earlier) {
      rounds++
      places += funnel.plan.places.length
    }
    const roundStartedAt = now()
    const earlierFound = found
    const earlierStats = stats
    // An earlier page's batch: only what the host did after that page counts here.
    const base = earlier?.base ?? { found: 0, stats: null }
    let host = { found: earlier?.found ?? 0, stats: earlier?.stats ?? null }
    let cursor = earlier?.cursor ?? 0
    let status = !earlier || earlier.running ? 'running' : 'done'
    let outOfTime = false
    roundFound = 0
    // People read off a company's website wait for the end of the batch: they only take the room those with a
    // live profile leave. Not those a register names, who come in the order the host sent them: the host's
    // router started that route because it expected more of it.
    const fromWebsite: PersonResult[] = []
    stop = 'time limit'
    /** Counts what the host has done so far, and sorts out who's new. */
    const read = (page: Pick<HostPage, 'found' | 'stats' | 'people'>): PersonResult[] => {
      host = { found: page.found, stats: page.stats ?? host.stats }
      roundFound = Math.max(0, host.found - base.found)
      found = earlierFound + roundFound
      stats = addStats(earlierStats, subStats(host.stats, base.stats))
      const fresh: PersonResult[] = []
      for (const row of page.people) {
        if (!row?.profileUrl || seen.has(row.profileUrl)) continue
        seen.add(row.profileUrl)
        // Kept where the host found the keyword on what it read of them (their profile's own words, which never come here), or where it's in what did come.
        if (matchesKeyword && !row.keywordFound && !matchesKeyword(row)) {
          noKeyword++
          continue
        }
        const person = mapPerson(row, searchId)
        ;(person.fromWebsite && person.origin !== 'registry' ? fromWebsite : fresh).push(person)
        if (person.fromWebsite) websiteFound++
        foundBy[originOf(person)] = (foundBy[originOf(person)] ?? 0) + 1
      }
      return fresh
    }
    try {
      if (earlier) {
        heldOver += earlier.rows.length
        await take(read({ found: earlier.found, stats: earlier.stats, people: earlier.rows }))
        // Who it has found since it was last read, if it's still going: then it's stopped, below.
        const since = usable() < count && earlier.running ? await calls.poll(started.id, cursor).catch(() => null) : null
        if (since) {
          status = since.status
          heldOver += since.people.length
          await take(read(since))
        }
        stop = usable() >= count ? 'full' : 'done'
        if (stop === 'full' && (earlier.running || since?.status === 'running')) leftUnread = true
      }
      while (stop === 'time limit' && usable() < count) {
        // A page being filled reads each batch to its end, inside the time the whole page has.
        if (fill ? now() - startedAt >= FILL_MS : now() - roundStartedAt >= MAX_WAIT_MS) {
          outOfTime = true
          break
        }
        const page = await calls.poll(started.id, cursor).catch(() => null)
        if (!page) {
          stop = 'source failed'
          cutOff = true
          break
        }
        status = page.status
        if (page.nextCursor != null) cursor = page.nextCursor
        await take(read(page))
        if (usable() >= count) {
          stop = 'full'
          if (status === 'running' || page.nextCursor != null) leftUnread = true
          break
        }
        // Finished at the host, with nothing left unread: a big search can finish between polls.
        if (status !== 'running' && (page.nextCursor == null || !page.people.length)) {
          stop = status
          break
        }
        if (page.people.length < POLL_SIZE) await sleep(POLL_EVERY_MS)
      }
    } finally {
      // Still spending the host's proxy data for people nobody will read, unless
      // the time limit cut it short: then it finishes for the next page.
      if (status === 'running') {
        if (outOfTime) cutShort = { id: started.id, cursor, ...host }
        else await calls.cancel?.(started.id).catch(() => {})
      }
    }
    if (fromWebsite.length && usable() < count) {
      await take(fromWebsite)
      if (usable() >= count) stop = 'full'
    }
    return true
  }

  // Who an earlier page of this search left waiting for their employers' signals comes first,
  // then what it left finishing, then this page's own cities. A page only for those held
  // (HELD_CURSOR: the search had no more cities) runs no search of its own.
  const onlyHeld = input.cursor === HELD_CURSOR
  const heldWaiting = funnel.waiting?.() ?? 0
  if (heldWaiting) await take([])
  if (usable() >= count) stop = 'full'
  else if (onlyHeld) stop = 'done'
  const held = deps.cutShort ?? CUT_SHORT
  const earlier = usable() < count && funnel.at ? held.take(funnel.at.key(funnel.at.start)) : null
  const warnings: string[] = []
  if (earlier) await runRound(earlier)
  if (!onlyHeld && usable() < count && !(await runRound())) {
    if (!earlier && !heldWaiting) return empty([BUSY])
    warnings.push(BUSY)
  }
  /** Batches in a row, up to the last, that found nobody. */
  let emptyRounds = 0
  const goesOn = () => {
    // Cities that found nobody say the next won't either: a page being filled tries one more batch all the same.
    if (roundFound > 0) emptyRounds = 0
    else emptyRounds++
    if (fill) return emptyRounds < FILL_EMPTY_ROUNDS && rounds < FILL_MAX_ROUNDS && now() - startedAt < FILL_NO_NEW_ROUND_AFTER_MS
    return emptyRounds === 0 && rounds < MAX_ROUNDS && now() - startedAt < NO_NEW_ROUND_AFTER_MS && Boolean(opts.listening?.())
  }
  /** A page being filled stopped short with cities or companies still to search. */
  let gaveUp = false
  while (stop === 'done' && rounds > 0 && !warnings.length && usable() < count) {
    if (!goesOn()) {
      gaveUp = fill
      break
    }
    if (!funnel.nextRound()) break
    if (!(await runRound())) stop = 'source failed'
  }

  const kept = funnel.finish(items, stop !== 'source failed', rounds > 0, stop === 'full' && leftUnread)
  if (cutShort) {
    const { id } = cutShort
    const cancel = async () => calls.cancel?.(id)
    if (funnel.at) {
      const batch: CutShort = { ...cutShort, rows: [], base: { found: cutShort.found, stats: cutShort.stats }, running: true, taken: false, at: now(), cancel }
      held.put(funnel.at.key(kept.nextCursor), batch)
      void finishBatch(batch, calls, sleep, now).catch(() => {})
    } else await cancel().catch(() => {})
  }
  const shown = usable()
  const onWebsites = items.filter((p) => p.fromWebsite)
  const websiteCounts: Record<string, number> = websiteFound ? { websiteFound, websiteShown: onWebsites.filter((p) => !funnel.hidden(p)).length, websiteHidden: onWebsites.filter(funnel.hidden).length } : {}
  // The same split for every place the host looks, so its routes can be compared (found, shown and charged, hidden).
  const byOrigin: Record<string, number> = {}
  for (const [origin, n] of Object.entries(foundBy)) byOrigin[`found.${origin}`] = n
  for (const p of items) {
    const key = `${funnel.hidden(p) ? 'hidden' : 'shown'}.${originOf(p)}`
    byOrigin[key] = (byOrigin[key] ?? 0) + 1
  }
  const carried: Record<string, number> = { ...(heldOver ? { heldOver } : {}), ...(cutShort && funnel.at ? { leftFinishing: 1 } : {}) }
  const counts = { hits: found, shown, rounds, places, ...(matchesKeyword ? { noKeyword } : {}), ...kept.counts, prospectCredits: shown, ...websiteCounts, ...byOrigin, ...carried, ...statCounts(stats) }
  const details = noKeyword
    ? [`${noKeyword} ${noKeyword === 1 ? 'person was' : 'people were'} left out because the keyword isn't in ${noKeyword === 1 ? 'their job title, their employer’s name or its industry' : 'their job titles, their employers’ names or industries'}.`, ...kept.details]
    : kept.details
  // A hosted copy shows warnings, not details: a page the keyword or signals left short says so.
  // Employers that couldn't be checked for hiring or funding are told apart: that's the host, not the filters.
  const noSignal = kept.counts.noSignal ?? 0
  const notReady = kept.counts.signalsNotReady ?? 0
  if (shown < count && (noKeyword || noSignal || notReady) && !warnings.length) {
    const by = [noKeyword ? `the keyword left out ${noKeyword}` : null, noSignal ? `the signals chosen left out ${noSignal}` : null].filter(Boolean).join(' and ')
    // Load more adds to the people already shown: this page's count alone would read as nobody.
    const found = input.cursor ? (shown ? `Found ${shown} more` : 'No more found') : `Found ${shown} of the ${count} asked for`
    const parts = [by ? `${found}: ${by} of the people found. Fewer filters find more.` : `${found}.`]
    // They're held for the next page, which shows those that pass.
    if (notReady) parts.push(stillChecking(notReady, input.signals ?? [], Boolean(kept.nextCursor)))
    else if (kept.nextCursor) parts.push('Load more carries on.')
    warnings.push(parts.join(' '))
  }
  // The host stopped answering partway (a restart there, the connection): said, so a short or empty
  // page isn't read as nobody being there. Its place wasn't moved on, so searching again repeats it.
  if (cutOff && !warnings.length) {
    warnings.push(shown ? 'The search was cut off before it finished. Search again to carry on.' : "The search was cut off before it finished, so this isn't everyone. Search again in a moment.")
  }
  // A page that was to be filled and isn't says why, and what carries on.
  if (fill && shown < count && !warnings.length && rounds > 0 && stop !== 'source failed') {
    const sofar = input.cursor ? (shown ? `Found ${shown} more` : 'No more found yet') : `Found ${shown} of the ${count} asked for`
    // Out of places that find anyone, rather than out of time.
    const dry = gaveUp && emptyRounds >= FILL_EMPTY_ROUNDS
    if (kept.nextCursor) warnings.push(dry ? `${sofar}: the last places searched had nobody. Load more tries the rest.` : `${sofar} in the time one search runs. Load more carries on.`)
    else if (shown || !input.cursor) warnings.push(`${sofar}: that's everyone this search finds. Other job titles or fewer filters find more.`)
  }
  // A Load more that found nobody, with nothing after it: said, rather than the button just going.
  if (input.cursor && shown === 0 && !kept.nextCursor && !warnings.length) warnings.push("No more found: that's everyone this search finds.")
  console.log(`[Prospecting] Verified search ${JSON.stringify({ stop, ...counts })}`)
  await logSearch({
    id: searchId,
    at: new Date(startedAt).toISOString(),
    ms: now() - startedAt,
    filters: {
      titles,
      seniorities: input.seniorities ?? [],
      industries: input.industries ?? [],
      sizes: input.companySizes ?? [],
      country: input.country?.trim() || null,
      company: company?.ref ?? null,
      keyword: Boolean(input.keyword?.trim()),
      ...(input.signals?.length ? { signals: input.signals } : {}),
      page: input.cursor ? 'more' : resumedSearch ? 'resumed' : 'first',
    },
    counts,
    stop,
  })

  // A prospect credit for each person shown, as for any other search.
  const { recordUsage } = await import('../usage')
  recordUsage({ searches: onlyHeld ? 0 : 1, prospects: shown, prospectCredits: shown, searchShown: shown, searchHits: found, ...kept.usage })

  return {
    items,
    nextCursor: kept.nextCursor,
    reportedTotal: found,
    warnings,
    details,
    ...(notReady ? { stillChecking: notReady } : {}),
    requests: onlyHeld ? 0 : 1,
    refined: [],
    resumed: kept.resumed,
  }
}
