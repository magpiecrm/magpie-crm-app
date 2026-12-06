// Hiring, from the company's own job board, asked directly (signals.ts).
//
// Most companies that list jobs do it through an applicant-tracking system,
// and each of these publishes a company's open jobs as a public list at a
// fixed address (BOARDS). Asking it says how many jobs are open now and when
// they were posted. A web search (webSignals.ts parseHiring) only finds a
// board when the engine happens to show it, with no date, and can show a
// count long after the jobs closed.
//
// Which board is the company's:
//   - one its own website links to, from its home page or its careers page
//     (publicPage.ts reads them): certain;
//   - one named after its domain ("acme" for acme.co.uk, the rule
//     parseHiring uses) that the board itself ties to the company: a job's
//     address on its site, its domain in a job's words, or, for a name of
//     more than one word that nobody else has (webSignals.ts isAmbiguous),
//     the board's own name for the company or the company's name in a job's
//     words.
// A board their site links to is the answer, jobs or none (`found`); one
// found by its name only when it has jobs open, since companies leave old,
// empty accounts behind. Where there's no answer, the caller searches the
// web as before.
//
// Only the job systems' fixed public addresses are asked, besides the
// company's own pages, and what's kept is the badge: a count, a date, a
// link. Company data only.

import { readPublicPage, type PageAnswer, type PageDeps } from './publicPage'
import type { Signal } from './types'
import { isAmbiguous, nameKey, siteDomain, squash, type SignalCompany } from './webSignals'
import { plainName } from './companySite'
import { companyKey } from './socialfetch'

export interface BoardJob {
  title: string
  postedAt: Date | null
  url: string | null
  /** The job's own words, where the list gives them (to tie the board to the company). */
  text: string
  /** The department or team the board files it under, where it says. */
  team?: string
}

export interface BoardList {
  jobs: BoardJob[]
  /** The company's name as the board gives it, where it does. */
  company: string | null
  /** How many jobs the board says it has, where it lists only some. */
  total?: number
}

export interface BoardSystem {
  id: string
  /** As a badge's tooltip names it. */
  label: string
  /** The board's name in one of this system's addresses, or null. */
  slugOf: (u: URL) => string | null
  /** Its public list of open jobs. */
  listUrl: (slug: string) => string
  /** The same list with each job's words, where that's a different address (askBoard's `words`). */
  wordsUrl?: (slug: string) => string
  /** Its page, for the badge's link. */
  pageUrl: (slug: string) => string
  /** The list read, or null when the answer isn't one (no such board). */
  read: (body: string) => BoardList | null
}

/* ------------------------------------------------------------------ reading */

const json = (body: string): any => {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' }
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_m, e: string) => ENTITIES[e] ?? _m)
const stripTags = (s: string) => decode(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

/** A date as the lists give one: ISO, "2026-11-27 15:40:24 UTC", an RSS date, or milliseconds. */
export function listDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null
  let d: Date
  if (typeof v === 'number') d = new Date(v)
  else {
    const s = String(v).trim()
    d = new Date(/^\d{4}-\d{2}-\d{2} \d/.test(s) ? s.replace(/ UTC$/, 'Z').replace(' ', 'T') : s)
  }
  return Number.isNaN(d.getTime()) ? null : d
}

/** Each <name>…</name> in an XML list. */
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1])
const tag = (xml: string, name: string) => tags(xml, name)[0] ?? ''

const path1 = (u: URL) => u.pathname.split('/')[1] ?? ''
/** The part before `base` in a host, as one label: "acme" in acme.recruitee.com. */
const subOf = (u: URL, base: string) => {
  const host = u.hostname.toLowerCase()
  if (!host.endsWith(`.${base}`)) return null
  const sub = host.slice(0, -base.length - 1)
  return sub.includes('.') ? null : sub
}

function readLever(body: string): BoardList | null {
  const j = json(body)
  if (!Array.isArray(j)) return null
  return {
    company: null,
    jobs: j.map((x: any) => ({ title: str(x?.text), postedAt: listDate(x?.createdAt), url: str(x?.hostedUrl) || null, text: `${str(x?.descriptionPlain)} ${str(x?.additionalPlain)}`, team: str(x?.categories?.team) || str(x?.categories?.department) || undefined })),
  }
}

/** Job systems with a public list of a company's open jobs (each checked on real boards, 2026-12-02). */
export const BOARDS: BoardSystem[] = [
  {
    id: 'greenhouse',
    label: 'Greenhouse',
    slugOf: (u) => {
      const host = u.hostname.toLowerCase()
      if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(host)) return path1(u) === 'embed' ? u.searchParams.get('for') : path1(u)
      return host === 'boards-api.greenhouse.io' ? (u.pathname.split('/')[3] ?? null) : null
    },
    listUrl: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs`,
    wordsUrl: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs?content=true`,
    pageUrl: (s) => `https://job-boards.greenhouse.io/${encodeURIComponent(s)}`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j?.jobs)) return null
      return {
        company: str(j.jobs[0]?.company_name) || null,
        jobs: j.jobs.map((x: any) => ({ title: str(x?.title), postedAt: listDate(x?.first_published ?? x?.updated_at), url: str(x?.absolute_url) || null, text: stripTags(str(x?.content)), team: str(x?.departments?.[0]?.name) || undefined })),
      }
    },
  },
  {
    id: 'lever',
    label: 'Lever',
    slugOf: (u) => (u.hostname.toLowerCase() === 'jobs.lever.co' ? path1(u) : null),
    listUrl: (s) => `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`,
    pageUrl: (s) => `https://jobs.lever.co/${encodeURIComponent(s)}`,
    read: readLever,
  },
  {
    id: 'lever-eu',
    label: 'Lever',
    slugOf: (u) => (u.hostname.toLowerCase() === 'jobs.eu.lever.co' ? path1(u) : null),
    listUrl: (s) => `https://api.eu.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`,
    pageUrl: (s) => `https://jobs.eu.lever.co/${encodeURIComponent(s)}`,
    read: readLever,
  },
  {
    id: 'ashby',
    label: 'Ashby',
    slugOf: (u) => (u.hostname.toLowerCase() === 'jobs.ashbyhq.com' ? path1(u) : null),
    listUrl: (s) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}`,
    pageUrl: (s) => `https://jobs.ashbyhq.com/${encodeURIComponent(s)}`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j?.jobs)) return null
      return {
        company: null,
        jobs: j.jobs
          .filter((x: any) => x?.isListed !== false)
          .map((x: any) => ({ title: str(x?.title), postedAt: listDate(x?.publishedAt), url: str(x?.jobUrl) || null, text: str(x?.descriptionPlain), team: str(x?.department) || str(x?.team) || undefined })),
      }
    },
  },
  {
    id: 'workable',
    label: 'Workable',
    slugOf: (u) => {
      const host = u.hostname.toLowerCase()
      if (host === 'apply.workable.com') return ['api', 'j'].includes(path1(u)) ? null : path1(u)
      return subOf(u, 'workable.com')
    },
    listUrl: (s) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(s)}`,
    wordsUrl: (s) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(s)}?details=true`,
    pageUrl: (s) => `https://apply.workable.com/${encodeURIComponent(s)}/`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j?.jobs)) return null
      return {
        company: str(j.name) || null,
        jobs: j.jobs.map((x: any) => ({ title: str(x?.title), postedAt: listDate(x?.published_on ?? x?.created_at), url: str(x?.url) || null, text: stripTags(str(x?.description)), team: str(x?.department) || undefined })),
      }
    },
  },
  {
    id: 'smartrecruiters',
    label: 'SmartRecruiters',
    slugOf: (u) => (/^(jobs|careers)\.smartrecruiters\.com$/.test(u.hostname.toLowerCase()) ? path1(u) : null),
    listUrl: (s) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s)}/postings?limit=100`,
    pageUrl: (s) => `https://careers.smartrecruiters.com/${encodeURIComponent(s)}`,
    read: (body) => {
      const j = json(body)
      // A company it doesn't know answers like one with no jobs: only a list with jobs is an answer.
      if (!Array.isArray(j?.content) || !j.content.length) return null
      return {
        company: str(j.content[0]?.company?.name) || null,
        total: typeof j.totalFound === 'number' ? j.totalFound : undefined,
        jobs: j.content.map((x: any) => ({ title: str(x?.name), postedAt: listDate(x?.releasedDate), url: null, text: '', team: str(x?.department?.label) || undefined })),
      }
    },
  },
  {
    id: 'teamtailor',
    label: 'Teamtailor',
    slugOf: (u) => subOf(u, 'teamtailor.com'),
    listUrl: (s) => `https://${s}.teamtailor.com/jobs.rss`,
    pageUrl: (s) => `https://${s}.teamtailor.com/jobs`,
    read: (body) => {
      if (!/<rss\b|<channel\b/.test(body)) return null
      const channel = tag(body, 'channel')
      return {
        company: stripTags(tag(channel.split('<item')[0] ?? '', 'title')) || null,
        jobs: tags(body, 'item').map((x) => ({ title: stripTags(tag(x, 'title')), postedAt: listDate(stripTags(tag(x, 'pubDate'))), url: stripTags(tag(x, 'link')) || null, text: stripTags(tag(x, 'description')) })),
      }
    },
  },
  {
    id: 'recruitee',
    label: 'Recruitee',
    slugOf: (u) => subOf(u, 'recruitee.com'),
    listUrl: (s) => `https://${s}.recruitee.com/api/offers/`,
    pageUrl: (s) => `https://${s}.recruitee.com/`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j?.offers)) return null
      const offers = j.offers.filter((x: any) => (x?.status ?? 'published') === 'published')
      return {
        company: str(j.offers[0]?.company_name) || null,
        jobs: offers.map((x: any) => ({ title: str(x?.title), postedAt: listDate(x?.published_at ?? x?.created_at), url: str(x?.careers_url) || null, text: stripTags(`${str(x?.description)} ${str(x?.requirements)}`), team: str(x?.department) || undefined })),
      }
    },
  },
  {
    id: 'personio',
    label: 'Personio',
    slugOf: (u) => subOf(u, 'jobs.personio.de') ?? subOf(u, 'jobs.personio.com'),
    listUrl: (s) => `https://${s}.jobs.personio.de/xml`,
    pageUrl: (s) => `https://${s}.jobs.personio.de/`,
    read: (body) => {
      if (!/<workzag-jobs\b/.test(body)) return null
      const positions = tags(body, 'position')
      return {
        company: stripTags(tag(positions[0] ?? '', 'subcompany')) || null,
        jobs: positions.map((x) => ({ title: stripTags(tag(x, 'name')), postedAt: listDate(stripTags(tag(x, 'createdAt'))), url: null, text: stripTags(tag(x, 'jobDescriptions')), team: stripTags(tag(x, 'department')) || undefined })),
      }
    },
  },
  {
    id: 'breezy',
    label: 'Breezy',
    slugOf: (u) => subOf(u, 'breezy.hr'),
    listUrl: (s) => `https://${s}.breezy.hr/json`,
    pageUrl: (s) => `https://${s}.breezy.hr/`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j)) return null
      return {
        company: str(j[0]?.company?.name) || null,
        jobs: j.map((x: any) => ({ title: str(x?.name), postedAt: listDate(x?.published_date), url: str(x?.url) || null, text: '' })),
      }
    },
  },
  {
    id: 'pinpoint',
    label: 'Pinpoint',
    slugOf: (u) => subOf(u, 'pinpointhq.com'),
    listUrl: (s) => `https://${s}.pinpointhq.com/postings.json`,
    pageUrl: (s) => `https://${s}.pinpointhq.com/`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j?.data)) return null
      return { company: null, jobs: j.data.map((x: any) => ({ title: str(x?.title), postedAt: null, url: str(x?.url) || null, text: stripTags(str(x?.description)) })) }
    },
  },
  {
    id: 'rippling',
    label: 'Rippling',
    slugOf: (u) => (u.hostname.toLowerCase() === 'ats.rippling.com' ? path1(u) : null),
    listUrl: (s) => `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(s)}/jobs`,
    pageUrl: (s) => `https://ats.rippling.com/${encodeURIComponent(s)}/jobs`,
    read: (body) => {
      const j = json(body)
      if (!Array.isArray(j)) return null
      return { company: null, jobs: j.map((x: any) => ({ title: str(x?.name), postedAt: null, url: str(x?.url) || null, text: '' })) }
    },
  },
]

/* ------------------------------------------------------------ finding boards */

/** Names that are a system's own pages, not a company's board. */
const RESERVED = new Set(['www', 'app', 'api', 'apply', 'help', 'support', 'status', 'blog', 'docs', 'embed', 'jobs', 'job', 'careers', 'career', 'j', 'v0', 'v1', 'static', 'assets', 'cdn', 'marketplace', 'developers', 'developer', 'go', 'info', 'login', 'signup', 'search', 'postings', 'boards', 'board', 'widget', 'resources', 'partners', 'en', 'de', 'fr', 'es', 'nl', 'na', 'eu'])
const SLUG = /^[a-z0-9][a-z0-9._-]{0,79}$/i

export interface FoundBoard {
  system: BoardSystem
  slug: string
}

/** The board an address is on, or null when it isn't a job system's. */
export const boardOf = (u: URL): FoundBoard | null => {
  for (const system of BOARDS) {
    const slug = system.slugOf(u)
    if (slug && SLUG.test(slug) && !RESERVED.has(slug.toLowerCase())) return { system, slug }
  }
  return null
}

/** Every job board a page's HTML points to, in links, embeds or scripts. */
export function boardsIn(html: string): FoundBoard[] {
  const text = html.replace(/\\\//g, '/').replace(/&amp;/g, '&')
  const found = new Map<string, FoundBoard>()
  for (const m of text.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s"'<>\\)]*)?/gi)) {
    let u: URL
    try {
      u = new URL(m[0].startsWith('//') ? `https:${m[0]}` : m[0])
    } catch {
      continue
    }
    const board = boardOf(u)
    if (board) found.set(`${board.system.id}|${board.slug.toLowerCase()}`, board)
  }
  return [...found.values()]
}

const CAREERS_PATH = /\/(careers?|jobs?|vacancies|join(-us|-our-team|-the-team)?|work-(with|for)-us|hiring|opportunities)(\/|$|\.|\?|#)/i
const CAREERS_WORDS = /\b(careers?|jobs|vacanc(y|ies)|join (us|our team|the team)|work (with|for) us|we'?re hiring|open (roles|positions))\b/i

/** Links on a page to the same site's careers page, those whose address says so first. */
export function careersLinks(html: string, pageUrl: string, sameSite: (host: string) => boolean): string[] {
  const byPath: string[] = []
  const byWords: string[] = []
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let u: URL
    try {
      u = new URL(decode(m[1]), pageUrl)
    } catch {
      continue
    }
    if (!/^https?:$/.test(u.protocol) || !sameSite(u.hostname.toLowerCase())) continue
    u.hash = ''
    const href = u.toString()
    if (CAREERS_PATH.test(u.pathname) || /^(careers?|jobs)\./i.test(u.hostname)) byPath.push(href)
    else if (CAREERS_WORDS.test(stripTags(m[2]))) byWords.push(href)
  }
  return [...new Set([...byPath, ...byWords])]
}

/* ---------------------------------------------------------- whose board */

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}

/** The board names a company's domain would have: "acme" for acme.co.uk, and its name for getacme.com (parseHiring's rule). */
export function guessedSlugs(c: SignalCompany): string[] {
  const domain = c.domain?.toLowerCase().replace(/^www\./, '')
  if (!domain) return []
  const label = siteDomain(domain).split('.')[0] ?? ''
  const key = nameKey(c)
  const slugs = [label, label.replace(/-/g, '')]
  if (key && label.replace(/-/g, '').includes(key) && label.length - key.length <= 3) slugs.push(key)
  return [...new Set(slugs)].filter((s) => s.length >= 3 && SLUG.test(s) && !RESERVED.has(s))
}

/** Endings no one country's: a one-word name there is the one the boards have, more often than not. */
const GENERIC_ENDING = /^[a-z0-9-]+\.(com|io|ai|co|app|dev|tech|so|xyz)$/

/**
 * Whether a board found by its name alone (`slug`) is the company's, by what
 * the board says of itself.
 */
export function boardIsTheirs(c: SignalCompany, list: BoardList, slug: string): boolean {
  const domain = c.domain?.toLowerCase().replace(/^www\./, '')
  if (!domain) return false
  const site = siteDomain(domain)
  // A job on their own site, or their address in a job's words.
  if (list.jobs.some((j) => j.url && siteDomain(hostOf(j.url)) === site)) return true
  if (list.jobs.some((j) => j.text.toLowerCase().includes(site))) return true
  // Anything else is only as sure as the name, and only for a board named after the domain itself:
  // "paradigm" isn't neparadigm.com's, whatever its jobs say of a Paradigm.
  const label = site.split('.')[0] ?? ''
  if (slug.toLowerCase() !== label && slug.toLowerCase() !== label.replace(/-/g, '')) return false
  // Not a name other companies share, nor one word at a country's own ending, which the company at
  // the .com often has as well (bramble.co.uk's board isn't the Bramble on Greenhouse; gymshark.com's is).
  const oneWord = !companyKey(plainName(c.name)).trim().includes(' ')
  if (isAmbiguous(c) || (oneWord && !GENERIC_ENDING.test(site))) return false
  const key = nameKey(c)
  if (key.length < 4) return false
  if (list.company) return squash(companyKey(plainName(list.company))) === key
  // A board that doesn't name the company: their name in a job's words, never for one word, which
  // a job mentions in passing as easily as its employer.
  return !oneWord && list.jobs.some((j) => squash(companyKey(`${j.title} ${j.text}`)).includes(key))
}

/* ------------------------------------------------------------------ signal */

/** Standing ads that aren't a job: "General application", "Talent pool". */
const NOT_A_ROLE = /\b(general application|speculative|open application|spontaneous|unsolicited|talent (pool|community|network)|future (opportunities|roles|vacancies)|register (your )?interest|expression of interest|don'?t see (a|the|your) (role|job|position))\b/i
const MONTH_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A list's jobs that are jobs: standing ads left out. */
export const rolesOf = (list: BoardList) => list.jobs.filter((j) => j.title && !NOT_A_ROLE.test(j.title))
/** How many jobs a board has open, standing ads left out. */
export const openRoles = (list: BoardList) => rolesOf(list).length + Math.max(0, (list.total ?? 0) - list.jobs.length)

/** "Hiring · 4 open roles", from a board's list, or null when nothing's open. */
export function boardSignal(board: FoundBoard, list: BoardList, now = new Date()): Signal | null {
  const roles = rolesOf(list)
  const count = openRoles(list)
  if (count <= 0) return null
  const newest = roles
    .map((j) => j.postedAt)
    .filter((d): d is Date => d !== null && d.getTime() <= now.getTime() + 86_400_000)
    .sort((a, b) => b.getTime() - a.getTime())[0]
  const when = newest ? `, the latest posted ${newest.getUTCDate()} ${MONTH_LABEL[newest.getUTCMonth()]} ${newest.getUTCFullYear()}` : ''
  return {
    kind: 'hiring',
    label: `Hiring · ${count.toLocaleString('en-GB')} open ${count === 1 ? 'role' : 'roles'}`,
    detail: `Listed on their ${board.system.label} job board${when}.`,
    at: (newest ?? now).toISOString().slice(0, 10),
    url: board.system.pageUrl(board.slug),
    source: 'web',
  }
}

/* -------------------------------------------------------------------- run */

export interface BoardDeps {
  /** Asks a job system's public list: its status and body. */
  fetchList?: (url: string) => Promise<{ status: number; body: string }>
  /** Reads a page of the company's site (publicPage.ts). */
  readPage?: (url: string, sameSite: (host: string) => boolean) => Promise<PageAnswer>
  page?: PageDeps
  now?: Date
}

export interface BoardAnswer {
  /** A board that's the company's answered: `signal` is the answer, jobs or none. */
  found: boolean
  signal: Signal | null
  /** How the board was known: linked from their site, or named after their domain. */
  how?: 'site' | 'guess'
  system?: string
  /** The board that answered and what it listed, for a caller that keeps boards (the host's daily watch). */
  board?: { system: string; slug: string }
  list?: BoardList
  /** For the counts: pages of their site read, and job lists asked. */
  pagesRead: number
  listsAsked: number
}

const LIST_TIMEOUT_MS = 10_000
const LIST_MAX_BYTES = 6_000_000
const AT_ONCE = 6
/** Careers pages read after the home page, at most. */
const MAX_CAREERS_PAGES = 2

async function defaultFetchList(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, {
    redirect: 'manual',
    headers: { accept: 'application/json, application/rss+xml, application/xml;q=0.9, */*;q=0.5', 'user-agent': 'MagpieCRM job board check (+https://magpiecrm.com)' },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  })
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {})
    return { status: res.status, body: '' }
  }
  const body = await res.text()
  return { status: 200, body: body.length > LIST_MAX_BYTES ? '' : body }
}

async function inTurn<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await run(items[i])
      }
    }),
  )
  return out
}

/**
 * A board's open jobs now, or null when it gives no list (no such board, or
 * it couldn't be asked). With `words`, each job's own words too where the
 * system has them at another address, falling back to the plain list.
 */
export async function askBoard(board: FoundBoard, deps: Pick<BoardDeps, 'fetchList'> & { words?: boolean } = {}): Promise<BoardList | null> {
  const fetchList = deps.fetchList ?? defaultFetchList
  const urls = [...(deps.words && board.system.wordsUrl ? [board.system.wordsUrl(board.slug)] : []), board.system.listUrl(board.slug)]
  for (const url of urls) {
    try {
      const res = await fetchList(url)
      const list = res.status === 200 ? board.system.read(res.body) : null
      if (list) return list
    } catch {
      // The next address, or no answer.
    }
  }
  return null
}

/** A board by its system's id and its name, as kept: null for a system this no longer knows. */
export function boardBy(system: string, slug: string): FoundBoard | null {
  const s = BOARDS.find((b) => b.id === system)
  return s && SLUG.test(slug) ? { system: s, slug } : null
}

/**
 * A "Hiring" the web search found on a job system's page (parseHiring),
 * checked against that board's list now: its count and latest date, or
 * nothing when no job is open any more. Unchanged when the list can't be
 * asked, or the page isn't a board's.
 */
export async function confirmByBoard(signal: Signal | null, deps: Pick<BoardDeps, 'fetchList' | 'now'> = {}): Promise<Signal | null> {
  if (!signal?.url) return signal
  let board: FoundBoard | null = null
  try {
    board = boardOf(new URL(signal.url))
  } catch {
    return signal
  }
  if (!board) return signal
  try {
    const res = await (deps.fetchList ?? defaultFetchList)(board.system.listUrl(board.slug))
    const list = res.status === 200 ? board.system.read(res.body) : null
    return list ? boardSignal(board, list, deps.now ?? new Date()) : signal
  } catch {
    return signal
  }
}

/** Whether a company is hiring, from its own job board; `found` false when no board of theirs answered. */
export async function jobBoardHiring(c: SignalCompany, deps: BoardDeps = {}): Promise<BoardAnswer> {
  const answer: BoardAnswer = { found: false, signal: null, pagesRead: 0, listsAsked: 0 }
  const domain = c.domain?.trim().toLowerCase().replace(/^www\./, '')
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return answer
  const now = deps.now ?? new Date()
  const site = siteDomain(domain)
  const sameSite = (host: string) => siteDomain(host.replace(/^www\./, '')) === site
  const read = deps.readPage ?? ((url: string, same: (host: string) => boolean) => readPublicPage(url, same, deps.page))
  const fetchList = deps.fetchList ?? defaultFetchList

  /** A board's list, or null when it isn't one. */
  const ask = async (board: FoundBoard): Promise<BoardList | null> => {
    answer.listsAsked++
    try {
      const res = await fetchList(board.system.listUrl(board.slug))
      return res.status === 200 ? board.system.read(res.body) : null
    } catch {
      return null
    }
  }
  /** The board with the most open roles, of those that answered. */
  const best = (answered: Array<{ board: FoundBoard; list: BoardList }>, how: 'site' | 'guess'): BoardAnswer | null => {
    if (!answered.length) return null
    const top = [...answered].sort((a, b) => openRoles(b.list) - openRoles(a.list))[0]
    return { ...answer, found: true, signal: boardSignal(top.board, top.list, now), how, system: top.board.system.id, board: { system: top.board.system.id, slug: top.board.slug }, list: top.list }
  }
  /** The board a redirect off their site went to, if it went to one. */
  const boardAt = (url: string | undefined) => {
    try {
      return url ? boardOf(new URL(url)) : null
    } catch {
      return null
    }
  }

  // Their own site: the home page, then its careers page, for a link to a board.
  let linked: FoundBoard[] = []
  const home = await read(`https://${domain}/`, sameSite)
  answer.pagesRead++
  const homeOff = boardAt(home.offSite)
  if (homeOff) linked = [homeOff]
  if (home.page) {
    linked = boardsIn(home.page.html)
    if (!linked.length) {
      const links = careersLinks(home.page.html, home.page.url, sameSite)
      const pages = (links.length ? links : [new URL('/careers', home.page.url).toString()]).slice(0, MAX_CAREERS_PAGES)
      for (const url of pages) {
        const page = await read(url, sameSite)
        answer.pagesRead++
        const off = boardAt(page.offSite)
        linked = off ? [off] : page.page ? boardsIn(page.page.html) : []
        if (linked.length) break
      }
    }
  }
  if (linked.length) {
    const lists = await inTurn(linked.slice(0, 3), AT_ONCE, async (board) => ({ board, list: await ask(board) }))
    const fromSite = best(lists.filter((l): l is { board: FoundBoard; list: BoardList } => l.list !== null), 'site')
    if (fromSite) return fromSite
  }

  // Boards named after their domain, each taken only where the board ties itself to them.
  const guesses = guessedSlugs(c).flatMap((slug) => BOARDS.map((system) => ({ system, slug })))
  const lists = await inTurn(guesses, AT_ONCE, async (board) => ({ board, list: await ask(board) }))
  // An empty one isn't an answer: a company that's moved to another system often leaves its old account behind.
  const theirs = lists.filter((l): l is { board: FoundBoard; list: BoardList } => l.list !== null && openRoles(l.list) > 0 && boardIsTheirs(c, l.list, l.board.slug))
  return best(theirs, 'guess') ?? answer
}
