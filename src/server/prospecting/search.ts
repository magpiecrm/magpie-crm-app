// Entry points shared by the server functions and the copilot's tools, so both
// get the same caching, suppression and save behaviour.

import { createHash } from 'node:crypto'
import { env } from '../env'
import { refineFromProfile } from './refine'
import { bucketOf, PAGE_SIZES, ProfileUnconfirmed, type CompanyFilters, type CompanyResult, type CompanySource, type Page, type PeopleFilters, type PeopleSource, type PersonResult, type Signal, type SignalKind } from './types'
import { HELD_CURSOR, hasSignal, newInRoleSignal, pageNameOf, signalKey, stillChecking, withSignals } from './signals'
import { companySignals, fundedCompaniesAhead, WEB_SIGNAL_KINDS, type WebSignalKind } from './companySignals'
import { forgetWarmIndex, warmFor, warmIndex, warmSignal, warmTargets, warmTargetsByName, warmWithoutName, warmWithoutRef } from './warmAccounts'
import { hasConfirmedFormat, isKnownCatchAll, isKnownNoMail, isKnownSilent, surnameHidden, trustedPattern } from './emailFinder'
import { FINDER_VERSION, unverifiableEntries } from './unverifiable'
import { guessesChangedFor } from './patterns'
import { sharedCatchAll, sharedCatchAllVerdicts, type SharedVerdict } from './sharedCatchAll'
import { hostCompaniesPerRound, noTitleBatches } from './hostRules'
import { companyNamer, companyPageReader, companyWebsite, findCompanyByName, isCompanyName, plainlySameCompany } from './companies'
import { findCompanySite, knownToHaveNoSite } from './companySite'
import { isPlatformDomain } from './platformDomains'
import { webSearcher } from './webSearch'
import { knownPeople } from './sharedPeople'
import { logSearch, newSearchId } from './searchLog'
import { placesFor, type PlacesPlan } from './searchPlaces'
import type { VerifiedFunnel } from './verifiedPeopleSource'
import { companyKey, cursorIsNoTitle, fitsTitles, inHeadcountBuckets, meterCredits, onlySmallCompanies, sameCompanyName, searchesForTitles, slugFromCompanyUrl } from './socialfetch'
import { classifySeniority } from './seniority'
import { emailHash, hashesFor, isSuppressed, profileHash } from './suppression'

export async function searchCompanies(filters: CompanyFilters): Promise<Page<CompanyResult>> {
  const { demoMode, demoCompanySearch } = await import('./demoMask')
  return demoMode() ? demoCompanySearch(filters, searchCompaniesUnmasked) : searchCompaniesUnmasked(filters)
}

async function searchCompaniesUnmasked(filters: CompanyFilters): Promise<Page<CompanyResult>> {
  const { getSource } = await import('./runtime')
  const { db } = await import('../db')
  const { remaining, requireAllowance } = await import('../allowance')
  // Browsing companies is free, but not once the plan's prospects are used up.
  if (remaining('prospects') < 1) requireAllowance('prospects')
  const page = await getSource().searchCompanies(filters)

  // A domain the user entered by hand beats the provider's (often missing) one.
  for (const company of page.items) {
    const cached = db.getProspectCompany(company.ref)
    if (cached?.domain_source === 'user' || (!company.domain && cached?.domain)) company.domain = cached.domain
  }
  // Mark companies whose mail domain is already known to accept every
  // address: searching for people there can't produce a verified email.
  const now = Date.now()
  const worthIt = await formatConfirmedAt(db)
  for (const company of page.items) {
    if (company.domain && isKnownCatchAll(company.domain, (d) => db.getEmailDomain(d), now) && !worthIt(company.domain)) company.catchAll = true
  }
  // In a hosted copy, also those any other copy there has found out about.
  const unmarked = page.items.filter((c) => !c.catchAll && !(c.domain && worthIt(c.domain)))
  const shared = await sharedCatchAll(unmarked.map((c) => ({ ref: c.ref, domain: c.domain })))
  unmarked.forEach((c, i) => shared[i] && (c.catchAll = true))
  // Companies where the workspace's own email, forms or proposals found interest lately (warmAccounts.ts).
  const warm = warmIndex(db.data)
  for (const company of page.items) {
    const signal = warmFor(warm, { domain: company.domain, ref: company.ref })
    if (signal) company.signals = [signal]
  }

  // Companies and domains are non-personal, so they're cached globally.
  db.upsertProspectCompanies(
    page.items.map((c) => ({
      ref: c.ref,
      name: c.name,
      domain: c.domain,
      domain_source: 'socialfetch' as const,
      headcount: c.headcount,
      slug: slugFromCompanyUrl(c.linkedinUrl),
    })),
  )
  return forThisCopy(page)
}

/**
 * The notes a copy shows: its warnings, then the details of how the page was
 * put together, except in a copy whose data is run by its host, where how
 * searches are run and paid for is the host's business.
 */
function forThisCopy<T extends { warnings: string[]; details?: string[] }>(page: T): T {
  const { details = [], ...rest } = page
  return { ...rest, warnings: env.prospectingManaged() ? page.warnings : [...page.warnings, ...details] } as T
}

/** Company with a known domain where possible; fetches the company page once if needed. */
export async function resolveCompany(ref: string): Promise<{ ref: string; domain: string | null; catchAll: boolean }> {
  const { demoMode, demoResolveCompany } = await import('./demoMask')
  return demoMode() ? demoResolveCompany(ref, resolveCompanyUnmasked) : resolveCompanyUnmasked(ref)
}

async function resolveCompanyUnmasked(ref: string): Promise<{ ref: string; domain: string | null; catchAll: boolean }> {
  const { getSource } = await import('./runtime')
  const { db } = await import('../db')
  const { resolveCompanyDomain } = await import('./companies')
  const name = db.getProspectCompany(ref)?.name ?? ref
  const domain = await resolveCompanyDomain(ref, name, getSource(), db)
  // Known here, or (in a hosted copy) by any other copy there: the page asks
  // before spending a search on a company where nothing can be verified.
  if (domain && (await formatConfirmedAt(db))(domain)) return { ref, domain, catchAll: false }
  const catchAll = companyIsCatchAll(domain, db) || (await sharedCatchAll([{ ref, domain }]))[0]
  return { ref, domain, catchAll }
}

/** Whether a company's mail domain is already known to accept every address (cache only). */
export function companyIsCatchAll(domain: string | null, db: Db): boolean {
  return Boolean(domain && isKnownCatchAll(domain, (d) => db.getEmailDomain(d), Date.now()))
}

/**
 * While `format_confirmed` guesses are handed over (Settings → Prospect
 * search), a catch-all company whose format is well established isn't a dead
 * end: this says which, for search not to mark or hide it. Always false
 * otherwise.
 */
async function formatConfirmedAt(db: Db): Promise<(domain: string) => boolean> {
  const { allowsFormatConfirmed } = await import('./settings')
  if (!allowsFormatConfirmed()) return () => false
  const { cachedSharedFormat } = await import('./sharedFormats')
  const { prospectingRules } = await import('./hostRules')
  const deps = {
    getDomain: (d: string) => db.getEmailDomain(d),
    knownAddresses: (d: string) => db.knownAddressesAt(d),
    cachedSharedFormat,
    formatConfirmedAt: prospectingRules().formatConfirmed,
  }
  const now = Date.now()
  const memo = new Map<string, boolean>()
  return (domain) => {
    if (!memo.has(domain)) memo.set(domain, hasConfirmedFormat(domain, deps, now))
    return memo.get(domain)!
  }
}

/** Profile lookups run at once: SocialFetch sets no rate limit, and each takes about 2 seconds. */
const ENRICH_CONCURRENCY = 8
/** What one profile lookup costs, in SocialFetch credits. */
/**
 * How lately the host's shared database must have verified someone's email
 * for it to say where they work when their headline doesn't.
 */
const SHARED_FRESH_MS = 90 * 24 * 60 * 60_000

type Db = typeof import('../db')['db']
/** Where someone works, as far as matching it to a company goes: the name, and the company page if there is one. */
type Employer = Pick<PersonResult, 'company' | 'companyRef' | 'companySlug'>

interface Enriched {
  person: PersonResult
  refined: boolean
  /** The lookup itself failed (e.g. out of credits); nothing was learned. */
  error?: string
  /** The profile couldn't be read (ProfileUnconfirmed): nothing learned, nothing charged. */
  unconfirmed?: boolean
}

/**
 * One profile lookup (3 credits): the person's real current title and
 * employer. `searched`: whether an employer is one the search is for, which
 * decides the job shown for someone who holds several.
 */
async function enrichOne(
  person: PersonResult,
  source: PeopleSource,
  db: Db,
  searched?: (job: Employer) => boolean,
  /** Whether a job title is one searched for, and a count of which job was taken (refineFromProfile). */
  opts: { titleFits?: (title: string) => boolean; noted?: (how: 'other' | 'refused') => void } = {},
): Promise<Enriched> {
  let profile: PersonResult | null
  try {
    profile = await source.getPerson(person.profileUrl)
  } catch (err: any) {
    if (err instanceof ProfileUnconfirmed) return { person, refined: false, unconfirmed: true }
    // Keep the search result rather than failing the whole page the user
    // already paid for; not marked checked, so saving can try again.
    return { person, refined: false, error: String(err?.message ?? err) }
  }
  const refined = refineFromProfile(person, profile, searched, opts)
  if (!refined) return { person: { ...person, profileChecked: true }, refined: false }
  return {
    refined: true,
    person: {
      ...refined,
      profileChecked: true,
      companyDomain: refined.companyRef ? (db.getProspectCompany(refined.companyRef)?.domain ?? null) : person.companyDomain,
    },
  }
}

/**
 * People already saved as contacts are filled in from the contact (title,
 * company, email) instead of paying for their profile again; people only
 * revealed before are marked. Matched through the profile hashes in the
 * disclosure log, so nothing new is stored. Returns how many were saved.
 */
function markPreviouslySeen(items: PersonResult[], db: Db): number {
  const savedAs = new Map<string, string>()
  const revealed = new Set<string>()
  for (const d of db.getDisclosures()) {
    if (!d.profile_hash) continue
    if (d.event === 'saved') savedAs.set(d.profile_hash, d.contact_hash)
    else if (d.event === 'revealed') revealed.add(d.profile_hash)
  }
  if (savedAs.size === 0 && revealed.size === 0) return 0

  let contactsByHash: Map<string, (typeof db.data.contacts)[number]> | null = null
  let saved = 0
  items.forEach((p, i) => {
    const hash = profileHash(p.profileUrl)
    if (!hash) return
    const contactHash = savedAs.get(hash)
    if (contactHash) {
      contactsByHash ??= new Map(db.data.contacts.map((c) => [emailHash(c.email), c]))
      const contact = contactsByHash.get(contactHash)
      // A deleted contact falls through to a normal lookup.
      if (contact) {
        items[i] = {
          ...p,
          title: contact.job_title || p.title,
          seniority: contact.job_title ? classifySeniority(contact.job_title) : p.seniority,
          company: contact.company || p.company,
          email: contact.email,
          emailStatus: contact.email_status,
          previously: 'saved',
          profileChecked: true,
        }
        saved++
        return
      }
    }
    // Their email was never kept, so they're still looked up.
    if (revealed.has(hash)) items[i] = { ...p, previously: 'revealed' }
  })
  return saved
}

const nameKey = (first: string | null | undefined, last: string | null | undefined, domain: string) =>
  `${(first ?? '').trim().toLowerCase()}|${(last ?? '').trim().toLowerCase()}|${domain.toLowerCase()}`

/**
 * Whether a person is already a contact: same first and last name, with an
 * email at their company's domain or the same company name.
 */
function contactMatcher(db: Db): (p: PersonResult) => boolean {
  const keys = new Set<string>()
  for (const c of db.data.contacts) {
    if (!c.first_name || !c.last_name) continue
    const domain = c.email.split('@')[1]
    if (domain) keys.add(nameKey(c.first_name, c.last_name, domain))
    if (c.company && companyKey(c.company)) keys.add(nameKey(c.first_name, c.last_name, `@${companyKey(c.company)}`))
  }
  return (p) =>
    (Boolean(p.companyDomain) && keys.has(nameKey(p.firstName, p.lastName, p.companyDomain!.replace(/^www\./, '')))) ||
    (Boolean(p.company && companyKey(p.company)) && keys.has(nameKey(p.firstName, p.lastName, `@${companyKey(p.company)}`)))
}

/**
 * A headline's title saying they've left their job: "Former CFO", "Ex-Head
 * of Sales", "Retired", "Open to work". Not "Ex-Googler, now …".
 */
const NOT_WORKING = /^(?:(?:ex[-\s]|former\b|formerly\b|retired\b)(?!.*(?:\bnow\b|,|\/))|open to work\b)/i

/**
 * Leaves out, before their profile is paid for, people the search hit already
 * shows aren't worth one: a headline saying they've left their job, an
 * existing contact (same name, and the headline's company or its domain),
 * and, while unverifiable people are hidden, anyone whose headline names a
 * company already known to accept every address or take no email. Only the
 * headline and the company cache are used (never a lookup), so an out-of-date
 * headline can leave out someone who has since moved somewhere verifiable.
 * Returns the profile URLs left out.
 */
async function skipBeforeLookup(
  people: PersonResult[],
  db: Db,
  opts: { hideUnverifiable: boolean; includeContacts: boolean; tally: Tally },
): Promise<Set<string>> {
  const skip = new Set<string>()
  for (const p of people) {
    if (NOT_WORKING.test(p.title.trim())) {
      skip.add(p.profileUrl)
      opts.tally.skippedNotWorking++
    }
  }
  // The headline's company, when the cache knows exactly one domain by that name.
  const domains = new Map<string, Set<string | null>>()
  for (const c of db.data.prospect_companies ?? []) {
    const key = companyKey(c.name)
    if (!key) continue
    if (!domains.has(key)) domains.set(key, new Set())
    domains.get(key)!.add(c.domain?.replace(/^www\./, '') ?? null)
  }
  const domainOf = (p: PersonResult): string | null => {
    if (p.companyDomain) return p.companyDomain
    const found = p.company ? domains.get(companyKey(p.company)) : undefined
    return found?.size === 1 ? [...found][0] : null
  }
  const rest = people.filter((p) => !skip.has(p.profileUrl))

  if (!opts.includeContacts) {
    const isContact = contactMatcher(db)
    for (const p of rest) {
      if (isContact({ ...p, companyDomain: domainOf(p) })) {
        skip.add(p.profileUrl)
        opts.tally.skippedContact++
        opts.tally.inContacts++
      }
    }
  }

  if (opts.hideUnverifiable) {
    const now = Date.now()
    const worthIt = await formatConfirmedAt(db)
    const unknown: Array<{ p: PersonResult; domain: string }> = []
    for (const p of rest) {
      const domain = domainOf(p)
      if (skip.has(p.profileUrl) || !domain || worthIt(domain)) continue
      const known = (d: string) => db.getEmailDomain(d)
      if (knownDeadEnd(domain, known, now)) {
        skip.add(p.profileUrl)
        opts.tally.skippedUnverifiable++
      } else {
        unknown.push({ p, domain })
      }
    }
    // In a hosted copy, also companies another copy there has found out about.
    const shared = await sharedCatchAll(unknown.map(({ domain }) => ({ ref: null, domain })))
    unknown.forEach(({ p }, i) => {
      if (!shared[i]) return
      skip.add(p.profileUrl)
      opts.tally.skippedUnverifiable++
    })
  }
  return skip
}

/**
 * How long a batch of people waits, once everything else about it is known,
 * for the tests of their companies' mail domains to finish before it's
 * shown. The tests start as each company's website is learned, so most of
 * their time runs alongside the rest of the batch's work. One still waiting
 * its turn after this carries on, and is known about by the next batch, the
 * next search or a Reveal.
 */
const AHEAD_MS = 20_000
/**
 * The same for a verified search, which already takes minutes. A company that
 * accepts every address takes two checks in separate sessions, so those left
 * waiting after AHEAD_MS were nearly all such companies (16 lookups in 16 at
 * hq, 2026-11-01), shown and charged for with no email to find.
 */
const VERIFIED_AHEAD_MS = 75_000

/**
 * Tests of mail domains nobody has looked an email up at yet, made while a
 * batch of people is put together: whether each takes email (DNS, free) and
 * whether it accepts every address (a check or two from the verification
 * servers, the same ones a first Reveal there would make, so a Reveal that
 * follows doesn't repeat them). People at a domain where nothing can be
 * verified are then hidden before anyone spends a credit on them. The checks
 * use only what's spare of the verification allowance (getFinderDeps
 * `ahead`).
 */
function domainTests() {
  const started = new Map<string, Promise<void>>()
  const answered = new Set<string>()
  let tools: Promise<{ deps: Awaited<ReturnType<typeof import('./runtime')['getFinderDeps']>>; probeDomain: typeof import('./emailFinder')['probeDomain'] }> | null = null
  const load = () =>
    (tools ??= (async () => {
      const { getFinderDeps } = await import('./runtime')
      const { probeDomain } = await import('./emailFinder')
      return { deps: await getFinderDeps({ ahead: true }), probeDomain }
    })())
  const key = (domain: string) => domain.toLowerCase().trim()
  return {
    /** Starts testing a domain, without waiting for the answer. */
    start(domain: string) {
      const d = key(domain)
      if (!d || started.has(d)) return
      started.set(
        d,
        (async () => {
          const { deps, probeDomain } = await load()
          await probeDomain(d, deps)
          answered.add(d)
        })().catch(() => {}),
      )
    },
    /** Waits up to `waitMs` for these domains' tests, starting any not begun: how many were answered in time. */
    async settle(domains: string[], waitMs: number): Promise<number> {
      const wanted = [...new Set(domains.map(key))].filter(Boolean)
      if (!wanted.length) return 0
      wanted.forEach((d) => this.start(d))
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([Promise.all(wanted.map((d) => started.get(d))), new Promise((r) => (timer = setTimeout(r, waitMs)))])
      clearTimeout(timer)
      return wanted.filter((d) => answered.has(d)).length
    },
  }
}

/**
 * Whether earlier checks say no address can be verified at a mail domain:
 * it accepts every address, takes no email, or its mail server wouldn't
 * answer our test and isn't due another try yet. Cache only.
 */
const knownDeadEnd = (domain: string, known: (d: string) => ReturnType<Db['getEmailDomain']>, now: number) =>
  isKnownCatchAll(domain, known, now) || isKnownNoMail(domain, known, now) || isKnownSilent(domain, known, now)

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

/**
 * Extra search pages run to fill a page when results are left out (3 credits
 * each): always up to 3, and up to 10 while the page has cost less than a
 * full page normally does, so pages of people skipped for free (contacts,
 * people who couldn't be verified before) can be passed over.
 */
const TOP_UPS = 3
const MAX_TOP_UPS = 10
/**
 * After the first search, top-ups stop if fewer than this share of the people
 * whose profiles were paid for made it onto the page: filters that throw away
 * nearly everyone after the lookup (a narrow company size, say) would
 * otherwise spend a page's worth of credits on nobody. Not where the host's
 * lookups cost nothing (profileLookupsFree): there it only stopped a search
 * after its first batch of companies, with a thousand more to look through,
 * so the page's own budget and MAX_TOP_UPS end it instead.
 */
const MIN_KEPT_SHARE = 0.2
/** …judged once at least this many profiles have been paid for. */
const MIN_LOOKUPS_TO_JUDGE = 10
/** Most people SocialFetch returns for one people-search request. */
const MAX_PER_REQUEST = 50
const MAX_TITLES_SEARCHED = 5

/** What was left out or couldn't be looked up, added up across a page's searches. */
interface Tally {
  noSurname: number
  alreadySaved: number
  /** Left out because they're already contacts (while existing contacts aren't included). */
  inContacts: number
  failed: number
  failedError?: string
  noJob: number
  /** Left out because their profile couldn't be confirmed (ProfileUnconfirmed), after a second try. */
  unconfirmed: number
  wrongCompany: number
  /** Left out before their profile lookup: remembered from a lookup that couldn't verify them. */
  remembered: number
  /** Of `inContacts`, those whose profile had been paid for. */
  paidInContacts: number
  /** Left out before their profile lookup, from the search hit (skipBeforeLookup). */
  skippedUnverifiable: number
  /** Taken to work at the one company we know by their employer's name, which their profile didn't link. */
  employerByName: number
  /** Placed at the company whose page their employer's name would have, once that page's name matched (findCompanyByName). */
  employerByGuess: number
  /** Given the website a web search found for their employer, which has no LinkedIn page (companySite.ts). */
  employerBySite: number
  /** Marked as having no company to find a website for (PersonResult.noCompany). */
  noCompany: number
  /** Mail domains tested before their people were shown (checkDomainsAhead), and those there was no time or allowance for. */
  domainsChecked: number
  domainsUnchecked: number
  /** Company pages read for their website before their people were shown, and people marked because there was none to be found. */
  companyPagesRead: number
  noWebsite: number
  skippedNotWorking: number
  skippedContact: number
  /** Companies-first: left out before their profile lookup because their headline names an employer that isn't one of the companies searched. */
  skippedOtherEmployer: number
  /** Taken as working at the company searched, with no profile lookup (knownEmployer). */
  noLookup: number
  /**
   * Found by web search (webSource.ts), whose result named their employer, and kept with it: their
   * profile couldn't be read, or lookups cost credits and the result said enough.
   */
  employerFromListing: number
  /** Signals filter (signals.ts): left out for having none of the signals asked for. */
  noSignal: number
  /** Profiles whose job at a company searched wasn't their first: taken (its title fits, or their headline names it), or refused. */
  otherJob: number
  otherJobRefused: number
  /** Profiles that said when the job shown started: to the month, or only the year. */
  roleStartMonth: number
  roleStartYear: number
  /** Left out as working elsewhere, though their employer's page name is that of a company searched (counts whether matching pages by name is worth doing). */
  wrongCompanySameSlug: number
  /** Left out because their employer's website couldn't be looked for (a web search or page read that failed twice), not because it has none. */
  siteLookupFailed: number
}

type Source = PeopleSource & Partial<Pick<CompanySource, 'searchCompanies' | 'getCompany'>>

/* ------------------------------------------------------------- companies first */

/**
 * With a company size chosen, a search finds companies of that size first
 * (SocialFetch filters organizations by staff count itself) and then looks
 * for people inside them, up to MAX_COMPANIES_PER_SEARCH companies a request.
 * Everyone found works somewhere the right size, so no profile is paid for
 * only to be thrown away, and no employer needs sizing. Organization search
 * needs a keyword, hence an industry or keyword is required with a size.
 */
const SIZE_NEEDS_TERM = 'Company size needs an industry or keyword, to find companies of that size first.'

/** Where a companies-first search has got to, carried in its page cursor. */
interface CompanyFirstState {
  /** Which company search (one per industry, or the keyword) is running, and its page. */
  term: number
  orgCursor?: string
  /** Companies found and not yet searched for people. */
  pending: Array<[ref: string, name: string]>
  /** The companies being searched for people now, and that search's cursor. */
  batch: Array<[ref: string, name: string]>
  people?: string
  /** Companies to search one at a time (a batch split up), with each one's cursor. */
  singles?: Array<[ref: string, name: string, people?: string]>
  /** The Warm filter: the workspace's warm companies have been queued (warmAccounts.ts), instead of searching for companies. */
  warm?: boolean
  /** Hiring and funding filters: companies put back once to wait for their signals (screenBySignals). */
  waited?: string[]
}

/**
 * Searching companies together needs a profile lookup (3 credits) for each
 * person whose headline doesn't say which of them they work at; searching one
 * company needs none, as everyone it returns works there, but costs a search
 * (3 credits a job title, searchesForTitles) per company. Small companies mostly return nobody,
 * so together is cheaper; companies with several people each are cheaper one
 * at a time. A batch whose first page shows more people needing a lookup than
 * one-at-a-time searches would cost is split before any profile is bought.
 * Single-company search requests run at once: companies × job titles.
 */
const SINGLE_REQUESTS_AT_ONCE = 5

const CF_PREFIX = 'cf1.'
const encodeState = (s: CompanyFirstState) => CF_PREFIX + Buffer.from(JSON.stringify(s)).toString('base64url')
function decodeState(cursor: string | undefined): CompanyFirstState {
  if (cursor?.startsWith(CF_PREFIX)) {
    try {
      return JSON.parse(Buffer.from(cursor.slice(CF_PREFIX.length), 'base64url').toString('utf8'))
    } catch {
      // a broken cursor starts again from the top
    }
  }
  return { term: 0, pending: [], batch: [] }
}

/**
 * How long a companies-first search waits for its companies' mail servers to
 * be checked (screenCompanies). Checks still running carry on, and each batch
 * leaves out companies found out about by then (withoutUnverifiable).
 */
const SCREEN_MS = 2_000

/**
 * Companies found by size, without those where no email can be verified,
 * before anyone there is searched for (and their profiles paid for): a
 * domain that takes no email, or a mail server that accepts every address
 * (from the company cache, the host's shared list, or a check from our
 * verification servers). Checks not answered within SCREEN_MS leave the
 * company in, and their answers are kept for later. A company whose email
 * format is confirmed stays in: its guesses are handed over.
 *
 * A company with no domain stays in too, counted as `noDomain`: SocialFetch's
 * company search leaves the website out for most companies (about 3 in 4),
 * which says nothing about whether they have one. Leaving them out (0.9.19)
 * threw away most of every page, and paid for more company searches to
 * refill it.
 */
async function screenCompanies(companies: CompanyResult[], db: Db): Promise<{ keep: CompanyResult[]; unverifiable: number; noDomain: number; noWebsite: number }> {
  const worthIt = await formatConfirmedAt(db)
  const now = Date.now()
  const known = (d: string) => db.getEmailDomain(d)
  const canSearchWeb = Boolean(webSearcher())
  const out: Set<string> = new Set()
  let unverifiable = 0
  let noDomain = 0
  let noWebsite = 0
  const unknown: Array<{ ref: string; domain: string }> = []
  for (const c of companies) {
    const domain = (c.domain ?? db.getProspectCompany(c.ref)?.domain ?? '').toLowerCase().replace(/^www\./, '')
    if (!domain && knownWithoutWebsite(db.getProspectCompany(c.ref), db, canSearchWeb, now)) {
      out.add(c.ref)
      noWebsite++
    } else if (!domain) {
      noDomain++
    } else if (worthIt(domain)) {
      continue
    } else if (knownDeadEnd(domain, known, now)) {
      out.add(c.ref)
      unverifiable++
    } else {
      unknown.push({ ref: c.ref, domain })
    }
  }
  // In a hosted copy, companies another copy there has found out about: kept here, and not checked again.
  const shared = await sharedCatchAllVerdicts(unknown.map(({ ref, domain }) => ({ ref, domain })))
  const toCheck = unknown.filter((u, i) => {
    keepSharedVerdict(db, u.domain, shared[i])
    if (shared[i]?.catchAll === false && shared[i]?.checkedAt) return false
    if (shared[i]?.catchAll !== true) return true
    out.add(u.ref)
    unverifiable++
    return false
  })
  if (toCheck.length) {
    const { getFinderDeps } = await import('./runtime')
    const { probeDomain } = await import('./emailFinder')
    const deps = await getFinderDeps()
    const answered = new Map<string, boolean>()
    const checks = Promise.allSettled(
      toCheck.map(async ({ domain }) => {
        const rec = await probeDomain(domain, deps)
        answered.set(domain, rec.accepts_mail === false || rec.catch_all === true || isKnownSilent(domain, known, Date.now()))
      }),
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([checks, new Promise((r) => (timer = setTimeout(r, SCREEN_MS)))])
    clearTimeout(timer)
    for (const u of toCheck) {
      if (answered.get(u.domain) && !worthIt(u.domain)) {
        out.add(u.ref)
        unverifiable++
      }
    }
  }
  return { keep: companies.filter((c) => !out.has(c.ref)), unverifiable, noDomain, noWebsite }
}

/** How likely a Reveal is to find someone's email, from what was known of their mail domain (PersonResult.mailCheck). */
const FINDABLE: Record<string, number> = { pattern: 0, tested: 1, untested: 2, deadEnd: 4 }
const findableFirst = (people: PersonResult[]) =>
  people
    .map((p, i) => ({ p, i, rank: p.mailCheck ? FINDABLE[p.mailCheck] : 3 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.p)

/** The most a batch waits for its failed website lookups to be tried again. */
const RETRY_MS = 15_000

/**
 * A company known to have no website to find an email on: its LinkedIn page
 * was read and lists none, and either this copy has no web search to look
 * further or one lately found none that's plainly theirs. Its people would
 * be hidden after their profiles were read, so they're left out before.
 */
function knownWithoutWebsite(row: { name: string; domain: string | null; page_checked?: boolean } | null | undefined, db: Db, canSearchWeb: boolean, now = Date.now()): boolean {
  if (!row?.page_checked || row.domain) return false
  return !canSearchWeb || knownToHaveNoSite(row.name, db, now)
}

/**
 * What the host knows of a domain this copy also knows, kept here with when
 * the host found out (never as now, so it's kept no longer than the host
 * would): no made-up address need be checked there, and its people can be
 * hidden or marked tested before anyone sees them. Not when this copy's own
 * answer is newer.
 */
function keepSharedVerdict(db: Db, domain: string | null | undefined, verdict: SharedVerdict | null) {
  if (!domain || verdict?.catchAll === null || verdict?.catchAll === undefined || !verdict.checkedAt) return
  // An unconfirmed "accepts every address" isn't kept: a Reveal there still makes the confirming check.
  if (verdict.catchAll && !verdict.confirmed) return
  const d = domain.toLowerCase().trim().replace(/^www\./, '')
  const rec = db.getEmailDomain(d)
  if (rec?.catch_all_checked_at && rec.catch_all_checked_at >= verdict.checkedAt) return
  db.upsertEmailDomain(d, {
    catch_all: verdict.catchAll,
    catch_all_source: verdict.catchAll ? 'shared' : null,
    catch_all_confirmed: Boolean(verdict.confirmed),
    catch_all_checked_at: verdict.checkedAt,
    catch_all_recheck_at: null,
  })
}

/**
 * Companies still to be searched, without those a mail-server check has since
 * found take no verifiable email (cache only: the checks screenCompanies
 * started carry on after it stops waiting).
 */
async function withoutUnverifiable(companies: Array<[ref: string, name: string]>, db: Db, screened: { unverifiable: number }): Promise<Array<[string, string]>> {
  const worthIt = await formatConfirmedAt(db)
  const now = Date.now()
  const known = (d: string) => db.getEmailDomain(d)
  const keep = companies.filter(([ref]) => {
    const domain = (db.getProspectCompany(ref)?.domain ?? '').toLowerCase().replace(/^www\./, '')
    return !domain || worthIt(domain) || !knownDeadEnd(domain, known, now)
  })
  screened.unverifiable += companies.length - keep.length
  return keep
}

/**
 * The Warm filter's companies: the workspace's warm ones with a LinkedIn id,
 * most recent first, of the chosen sizes where their staff count is known.
 */
function warmCompanies(db: Db, filters: PeopleFilters): Array<{ ref: string; name: string }> {
  const sizes = filters.companySizes ?? []
  const headcount = new Map((db.data.prospect_companies ?? []).map((c) => [c.ref, c.headcount ?? null]))
  return warmTargets(warmIndex(db.data)).filter((c) => {
    const n = headcount.get(c.ref)
    return !sizes.length || n === null || n === undefined || inHeadcountBuckets(n, sizes)
  })
}

/**
 * The Warm filter's companies on the host's verified search, which goes inside a
 * company by its name or its LinkedIn page name (no numeric id needed): the
 * workspace's warm ones, most recent first, of the chosen sizes where known.
 */
function warmCompaniesByName(db: Db, filters: PeopleFilters) {
  const sizes = filters.companySizes ?? []
  const headcount = new Map<string, number | null | undefined>()
  for (const c of db.data.prospect_companies ?? []) {
    headcount.set(c.ref, c.headcount)
    if (c.slug) headcount.set(c.slug, c.headcount)
  }
  return warmTargetsByName(warmIndex(db.data)).filter((c) => {
    const n = (c.summary.ref ? headcount.get(c.summary.ref) : undefined) ?? (c.ref ? headcount.get(c.ref) : undefined)
    return !sizes.length || n === null || n === undefined || inHeadcountBuckets(n, sizes)
  })
}

/** Domains whose LinkedIn page was looked for lately: not looked for again for a day, or a while where the host failed. */
const warmPagesLookedFor = new Map<string, number>()
const WARM_PAGE_RETRY_MS = 24 * 3_600_000
/** A lookup the host failed (not one that found nothing) is tried again this soon. */
const WARM_PAGE_ERROR_RETRY_MS = 10 * 60_000
/** At most this many looked for per search, the most recently warm first. */
const WARM_PAGES_PER_SEARCH = 5

/**
 * The LinkedIn pages of warm companies the CRM only named by guessing from
 * their domain ("Quillmoor" for quillmoor.co.uk): a company search by that
 * name, taking only a result with the same domain, kept with the other
 * companies (prospect_companies). The host's verified search then goes inside
 * them by LinkedIn's own name and page name, as profiles give their employer.
 * Company data only, never who.
 */
async function findWarmPages(db: Db, now = Date.now()): Promise<void> {
  const todo = warmIndex(db.data)
    .all.filter((s) => s.nameGuessed && s.domain && !(now - (warmPagesLookedFor.get(s.domain) ?? -Infinity) < WARM_PAGE_RETRY_MS))
    .slice(0, WARM_PAGES_PER_SEARCH)
  if (!todo.length) return
  const { getSource } = await import('./runtime')
  const source = getSource()
  let found = false
  for (const s of todo) {
    const res = await Promise.resolve()
      .then(() => source.searchCompanies({ keyword: s.name! }))
      .catch(() => null)
    // Found nothing: not again for a day. Failed: again in a few minutes, as if looked for a day less that long ago.
    warmPagesLookedFor.set(s.domain!, res ? now : now - WARM_PAGE_RETRY_MS + WARM_PAGE_ERROR_RETRY_MS)
    const page = res?.items.find((c) => c.domain?.toLowerCase().replace(/^www\./, '') === s.domain)
    if (!page) continue
    db.upsertProspectCompanies([{ ref: page.ref, name: page.name, domain: s.domain, domain_source: 'socialfetch', headcount: page.headcount, slug: slugFromCompanyUrl(page.linkedinUrl) }])
    found = true
  }
  if (found) forgetWarmIndex()
}

/** The Warm filter with no warm companies at all to start from. */
const NO_WARM_COMPANIES =
  "You have no warm companies yet: none where your emails, forms or proposals found interest in the last 90 days (a reply, a click, a form or survey answered, a proposal viewed, or opens by two people), so there's nowhere to search."

/** What hiring and funding screening found, added up over a page (searchLog.ts counts). */
interface SignalTally {
  /** Companies left out for having none of the signals asked for. */
  noSignal: number
  /** Companies put back to wait for their signals to be looked up. */
  waiting: number
}

/** How long a batch waits for its companies' signals to be looked up. */
const SIGNALS_WAIT_MS = 20_000
const SIGNALS_NEED_TERM = 'Hiring and Raised funding need an industry or keyword, to find the companies first.'
/** The verified search's people come with no job start date (verifiedPeopleSource.ts HostPerson), so New in role can't be told there. */
export const NEW_IN_ROLE_NOT_WITH_TITLE = "New in role can't be used with a job title here: this search doesn't read when people started their jobs. Untick it to search."
/**
 * Asks of the host about a batch's employers' hiring and funding (companySignals.ts), each
 * waiting up to SIGNALS_WAIT_MS: it looks up about ten companies an ask, and says the rest are pending.
 */
const SIGNAL_ASKS = 6
/**
 * How often the employers of people still waiting for their signals are asked
 * about while nothing new comes in, during a page and after it (askWhileHeld):
 * the host looks up a company or two a time, so asking is what moves it on.
 */
const ASK_EVERY_MS = 15_000
/**
 * Batches a page asks about one waiting person's employer with, before leaving
 * it to the asking after the page (askWhileHeld): one the host can't look up
 * (its searches keep failing) would otherwise slow every batch after it.
 */
const MAX_PAGE_ASKS = 3
/** Warm companies one round of a verified search goes inside, shared between its job titles (the host takes 25 at most). */
const WARM_PER_SEARCH = 10
const MIN_WARM = 3
const WARM_CURSOR = /^warm:(\d+)$/

/**
 * Companies one round goes inside. The host searches each once per job title, so they're shared
 * between the titles (three for five titles); where it searches a company once for all of them
 * (hostCompaniesPerRound), a round takes as many as the host says, whatever the titles.
 */
function companiesPerRound(titles: number): number {
  return hostCompaniesPerRound() ?? Math.max(MIN_WARM, Math.ceil(WARM_PER_SEARCH / Math.max(1, titles)))
}

/** The warm companies one round of a verified search goes inside, from `cursor`, like searchPlaces.ts placesFor's cities. */
function warmRound(companies: Array<{ ref: string; name: string }>, titles: number, cursor: string | null): PlacesPlan & { companies: Array<{ ref: string; name: string }> } {
  const from = Number(cursor?.match(WARM_CURSOR)?.[1] ?? 0)
  const start = from < companies.length ? from : 0
  const end = start + companiesPerRound(titles)
  // placesOnly: a later search, the first companies having been searched.
  return { places: [], placesOnly: start > 0, next: end < companies.length ? `warm:${end}` : null, companies: companies.slice(start, end) }
}

/** Companies known to have raised that one round of a verified search goes inside (fundedCompaniesAhead). */
const AHEAD_CURSOR = /^ahead:(\d+)$/
/** After the last of them, the search carries on as any other, from its country's first cities. */
const AFTER_AHEAD = 'places:0'

/**
 * Searches that have been through the funded companies lately, by their position's key: a search
 * that carries on from where its filters' last one stopped goes inside them first all the same,
 * unless it has within the day (the host learns of new rounds daily). In memory, no company in it.
 */
const aheadDone = new Map<string, number>()
const AHEAD_AGAIN_MS = 24 * 3_600_000

/** For tests. */
export function forgetAheadDone() {
  aheadDone.clear()
}

/** The funded companies one round goes inside, from `cursor`, as warmRound's; then on to the ordinary search, at `after`. */
function aheadRound(companies: Array<{ ref: string; name: string }>, titles: number, cursor: string | null, after: string): PlacesPlan & { companies: Array<{ ref: string; name: string }> } {
  const start = Math.min(Number(cursor?.match(AHEAD_CURSOR)?.[1] ?? 0), Math.max(0, companies.length - 1))
  const end = start + companiesPerRound(titles)
  return { places: [], placesOnly: start > 0, next: end < companies.length ? `ahead:${end}` : after, companies: companies.slice(start, end) }
}

/**
 * The hiring and funding of these people's employers (companySignals.ts), asking again while
 * the host is still looking some up, up to `asks` times, and stopping once an ask gets nowhere
 * (it's over its allowance, say). `notReady`: the companies still not known.
 */
async function employerSignals(people: PersonResult[], kinds: readonly WebSignalKind[], asks = SIGNAL_ASKS): Promise<{ signals: Record<string, Signal[]>; notReady: Set<string>; companies: number }> {
  const unique = new Map<string, { name: string; domain: string | null; slug: string | null }>()
  for (const p of people) {
    const c = { name: p.company, domain: p.companyDomain, slug: pageNameOf(p.companyRef) }
    const key = signalKey(c)
    if (key && !unique.has(key)) unique.set(key, c)
  }
  const signals: Record<string, Signal[]> = {}
  let waiting = [...unique.keys()]
  for (let ask = 0; ask < asks && waiting.length; ask++) {
    const pending = new Set<string>()
    // companySignals takes 50 companies at a time.
    for (let i = 0; i < waiting.length; i += 50) {
      const list = waiting.slice(i, i + 50).map((key) => unique.get(key)!)
      const answer = await companySignals(list, { kinds, liveMax: list.length, waitMs: SIGNALS_WAIT_MS })
      for (const [key, found] of Object.entries(answer.signals)) signals[key] = found.filter((s) => kinds.includes(s.kind as WebSignalKind))
      for (const key of answer.pending) pending.add(key)
    }
    // One with a signal found already has what it needs, whatever else is still being looked up.
    const still = waiting.filter((key) => pending.has(key) && !signals[key]?.length)
    if (ask > 0 && still.length === waiting.length) break
    waiting = still
  }
  return { signals, notReady: new Set(waiting), companies: unique.size }
}

/**
 * A companies-first batch, keeping only companies with one of these signals
 * (companySignals.ts): looked up now, waiting up to SIGNALS_WAIT_MS. One
 * not looked up in time goes back to the end of the queue (`later`), once,
 * and is left out the second time. Each kept company comes with its signals.
 */
async function screenBySignals(
  batch: Array<[ref: string, name: string]>,
  kinds: readonly WebSignalKind[],
  db: Db,
  waited: string[],
  tally: SignalTally,
): Promise<{ keep: Array<[string, string]>; signals: Signal[][]; later: Array<[string, string]> }> {
  const known = new Map((db.data.prospect_companies ?? []).map((c) => [c.ref, c.domain]))
  const list = batch.map(([ref, name]) => ({ ref, name, domain: known.get(ref) ?? null, slug: pageNameOf(ref) }))
  const answer = await companySignals(list, { kinds, liveMax: list.length, waitMs: SIGNALS_WAIT_MS })
  const keep: Array<[string, string]> = []
  const signals: Signal[][] = []
  const later: Array<[string, string]> = []
  for (const c of list) {
    const key = signalKey(c)
    const found = (key ? answer.signals[key] : undefined)?.filter((s) => kinds.includes(s.kind as WebSignalKind)) ?? []
    if (found.length) {
      keep.push([c.ref, c.name])
      signals.push(found)
    } else if (key && answer.pending.includes(key) && !waited.includes(c.ref)) {
      later.push([c.ref, c.name])
      tally.waiting++
    } else tally.noSignal++
  }
  return { keep, signals, later }
}

/**
 * Whether a batch of companies is searched once with no job title
 * (PeopleFilters.noTitle) instead of once a title: only where every company
 * has 10 staff or fewer (by the staff count kept from company search, or the
 * size searched for), and few enough work at them all for that to cost less
 * (members ≤ 50 × (title requests − 1)). Checked against the live API
 * (2026-10-17): at two batches of 20 companies of 2-10 staff, two requests a
 * batch found 36 of the 40 founders and owners the five title requests found,
 * and 2 the title requests missed.
 */
function searchedWithoutTitle(refs: string[], filters: PeopleFilters, db: Db, fromSizeSearch: boolean): boolean {
  const requests = searchesForTitles(filters.titles, { small: onlySmallCompanies(filters.companySizes) })
  if (!noTitleBatches() || requests < 2 || !filters.titles?.length) return false
  // A staff count not known is taken as the size searched for only for companies that search found by it (not warm ones).
  const onlyTiny = fromSizeSearch && filters.companySizes?.length === 1 && filters.companySizes[0] === '1-10'
  let members = 0
  for (const ref of refs) {
    const staff = db.getProspectCompany(ref)?.headcount ?? (onlyTiny ? 10 : null)
    if (staff === null || staff === undefined || staff > 10) return false
    members += staff
  }
  return members <= MAX_PER_REQUEST * (requests - 1)
}

/** The same for one company searched on its own: one request brings everyone at a company of up to 50. */
function singleWithoutTitle(ref: string, filters: PeopleFilters, db: Db, fromSizeSearch: boolean): boolean {
  const requests = searchesForTitles(filters.titles, { small: onlySmallCompanies(filters.companySizes) })
  if (!noTitleBatches() || requests < 2 || !filters.titles?.length) return false
  const sizes = fromSizeSearch ? (filters.companySizes ?? []) : []
  const top = sizes.length && sizes.every((s) => s === '1-10' || s === '11-50') ? (sizes.includes('11-50') ? 50 : 10) : null
  const staff = db.getProspectCompany(ref)?.headcount ?? top
  return staff !== null && staff !== undefined && staff <= MAX_PER_REQUEST
}

/** The company searches to run: one per chosen industry (by name, filtered to it), else the keyword. */
function companyTerms(filters: PeopleFilters): Array<{ keyword: string; industry?: string }> {
  const keyword = filters.keyword?.trim()
  const industries = filters.industries ?? []
  if (industries.length) return industries.map((industry) => ({ keyword: keyword || industry, industry }))
  return keyword ? [{ keyword }] : []
}

/**
 * The next page of people for a companies-first search: searches the next
 * batch of companies, finding more companies when the batch runs out.
 * Returns the page, the companies it covered, and how many company searches
 * it ran.
 */
async function companyFirstPage(
  source: Source,
  db: Db,
  filters: PeopleFilters,
  cursor: string | undefined,
  /** People each title's request is asked for, and the people the page still needs (all of it for a request with no title). */
  count: number,
  need: number,
  /** Leave out companies where no email can be verified (screenCompanies), counting them here. */
  screened?: { unverifiable: number; noDomain: number; noWebsite: number },
  /** Hiring and funding filters: what screening left out, counted here. */
  signalTally: SignalTally = { noSignal: 0, waiting: 0 },
): Promise<{
  page: Page<PersonResult>
  companies: Map<string, string>
  orgSearches: number
  found: number
  orgTotal: number | null
  /** Where to carry on if this batch is split up instead (SINGLE_REQUESTS_AT_ONCE): set on a batch's first page. */
  splitCursor: string | null
  /** The batch has more people than this page (so more would need a lookup). */
  batchHasMore: boolean
  /** Hiring and funding filters: the signals of the companies searched, by ref, for their people. */
  signals: Map<string, Signal[]>
  /** This page is a newly filled batch's first (not a later page of it, nor companies searched one at a time). */
  firstOfBatch?: boolean
}> {
  const { canonicalCountry } = await import('./geo')
  const { MAX_COMPANIES_PER_SEARCH } = await import('./socialfetch')
  // How many companies a batch is filled to: SocialFetch takes 20 a search, a web search more (webSource.ts).
  const perBatch = source.companiesPerSearch ?? MAX_COMPANIES_PER_SEARCH
  // With the Warm filter, the companies are the workspace's warm ones: no company search.
  const warm = Boolean(filters.signals?.includes('warm'))
  // Hiring and funding filters: each batch keeps only companies with one (screenBySignals). Warm takes them all.
  const webKinds = warm ? [] : WEB_SIGNAL_KINDS.filter((k) => filters.signals?.includes(k))
  const batchSignals = new Map<string, Signal[]>()
  const terms = warm ? [] : companyTerms(filters)
  const wantCountry = canonicalCountry(filters.country)
  let s = decodeState(cursor)
  let orgSearches = 0
  let found = 0
  let orgTotal: number | null = null
  const hasMore = (next: CompanyFirstState) =>
    next.batch.length > 0 || next.pending.length > 0 || Boolean(next.singles?.length) || next.orgCursor !== undefined || next.term < terms.length || (warm && !next.warm)

  // Companies split from a batch: a few searched at once, each on its own, so
  // everyone found is known to work there and no profile is looked up.
  if (!s.batch.length && s.singles?.length) {
    const now = s.singles.slice(0, Math.max(1, Math.floor(SINGLE_REQUESTS_AT_ONCE / searchesForTitles(filters.titles, { small: onlySmallCompanies(filters.companySizes) }))))
    const pages = await Promise.all(
      now.map(([ref, name, people]) => {
        // A small company is searched once for everyone there rather than once a title (carrying on the way it began),
        // and that one request takes what the page still needs.
        const noTitle = people ? cursorIsNoTitle(people) : singleWithoutTitle(ref, filters, db, !warm)
        return source.searchPeople(
          { ref, name },
          {
            titles: filters.titles,
            seniorities: filters.seniorities,
            country: filters.country,
            count: noTitle ? Math.min(MAX_PER_REQUEST, Math.max(1, need)) : count,
            cursor: people,
            smallCompanies: onlySmallCompanies(filters.companySizes),
            noTitle,
          },
        )
      }),
    )
    const items: PersonResult[] = []
    const funnel: NonNullable<Page<PersonResult>['funnel']> = { hits: 0, offTitle: 0, filteredOut: 0, related: 0, uniqueHits: 0, uniqueOffTitle: 0, emptyRequests: 0, joinerRetries: 0, onlyByTitle: [] }
    const carryOn: NonNullable<CompanyFirstState['singles']> = []
    pages.forEach((page, i) => {
      const [ref, name] = now[i]
      // Anyone whose headline names another employer was left out by the search.
      for (const p of page.items) items.push({ ...p, company: name, companyRef: ref })
      const f = page.funnel
      funnel.hits += f?.hits ?? page.items.length
      funnel.offTitle += f?.offTitle ?? 0
      funnel.filteredOut += f?.filteredOut ?? 0
      funnel.related! += f?.related ?? 0
      funnel.uniqueHits! += f?.uniqueHits ?? f?.hits ?? page.items.length
      funnel.uniqueOffTitle! += f?.uniqueOffTitle ?? f?.offTitle ?? 0
      funnel.emptyRequests! += f?.emptyRequests ?? 0
      funnel.joinerRetries! += f?.joinerRetries ?? 0
      if (f?.webPages) {
        funnel.webPages = (funnel.webPages ?? 0) + f.webPages
        funnel.webTries = (funnel.webTries ?? 0) + (f.webTries ?? 0)
        funnel.webPaid = (funnel.webPaid ?? 0) + (f.webPaid ?? 0)
      }
      f?.onlyByTitle?.forEach((n, j) => (funnel.onlyByTitle![j] = (funnel.onlyByTitle![j] ?? 0) + n))
      if (page.nextCursor) carryOn.push([ref, name, page.nextCursor])
    })
    const next: CompanyFirstState = { ...s, singles: [...carryOn, ...s.singles.slice(now.length)] }
    return {
      page: {
        items,
        nextCursor: hasMore(next) ? encodeState(next) : null,
        reportedTotal: null,
        warnings: [],
        details: [],
        requests: pages.reduce((n, p) => n + (p.requests ?? 1), 0),
        funnel,
      },
      companies: new Map(now.map(([ref, name]) => [ref, name])),
      orgSearches: 0,
      found: 0,
      orgTotal: null,
      splitCursor: null,
      batchHasMore: false,
      signals: batchSignals,
    }
  }
  // The batch is filled to perBatch before its people are searched: a people
  // search costs the same for 2 companies as for 20, so the few left over from one page of
  // companies wait for the next page (usually held already, at no cost) instead of being
  // searched on their own. A few company pages at most, in case pages come back with none that fit.
  const filling: Array<[string, string]> = []
  // Companies put back to wait for their signals: not taken again while this batch fills.
  const deferred: Array<[string, string]> = []
  let signalScreens = 0
  const canFind = () => !warm && Boolean(source.searchCompanies) && (s.orgCursor !== undefined || s.term < terms.length)
  for (let guard = 0; guard < 6 && !s.batch.length; guard++) {
    const room = perBatch - filling.length
    // Hiring and funding: each screening waits up to SIGNALS_WAIT_MS, so a batch fills from two at most.
    if (webKinds.length > 0 && signalScreens >= 2) {
      if (filling.length) s = { ...s, batch: filling.splice(0), people: undefined }
      break
    }
    if (s.pending.length && (s.pending.length >= room || !canFind())) {
      const pending = screened ? await withoutUnverifiable(s.pending, db, screened) : s.pending
      const next = pending.slice(0, room)
      if (webKinds.length) {
        // Only companies with the signals asked for go on to the people search.
        signalScreens++
        const r = await screenBySignals(next, webKinds, db, s.waited ?? [], signalTally)
        filling.push(...r.keep)
        deferred.push(...r.later)
        s = { ...s, pending: pending.slice(next.length), waited: [...(s.waited ?? []), ...r.later.map(([ref]) => ref)].slice(-200) }
        r.keep.forEach(([ref], i) => batchSignals.set(ref, r.signals[i]))
      } else {
        filling.push(...next)
        s = { ...s, pending: pending.slice(next.length) }
      }
      // Full, or as full as it will get.
      if (filling.length >= perBatch || (!s.pending.length && !canFind())) {
        s = { ...s, batch: filling.splice(0), people: undefined }
        break
      }
      continue
    }
    if (warm) {
      if (s.warm) break
      const targets = warmCompanies(db, filters)
      found += targets.length
      s = { ...s, warm: true, pending: targets.map((c) => [c.ref, c.name] as [string, string]) }
      continue
    }
    const term = terms[s.term]
    if (!term || !source.searchCompanies) break
    const res = await source.searchCompanies({ keyword: term.keyword, industry: term.industry, headcount: filters.companySizes, country: filters.country, cursor: s.orgCursor })
    // Held companies (from a request that brought more than a page) cost nothing.
    orgSearches += res.requests ?? 1
    if (res.reportedTotal !== null) orgTotal = Math.max(orgTotal ?? 0, res.reportedTotal)
    // Companies are non-personal, so they're cached for everyone (domains for reveals).
    db.upsertProspectCompanies(
      res.items.map((c) => ({ ref: c.ref, name: c.name, domain: c.domain, domain_source: 'socialfetch' as const, headcount: c.headcount, slug: slugFromCompanyUrl(c.linkedinUrl) })),
    )
    // SocialFetch barely narrows companies by country, so their head office is checked here.
    let fits = res.items.filter((c) => /^\d+$/.test(c.ref) && (!wantCountry || !c.country || canonicalCountry(c.country) === wantCountry))
    found += fits.length
    if (screened) {
      const r = await screenCompanies(fits, db)
      fits = r.keep
      screened.unverifiable += r.unverifiable
      screened.noDomain += r.noDomain
      screened.noWebsite += r.noWebsite
    }
    // Added to those still waiting, which carry over from the last page of companies (or industry);
    // a company found again (under a second industry, say) isn't queued twice.
    const queued = new Set([...s.pending, ...filling, ...deferred].map(([ref]) => ref))
    const added = fits.filter((c) => !queued.has(c.ref) && (queued.add(c.ref), true)).map((c) => [c.ref, c.name] as [string, string])
    s = {
      ...s,
      pending: [...s.pending, ...added],
      orgCursor: res.nextCursor ?? undefined,
      term: res.nextCursor ? s.term : s.term + 1,
    }
  }
  // Whatever filled before the tries ran out is searched; companies waiting for their signals go back at the end.
  if (!s.batch.length && filling.length) s = { ...s, batch: filling.splice(0), people: undefined }
  if (deferred.length) s = { ...s, pending: [...s.pending, ...deferred] }
  const companies = new Map(s.batch)
  if (!s.batch.length) {
    // No batch after a few tries (the companies found were all left out): carry on from here if
    // there are more to find, rather than end a search with hundreds of companies still to come.
    return {
      page: { items: [], nextCursor: hasMore(s) ? encodeState(s) : null, reportedTotal: null, warnings: [], details: [], requests: 0 },
      companies,
      orgSearches,
      found,
      orgTotal,
      splitCursor: null,
      batchHasMore: false,
      signals: batchSignals,
    }
  }
  const splitCursor =
    s.batch.length > 1 && !s.people
      ? encodeState({ ...s, batch: [], people: undefined, singles: [...s.batch.map(([ref, name]) => [ref, name] as [string, string]), ...(s.singles ?? [])] })
      : null

  const firstOfBatch = !s.people
  // A batch of small enough companies is searched once for everyone there rather than once a title,
  // its later pages carrying on the way its first began; that one request takes what the page still needs.
  const noTitle = s.people ? cursorIsNoTitle(s.people) : searchedWithoutTitle(s.batch.map(([ref]) => ref), filters, db, !warm)
  const page = await source.searchPeople(null, {
    titles: filters.titles,
    seniorities: filters.seniorities,
    country: filters.country,
    companyRefs: s.batch.map(([ref]) => ref),
    companyNames: Object.fromEntries(s.batch),
    smallCompanies: onlySmallCompanies(filters.companySizes),
    count: noTitle ? Math.min(MAX_PER_REQUEST, Math.max(1, need)) : count,
    cursor: s.people,
    noTitle,
  })
  const next: CompanyFirstState = page.nextCursor ? { ...s, people: page.nextCursor } : { ...s, batch: [], people: undefined }
  return {
    page: { ...page, reportedTotal: null, nextCursor: hasMore(next) ? encodeState(next) : null },
    companies,
    orgSearches,
    found,
    orgTotal,
    splitCursor,
    batchHasMore: Boolean(page.nextCursor),
    signals: batchSignals,
    firstOfBatch,
  }
}

/**
 * Of these people, whose profiles were looked up, those whose current
 * employer `fits`, each with that employer. One company lookup per company;
 * one that can't be looked up doesn't fit.
 */
async function employersFitting(people: PersonResult[], source: Source, fits: (company: CompanyResult) => boolean): Promise<Map<string, CompanyResult>> {
  const out = new Map<string, CompanyResult>()
  const getCompany = source.getCompany?.bind(source)
  if (!getCompany) return out
  const companies = new Map<string, Promise<CompanyResult | null>>()
  await mapLimit(
    people.filter((p) => p.companyRef),
    ENRICH_CONCURRENCY,
    async (p) => {
      const ref = p.companyRef!
      if (!companies.has(ref)) companies.set(ref, getCompany(ref, p.companySlug ?? null).catch(() => null))
      const company = await companies.get(ref)!
      if (company && fits(company)) out.set(p.profileUrl, company)
    },
  )
  return out
}

/** Whether a company fits a search's industries and company sizes. */
function fitsFilters(company: CompanyResult, filters: PeopleFilters): boolean {
  const industries = (filters.industries ?? []).map((i) => i.trim().toLowerCase()).filter(Boolean)
  if (industries.length && !(company.industry && industries.includes(company.industry.trim().toLowerCase()))) return false
  return inHeadcountBuckets(company.headcount, filters.companySizes ?? [])
}

/**
 * One search page's people, made ready to show: opted-out people and hidden
 * surnames removed (before anything is paid for), saved contacts filled in
 * from the contact, everyone else's profile looked up for their real title
 * and employer, people who don't work at the chosen company dropped, and
 * known catch-all companies marked.
 */
async function processBatch(
  people: PersonResult[],
  company: { ref: string; name: string } | null,
  source: Source,
  db: Db,
  tally: Tally,
  hideUnverifiable = false,
  includeContacts = false,
  /** Companies-first: the companies this page searched inside (ref → name). */
  companySet?: Map<string, string>,
  /**
   * Companies-first: given how many people need a profile lookup, whether to
   * split the batch up instead (SINGLE_REQUESTS_AT_ONCE). The page then comes back
   * empty, with nothing paid for and nothing counted: its people are found
   * again by the searches of one company.
   */
  splitWhen?: (toLookUp: number) => boolean,
  /**
   * Profile lookups cost nothing (the host's profileLookupsFree): everyone's
   * profile is looked up rather than their employer taken from the search,
   * and in a companies-first search someone whose real employer isn't one of
   * the companies searched is kept when it `fits` the filters.
   */
  free?: { fits: ((company: CompanyResult) => boolean) | null },
  /** Whether a job title is one searched for: a second current job at a company searched is taken only with this or the headline's word (refine.ts). */
  titleFits?: (title: string) => boolean,
  /** How long the batch waits for its mail domains' tests (AHEAD_MS). */
  aheadMs = AHEAD_MS,
): Promise<{
  items: PersonResult[]
  refined: string[]
  lookupError?: string
  lookedUp: string[]
  shared: number
  spared: number
  split?: boolean
  /** People whose profile couldn't be confirmed: left out of `items`, for the page to ask about again or leave out. */
  unconfirmed: PersonResult[]
}> {
  const counted = { ...tally }
  let items = people
  for (const person of items) {
    person.companyDomain ??= person.companyRef ? db.getProspectCompany(person.companyRef)?.domain ?? null : null
  }

  // Opted-out people are removed before anything is shown (or paid for),
  // silently — a count would tell the user that someone opted out.
  const suppressed = db.getSuppressionHashes()
  if (suppressed.size > 0) {
    items = items.filter(
      (p) => !isSuppressed(hashesFor({ profileUrl: p.profileUrl, firstName: p.firstName, lastName: p.lastName, domain: p.companyDomain }), suppressed),
    )
  }

  // Someone an earlier lookup here couldn't verify, for a reason a retry
  // won't change (unverifiable.ts), is left out before their profile is paid
  // for again, while unverifiable people are hidden.
  if (hideUnverifiable) {
    const remembered = unverifiableEntries(db)
    if (remembered.size > 0) {
      // Not those every address was rejected for by an older way of guessing, when today's tries
      // other addresses, or their company has since been given a domain by hand.
      const stillOut = (p: PersonResult) => {
        const entry = remembered.get(profileHash(p.profileUrl) ?? '')
        if (!entry) return false
        if (entry.outcome !== 'rejected') return true
        const userDomain = p.companyRef ? db.getProspectCompany(p.companyRef) : null
        if (userDomain?.domain_source === 'user' && (userDomain.updated_at ?? '') > entry.created_at) return false
        return (entry.finder ?? 1) >= FINDER_VERSION || !guessesChangedFor(p.firstName, p.lastName)
      }
      const keep = items.filter((p) => !stillOut(p))
      tally.remembered += items.length - keep.length
      items = keep
    }
  }

  // A surname shown only as an initial ("Andy C.") means no address can be
  // worked out, so they're left out before any profile lookup is paid for.
  const withSurname = items.filter((p) => !surnameHidden(p.lastName))
  tally.noSurname += items.length - withSurname.length
  items = withSurname

  const saved = markPreviouslySeen(items, db)
  if (includeContacts) {
    tally.alreadySaved += saved
  } else if (saved > 0) {
    // Saved from a search before: known without a profile lookup, so left out for free.
    items = items.filter((p) => p.previously !== 'saved')
    tally.inContacts += saved
  }

  // Inside one company searched by its LinkedIn id, SocialFetch's company
  // filter already says where everyone works (anyone whose headline names
  // another employer was left out), so no profile is paid for to find out:
  // the title comes from the headline, and someone who has since left shows
  // up until a Reveal finds no address for them. In a companies-first search
  // the same goes for anyone whose headline names one of the companies.
  // A name typed on a profile, with no company page behind it, says where
  // someone works only when it could be a company's: LinkedIn's search files
  // everyone who typed "clean" or "food industry" under a company of that name.
  const typedAt = (p: Employer, name: string) => plainlySameCompany(p.company, name, Boolean(p.companyRef)) && (Boolean(p.companyRef) || isCompanyName(p.company))
  // Another company of the same name: the employer's LinkedIn page isn't the searched company's.
  // A web search finds people by the companies' names, and small companies share them (a fifth of
  // hq's with 50 or fewer staff shared theirs with another it had found, 2026-10-18): their emails
  // were guessed at the wrong company's domain, most refused. Only where both pages are known by
  // name; a numeric id says nothing against a name.
  const pageName = (v: string | null | undefined) => (v && !/^\d+$/.test(v) ? v.toLowerCase() : null)
  const otherPage = (e: Employer, ref: string) => {
    const theirs = pageName(db.getProspectCompany(ref)?.slug)
    const mine = pageName(e.companySlug) ?? pageName(e.companyRef)
    return Boolean(theirs && mine && theirs !== mine)
  }
  // Whether an employer is one this search is for: the chosen company, or one of a companies-first batch.
  const atSearched: ((e: Employer) => boolean) | undefined = company
    ? (e) => e.companyRef === company.ref || (typedAt(e, company.name) && !otherPage(e, company.ref))
    : companySet?.size
      ? (e) => Boolean(e.companyRef && companySet.has(e.companyRef)) || [...companySet].some(([ref, n]) => typedAt(e, n) && !otherPage(e, ref))
      : undefined
  const knownEmployer = (p: PersonResult): { ref: string; name: string } | null => {
    if (p.previously === 'saved' || p.profileChecked) return null
    // A company search also finds people who list it without working there
    // (members of a society, say): with lookups free, everyone is checked. A
    // web search result's employer too, which can be a job they've since left:
    // taken without a lookup (0.9.99-0.9.103), 1 in 16 of their emails was
    // verified, against about 1 in 3 looked up (hq, 2026-10-18).
    if (free) return null
    if (p.source === 'web') {
      if (!p.company.trim()) return null
      if (company && (p.companyRef === company.ref || typedAt(p, company.name))) return company
      if (companySet?.size && p.companyRef && companySet.has(p.companyRef)) return { ref: p.companyRef, name: companySet.get(p.companyRef)! }
      if (companySet?.size) for (const [ref, name] of companySet) if (typedAt(p, name)) return { ref, name }
      return null
    }
    if (company && /^\d+$/.test(company.ref)) return company
    if (companySet?.size && p.companyRef && companySet.has(p.companyRef)) return { ref: p.companyRef, name: companySet.get(p.companyRef)! }
    if (companySet?.size && p.company) {
      for (const [ref, name] of companySet) if (typedAt(p, name)) return { ref, name }
    }
    return null
  }
  const noLookup = new Set<string>()
  items = items.map((p) => {
    const at = knownEmployer(p)
    if (!at) return p
    noLookup.add(p.profileUrl)
    if (p.source === 'web') tally.employerFromListing++
    return { ...p, company: at.name, companyRef: at.ref, companyDomain: db.getProspectCompany(at.ref)?.domain ?? null }
  })
  tally.noLookup += noLookup.size

  // In a companies-first search, SocialFetch's company filter also finds
  // people who used to work at one of the companies: someone whose headline
  // names another employer has moved on, so no profile is paid for to find
  // that out (it was most of the profiles paid for in these searches). With
  // lookups free, a web search result naming another employer is left out
  // too, rather than read in case that employer fits: on hq that kept 4 of
  // the 36 read (2026-10-18), each read about a second of the search.
  if (companySet?.size) {
    const names = [...companySet.values()]
    const elsewhere = new Set(
      items
        .filter((p) => (!free || p.source === 'web') && p.previously !== 'saved' && !p.profileChecked && !noLookup.has(p.profileUrl) && p.company.trim() && !names.some((n) => sameCompanyName(p.company, n)))
        .map((p) => p.profileUrl),
    )
    if (elsewhere.size) {
      tally.skippedOtherEmployer += elsewhere.size
      items = items.filter((p) => !elsewhere.has(p.profileUrl))
    }
  }

  const skipped = await skipBeforeLookup(
    items.filter((p) => p.previously !== 'saved' && !noLookup.has(p.profileUrl)),
    db,
    { hideUnverifiable, includeContacts, tally },
  )
  if (skipped.size) items = items.filter((p) => !skipped.has(p.profileUrl))

  // People the host's shared database already holds (sharedPeople.ts): their
  // job and employer come from it, so no profile is paid for, and so does
  // their verified email when it's asked for. Taken where their headline
  // names the same employer, or names none and their email was verified
  // lately; anyone else is looked up as usual, since they may have moved on.
  const held = await knownPeople(items.filter((p) => p.previously !== 'saved'))
  const fromShared = new Set<string>()
  if (held.size) {
    items = items.map((p) => {
      const k = held.get(p.profileUrl)
      if (!k || p.previously === 'saved') return p
      const sameEmployer = Boolean((p.companyRef && p.companyRef === k.companyRef) || (p.company.trim() && sameCompanyName(p.company, k.company)))
      const lately = Date.now() - new Date(k.verifiedAt).getTime() < SHARED_FRESH_MS
      if (!sameEmployer && !(lately && !p.company.trim() && !p.companyRef)) return p
      fromShared.add(p.profileUrl)
      return {
        ...p,
        title: k.title || p.title,
        seniority: k.title ? k.seniority : p.seniority,
        company: k.company,
        companyRef: k.companyRef ?? p.companyRef,
        companyDomain: k.companyDomain ?? p.companyDomain,
        country: p.country ?? k.country,
        profileChecked: true,
        shared: k.handle,
      }
    })
  }
  // Those whose profile would otherwise have been paid for.
  const spared = [...fromShared].filter((url) => !noLookup.has(url))

  // A web search result (webSource.ts) usually names the employer, unlike a SocialFetch hit. Where
  // lookups cost credits that's taken as it stands; where they're free, the profile is still read for
  // their current job (Google's can be one they've left: unread, 1 in 16 of their emails was verified,
  // 2026-10-18), and if it can't be, the result's employer is kept rather than the person left out.
  const listedEmployer = (p: PersonResult) => p.source === 'web' && Boolean(p.company.trim())
  const fromListing = new Set(
    free ? [] : items.filter((p) => p.previously !== 'saved' && !noLookup.has(p.profileUrl) && !fromShared.has(p.profileUrl) && listedEmployer(p)).map((p) => p.profileUrl),
  )
  // Someone whose live profile has already been read (the verified search's people) isn't read again.
  const toLookUp = items.filter((p) => p.previously !== 'saved' && !p.profileChecked && !noLookup.has(p.profileUrl) && !fromShared.has(p.profileUrl) && !fromListing.has(p.profileUrl))
  if (toLookUp.length && splitWhen?.(toLookUp.length)) {
    Object.assign(tally, counted)
    return { items: [], refined: [], lookedUp: [], shared: 0, spared: 0, split: true, unconfirmed: [] }
  }

  const refined: string[] = []
  let lookupError: string | undefined
  let unconfirmed: PersonResult[] = []
  const notRead = new Set<string>()
  const worthIt = await formatConfirmedAt(db)
  // Each company's mail domain is tested as soon as its website is known,
  // while the rest of the batch is still being worked out (domainTests).
  const tests = hideUnverifiable ? domainTests() : null
  const testSoon = (domain: string | null | undefined) => {
    if (domain && !worthIt(domain)) tests?.start(domain)
  }
  if (toLookUp.length > 0) {
    // Check the first profile before paying for the rest: if the lookup
    // itself fails (no credits, API down) the rest would fail too. A profile
    // that simply lists no company page (freelancers, tiny firms) is normal
    // and doesn't stop the others.
    // Which of someone's jobs was taken, counted: another at a company searched, or one refused for want of evidence.
    const jobs = { titleFits, noted: (how: 'other' | 'refused') => void (how === 'other' ? tally.otherJob++ : tally.otherJobRefused++) }
    // As each profile comes back placing someone at a company searched, that company's mail domain
    // starts being tested (if known), rather than after every profile in the batch has been read.
    const lookUp = async (p: PersonResult) => {
      const r = await enrichOne(p, source, db, atSearched, jobs)
      const ref = r.person.companyRef
      if (ref && (companySet?.has(ref) || company?.ref === ref)) testSoon(r.person.companyDomain ?? db.getProspectCompany(ref)?.domain)
      return r
    }
    const first = await lookUp(toLookUp[0])
    const results = first.error ? [first] : [first, ...(await mapLimit(toLookUp.slice(1), ENRICH_CONCURRENCY, lookUp))]
    const byUrl = new Map(results.map((r) => [r.person.profileUrl, r.person]))
    items = items.map((p) => byUrl.get(p.profileUrl) ?? p)
    for (const r of results) if (r.refined) refined.push(r.person.profileUrl)
    // Nothing is known of where they work, so they aren't shown: the page
    // finds others instead, and asks about them again if it runs short.
    // Unless a web search result said where (listedEmployer).
    results.filter((r) => r.unconfirmed).forEach((r) => notRead.add(r.person.profileUrl))
    const listed = results.filter((r) => r.unconfirmed && listedEmployer(r.person)).map((r) => r.person.profileUrl)
    listed.forEach((url) => fromListing.add(url))
    unconfirmed = results.filter((r) => r.unconfirmed && !listedEmployer(r.person)).map((r) => r.person)
    if (unconfirmed.length) {
      const dropped = new Set(unconfirmed.map((p) => p.profileUrl))
      items = items.filter((p) => !dropped.has(p.profileUrl))
    }
    if (first.error) {
      lookupError = first.error
    } else {
      const failed = results.filter((r) => r.error)
      tally.failed += failed.length
      tally.failedError ??= failed[0]?.error
      tally.noJob += results.length - refined.length - failed.length - unconfirmed.length - listed.length
    }
  }
  // Their employer is known as surely as from a lookup, so the checks below apply to them too.
  refined.push(...spared)
  tally.employerFromListing += fromListing.size
  // Where they work is known, from their profile or a web search result: what's placed and marked below.
  const placeable = (p: PersonResult) => Boolean(p.profileChecked) || fromListing.has(p.profileUrl)

  // Contacts added another way (imported, a form) only show up once their
  // employer is known: the same name at the same company.
  if (!includeContacts && (refined.length > 0 || noLookup.size > 0 || fromListing.size > 0)) {
    const isContact = contactMatcher(db)
    const fresh = items.filter((p) => !((refined.includes(p.profileUrl) || noLookup.has(p.profileUrl) || fromListing.has(p.profileUrl)) && isContact(p)))
    const dropped = items.filter((p) => !fresh.includes(p))
    tally.inContacts += dropped.length
    tally.paidInContacts += dropped.filter((p) => refined.includes(p.profileUrl) && !fromShared.has(p.profileUrl)).length
    items = fresh
  }

  // A profile named for a business ("Business Exit Advisors", employer
  // Business Exit Advisors) is the business's, not a person's: there's no
  // name to work an address out from.
  {
    const people = items.filter((p) => !(p.company.trim() && companyKey(`${p.firstName} ${p.lastName}`) === companyKey(p.company)))
    tally.noSurname += items.length - people.length
    items = people
  }

  // With the real employer known, people who don't work at the chosen
  // company can be dropped.
  // Someone a lookup taught nothing (no current job) is kept where the search itself said where they
  // work: SocialFetch's company filter does; a web search result doesn't, as Google matches a company's
  // name anywhere on a profile. Kept, half of a web search's people had no employer to find an email
  // at: all 7 of those revealed came back with no domain (hq-style search, 2026-10-19).
  const placedBySearch = (p: PersonResult) => !refined.includes(p.profileUrl) && p.source !== 'web'
  if (company && atSearched) {
    const atCompany = items.filter((p) => placedBySearch(p) || atSearched(p))
    tally.wrongCompany += items.length - atCompany.length
    items = atCompany
  } else if (companySet?.size && atSearched) {
    // Someone who has moved on since LinkedIn indexed them isn't at one of them any more.
    const atOne = (p: PersonResult) => placedBySearch(p) || atSearched(p)
    // Unless, with lookups free, where they do work fits the filters too.
    const fitting = free?.fits ? await employersFitting(items.filter((p) => !atOne(p)), source, free.fits) : new Map<string, CompanyResult>()
    const kept = items
      .filter((p) => atOne(p) || fitting.has(p.profileUrl))
      .map((p) => {
        const at = fitting.get(p.profileUrl)
        return at ? { ...p, company: at.name, companyDomain: at.domain ?? p.companyDomain } : p
      })
    tally.wrongCompany += items.length - kept.length
    // Of those, any whose employer's page name is a searched company's (a name written differently, not a move).
    if (kept.length < items.length) {
      const slugs = new Set((db.data.prospect_companies ?? []).filter((c) => companySet.has(c.ref) && c.slug).map((c) => c.slug!.toLowerCase()))
      tally.wrongCompanySameSlug += items.filter((p) => !kept.some((k) => k.profileUrl === p.profileUrl) && p.companyRef && slugs.has(p.companyRef.toLowerCase())).length
    }
    items = kept
  }

  // Someone whose profile names an employer without linking its company page
  // has no company to read a website from, so no email can be found for
  // them. Where the name is one of the companies this page searched inside,
  // or we know exactly one company by it, they're taken to work there;
  // otherwise they're marked, and hidden with the others whose email can't
  // be verified. Only once their profile has been checked: before that,
  // saving them may still find where they work.
  const named = companyNamer(db)
  // People whose employer's name more than one known company goes by: no guessing which.
  const several = new Set<string>()
  items = items.map((p) => {
    if (p.companyRef || p.companyDomain || p.previously === 'saved') return p
    const searched = p.company.trim() ? [...(companySet ?? [])].find(([, name]) => typedAt(p, name)) : undefined
    const byName = searched || !isCompanyName(p.company) ? null : named(p.company)
    if (byName === 'several') several.add(p.profileUrl)
    const known = searched ? db.getProspectCompany(searched[0]) ?? { ref: searched[0], domain: null, slug: null } : byName === 'several' ? null : byName
    if (known) {
      tally.employerByName++
      return { ...p, companyRef: known.ref, companySlug: p.companySlug ?? known.slug ?? null, companyDomain: isPlatformDomain(known.domain) ? null : (known.domain ?? null) }
    }
    return p
  })
  // With the host's lookups free, the rest are worth a look at the page each
  // employer's name would have (findCompanyByName): many people type their
  // employer in rather than pick its page. Otherwise that waits for a reveal.
  const unplaced = items.filter((p) => !p.companyRef && !p.companyDomain && p.previously !== 'saved' && placeable(p))
  const getCompany = source.getCompany?.bind(source)
  const searchWeb = webSearcher()
  for (const p of items) if (p.previously !== 'saved') testSoon(p.companyDomain)

  // Those whose employer has no LinkedIn page that we know of: the page its
  // name would have, where the host's lookups are free, and failing that its
  // own website by web search (companySite.ts), where this copy has one to
  // use. A small firm whose founder typed its name in usually still has a
  // website. Where the search turns up a LinkedIn page for it after all, the
  // website is read from there.
  type Placed = { ref?: string; slug?: string | null; domain: string | null; searched: boolean }
  const placed = new Map<string, Placed>()
  // A page guess or web search that failed (undefined) has said nothing: tried once more at the
  // end of the batch, and if it fails again its people are left out as before, but nothing is
  // remembered, so a later page or search tries again (siteLookupFailed).
  const failedPlacing = new Set<PersonResult>()
  const failedSites = new Set<PersonResult>()
  const placeOne = async (p: PersonResult) => {
    const page = free && getCompany ? await findCompanyByName(p.company, { getCompany }, db).catch(() => undefined) : null
    const name = page?.name ?? p.company
    // A page with no website on it is as good as no page: the web is searched either way.
    const reader = !page && free && getCompany ? companyPageReader(p.company, { getCompany }, db) : undefined
    const site =
      page?.domain || !searchWeb || !isCompanyName(name) ? null : await findCompanySite(name, p.country, searchWeb, db, Date.now(), reader).catch(() => undefined)
    const domain = page?.domain ?? site ?? null
    testSoon(domain)
    if (page || domain) placed.set(p.profileUrl, { ref: page?.ref, slug: page?.slug, domain, searched: Boolean(site) })
    // Something failed and no website was found: worth asking once more.
    if (!domain && (page === undefined || site === undefined)) failedPlacing.add(p)
    else failedPlacing.delete(p)
  }
  const placeUnlinked = mapLimit(unplaced.filter((p) => p.company.trim() && !several.has(p.profileUrl)), ENRICH_CONCURRENCY, placeOne)

  // Someone at a company with a LinkedIn page whose website we don't know
  // yet: a Reveal would read the page for it, and find nothing if the page
  // lists none. With the host's lookups free the page is read now instead,
  // and a company with no website on its page is looked for on the web.
  // Where there's none to be found, its people are marked like those with no
  // company page; a page that couldn't be read says nothing either way.
  const unsited = free && getCompany ? items.filter((p) => p.companyRef && !p.companyDomain && p.previously !== 'saved' && placeable(p)) : []
  const sites = new Map<string, { domain: string | null; searched: boolean }>()
  const readOne = async (p: PersonResult) => {
    const ref = p.companyRef!
    const read = !db.getProspectCompany(ref)?.page_checked
    const onPage = await companyWebsite(ref, p.company, { getCompany: getCompany! }, db, p.companySlug).catch(() => undefined)
    if (onPage === undefined) return
    if (read) tally.companyPagesRead++
    const name = db.getProspectCompany(ref)?.name ?? p.company
    const found = onPage || !searchWeb || !isCompanyName(name) ? null : await findCompanySite(name, p.country, searchWeb, db).catch(() => undefined)
    testSoon(onPage ?? found)
    if (found === undefined) {
      failedSites.add(p)
      return
    }
    failedSites.delete(p)
    sites.set(ref, { domain: onPage ?? found, searched: Boolean(found) })
  }
  const readPages = mapLimit([...new Map(unsited.map((p) => [p.companyRef!, p])).values()], ENRICH_CONCURRENCY, readOne)

  // The two don't wait on each other: one is about people with no company page, the other about people with one.
  await Promise.all([placeUnlinked, readPages])
  // Those that failed, once more: one ask per employer (its people share the answer), a few at a
  // time (a failed search is often a busy one), and for no more than RETRY_MS in all.
  if (failedPlacing.size || failedSites.size) {
    const byName = new Map<string, PersonResult[]>()
    for (const p of failedPlacing) byName.set(companyKey(p.company), [...(byName.get(companyKey(p.company)) ?? []), p])
    const retry = Promise.all([
      mapLimit([...byName.values()], 2, async ([first, ...others]) => {
        await placeOne(first)
        for (const p of others) {
          const found = placed.get(first.profileUrl)
          if (found) placed.set(p.profileUrl, found)
          if (!failedPlacing.has(first)) failedPlacing.delete(p)
        }
      }),
      mapLimit([...failedSites], 2, readOne),
    ])
    await Promise.race([retry, new Promise((r) => setTimeout(r, RETRY_MS))])
    // Still nothing: left out like those with no website, until a later search asks again. Counted by person.
    const stillFailed = new Set(failedSites)
    tally.siteLookupFailed += failedPlacing.size + unsited.filter((p) => [...stillFailed].some((f) => f.companyRef === p.companyRef)).length
    for (const p of failedSites) sites.set(p.companyRef!, { domain: null, searched: false })
  }

  items = items.map((p) => {
    if (p.previously === 'saved' || !placeable(p) || p.companyDomain) return p
    if (p.companyRef) {
      const site = unsited.includes(p) ? sites.get(p.companyRef) : undefined
      if (!site) return p
      if (site.domain) {
        if (site.searched) tally.employerBySite++
        return { ...p, companyDomain: site.domain }
      }
      tally.noWebsite++
      return { ...p, noCompany: true }
    }
    const found = placed.get(p.profileUrl)
    if (found?.ref) {
      tally.employerByGuess++
      if (found.searched) tally.employerBySite++
      if (!found.domain) tally.noWebsite++
      return { ...p, companyRef: found.ref, companySlug: p.companySlug ?? found.slug ?? null, companyDomain: found.domain, ...(found.domain ? {} : { noCompany: true }) }
    }
    if (found?.domain) {
      tally.employerBySite++
      return { ...p, companyDomain: found.domain }
    }
    tally.noCompany++
    return { ...p, noCompany: true }
  })

  // Mark people at companies known to accept every address, to take no
  // email at all, or whose mail server wouldn't answer our test. The page
  // decides whether to hide them (it does while verified-only is on).
  const known = (d: string) => db.getEmailDomain(d)
  const markKnown = () => {
    const now = Date.now()
    for (const p of items) {
      if (!p.companyDomain || p.catchAll || p.noMail || p.noAnswer) continue
      if (isKnownCatchAll(p.companyDomain, known, now)) p.catchAll = !worthIt(p.companyDomain)
      else if (isKnownNoMail(p.companyDomain, known, now)) p.noMail = true
      else if (isKnownSilent(p.companyDomain, known, now)) p.noAnswer = !worthIt(p.companyDomain)
    }
  }
  markKnown()
  // In a hosted copy, also companies any other copy there has found out
  // about (sharedCatchAll.ts): company refs and domains only.
  const unmarked = items.filter((p) => !p.catchAll && !(p.companyDomain && worthIt(p.companyDomain)))
  const shared = await sharedCatchAllVerdicts(unmarked.map((p) => ({ ref: p.companyRef, domain: p.companyDomain })))
  unmarked.forEach((p, i) => {
    keepSharedVerdict(db, p.companyDomain, shared[i])
    if (shared[i]?.catchAll === true) p.catchAll = true
  })
  // Where such people are hidden, the batch waits a little for the tests of
  // the domains nobody had tested yet, so that nobody is shown someone a
  // Reveal can't work for.
  if (tests) {
    const untested = [
      ...new Set(
        items
          .filter((p) => p.companyDomain && !p.catchAll && !p.noMail && !p.noAnswer && p.previously !== 'saved' && !worthIt(p.companyDomain))
          .map((p) => p.companyDomain!.toLowerCase().trim()),
      ),
    ]
    const answered = await tests.settle(untested, aheadMs)
    tally.domainsChecked += answered
    tally.domainsUnchecked += untested.length - answered
    markKnown()
  }
  // What was known of each one's mail domain as they were shown (company data): an email
  // format learned there, tested and not accepting every address, known to accept every
  // address, take no email or not answer, or not tested yet.
  {
    const now = Date.now()
    for (const p of items) {
      if (!p.companyDomain) continue
      const rec = known(p.companyDomain.toLowerCase().trim())
      p.companySize ??= (p.companyRef ? bucketOf(db.getProspectCompany(p.companyRef)?.headcount) : null) ?? undefined
      p.mailCheck = trustedPattern(rec, now)
        ? 'pattern'
        : p.catchAll || p.noMail || p.noAnswer || rec?.catch_all === true || rec?.accepts_mail === false
          ? 'deadEnd'
          : rec?.catch_all === false
            ? 'tested'
            : 'untested'
    }
  }

  // Signals (signals.ts): new in role from the profile, and warm from the
  // workspace's own engagement, the person's own for someone already a contact.
  const warm = warmIndex(db.data)
  items = items.map((p) => {
    if (p.roleStartedOn) p.roleStartedOn.length > 4 ? tally.roleStartMonth++ : tally.roleStartYear++
    const own = p.previously === 'saved' && p.email ? warm.byEmail.get(p.email.toLowerCase()) : undefined
    return withSignals(p, [newInRoleSignal(p.roleStartedOn), own ? warmSignal(own, true) : warmFor(warm, { domain: p.companyDomain, ref: p.companyRef })])
  })

  const shown = new Set(items.map((p) => p.profileUrl))
  return {
    items,
    refined,
    lookupError,
    // Those not confirmed cost nothing.
    lookedUp: toLookUp.filter((p) => !notRead.has(p.profileUrl)).map((p) => p.profileUrl),
    shared: [...fromShared].filter((url) => shown.has(url)).length,
    spared: spared.length,
    unconfirmed,
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const emptyTally = (): Tally => ({
  noSurname: 0, alreadySaved: 0, inContacts: 0, failed: 0, noJob: 0, unconfirmed: 0, wrongCompany: 0, remembered: 0,
  paidInContacts: 0, skippedUnverifiable: 0, skippedNotWorking: 0, skippedContact: 0, skippedOtherEmployer: 0, noLookup: 0,
  employerByName: 0, employerByGuess: 0, employerBySite: 0, noCompany: 0, domainsChecked: 0, domainsUnchecked: 0, companyPagesRead: 0, noWebsite: 0, noSignal: 0, otherJob: 0, otherJobRefused: 0, roleStartMonth: 0, roleStartYear: 0,
  wrongCompanySameSlug: 0, siteLookupFailed: 0, employerFromListing: 0,
})

/**
 * What the verified search's people go through before they're shown: the same
 * processBatch as any other search's, so the host's shared database is asked
 * about them, and opted-out people, existing contacts, hidden surnames and
 * companies where no email can be verified are dealt with before anyone is
 * shown or charged for. Without it most of hq's first lookups there were
 * catch-all companies (16 of 21, 2026-10-31). It also keeps who a search has
 * shown, and which of the country's cities it reached (searchPlaces.ts), so
 * asking again moves on rather than showing and charging for the same people.
 *
 * The Signals filter is applied here too, which the host can't search by:
 * before anything else is done for them, people are kept only where their
 * employer has one of the signals asked for (Hiring and Raised funding looked
 * up for each employer, the same answers their badges show; Warm from the
 * workspace's own engagement), and the rest are left out uncharged. Warm,
 * with no company chosen, also searches inside the workspace's warm
 * companies, a few a round, in place of cities. Raised funding, with no
 * company, industry or size chosen, goes first inside the companies the host
 * already knows have raised (fundedCompaniesAhead), who come with their
 * signal and need no lookup, and then carries on as any search. New in role
 * is refused before this (NEW_IN_ROLE_NOT_WITH_TITLE).
 */
async function verifiedFunnel(
  input: PeopleFilters & { company?: { ref: string; name: string } | null; includeContacts?: boolean },
  fromStart: boolean,
): Promise<VerifiedFunnel> {
  const { getSource } = await import('./runtime')
  const { db } = await import('../db')
  const { hidesUnverifiable, isVerifiedOnly } = await import('./settings')
  const { profileLookupsFree } = await import('./hostRules')
  // Only its company pages are read here: everyone's profile already was.
  const source: Source = getSource({ companies: true })
  const hideUnverifiable = isVerifiedOnly() && hidesUnverifiable()
  const hidden = (p: PersonResult) => hideUnverifiable && Boolean(p.catchAll || p.noMail || p.noAnswer || p.noCompany)
  const free = profileLookupsFree() ? { fits: null } : undefined
  const tally = emptyTally()
  const positionKey = searchPositionKey(input)
  const shownHashes = shownFor(positionKey, !fromStart)
  const hashOf = (p: PersonResult) => profileHash(p.profileUrl) ?? p.profileUrl
  const saved = !input.cursor && !fromStart ? db.getSearchPosition(positionKey) : null
  const titleCount = new Set((input.titles ?? []).map((t) => t.trim()).filter(Boolean)).size
  // Where this search starts: a page's cursor, or where the last one stopped.
  const start = input.cursor ?? saved ?? null
  // The Signals filter: who's kept, and Warm's companies to search inside.
  const kinds: SignalKind[] = input.signals ?? []
  const webKinds = WEB_SIGNAL_KINDS.filter((k) => kinds.includes(k))
  const warm = kinds.includes('warm') ? warmIndex(db.data) : null
  const warmTargetsHere = !input.company && warm ? warmCompaniesByName(db, input) : null
  // Each warm company searched, by name: someone the host found at one is at a warm company, whatever page or domain theirs links.
  const warmByName = new Map<string, Signal>()
  for (const c of warmTargetsHere ?? []) warmByName.set(c.name.trim().toLowerCase(), warmSignal(c.summary))
  // Raised funding: the companies the host already knows have raised, to go inside first. Inside
  // companies the host leaves industry and size out, so not where either was chosen.
  const ahead =
    !input.company && !warm && webKinds.includes('funding') && !input.industries?.length && !input.companySizes?.length ? await fundedCompaniesAhead({ country: input.country }) : []
  const aheadTargets = ahead.length ? ahead.map((c) => ({ ref: '', name: c.name })) : null
  const aheadByName = new Map<string, Signal[]>()
  for (const c of ahead) aheadByName.set(signalKey({ name: c.name })!, c.signals)
  // A search carrying on from where its filters' last one stopped (not a page's own Load more) goes
  // inside them first too, where it hasn't lately, and then takes up from where that one stopped.
  const aheadFirst = Boolean(aheadTargets) && !input.cursor && (fromStart || !(Date.now() - (aheadDone.get(positionKey) ?? -Infinity) < AHEAD_AGAIN_MS))
  const afterAhead = aheadFirst && start && !AHEAD_CURSOR.test(start) ? start : AFTER_AHEAD
  // Only the search's first round starts on them unasked: `afterAhead` may be the very cursor it started from.
  let aheadStarted = false
  const goesAhead = (cursor: string | null) => {
    if (!aheadTargets) return false
    if (AHEAD_CURSOR.test(cursor ?? '')) return true
    if (!aheadFirst || aheadStarted || cursor !== start) return false
    aheadStarted = true
    return true
  }
  // Inside one company the host runs a single query and leaves cities out, so there are none to go through.
  // With Warm, each round goes inside a few of the warm companies instead.
  // Inside companies the host finds who this search has shown there again first, so it's asked past them.
  const placesOf = (cursor: string | null): VerifiedFunnel['plan'] & PlacesPlan =>
    input.company
      ? { places: [], placesOnly: false, next: null, skip: shownHashes.size }
      : warmTargetsHere
        ? { ...warmRound(warmTargetsHere, titleCount, cursor), skip: shownHashes.size }
        : goesAhead(cursor)
          ? { ...aheadRound(aheadTargets!, titleCount, cursor, afterAhead), skip: shownHashes.size }
          : placesFor(input.country, titleCount, cursor)
  let plan = placesOf(start)
  // The cursor that gave `plan`: a full page inside companies goes through them again from it.
  let planCursor = start
  const resumed = plan.placesOnly
  // Where the cities of the batch under way start: a batch that failed hasn't been through them.
  let roundStart = input.cursor ?? null
  let repeats = 0
  let spared = 0
  // Warm companies the rounds have gone inside, and what the Signals filter left out and looked up.
  let warmSearched = plan.companies?.length ?? 0
  // Whether any round went inside the funded companies known ahead.
  let wentAhead = !warmTargetsHere && Boolean(plan.companies)
  // Employers the Signals filter looked up, by key.
  const signalCompanies = new Set<string>()
  /**
   * People whose employer's hiring or funding is still being looked up (companySignals.ts
   * `pending`): not shown or charged for yet, asked about again with each later batch, or
   * every ASK_EVERY_MS on their own, and held for the next page if the page ends first.
   * Those an earlier page held come first, taken once this page starts on them.
   */
  let waiting: PersonResult[] | null = null
  const waitingNow = () => (waiting ??= webKinds.length ? takeWaiting(positionKey) : [])
  let signalsHeldOver = 0
  let signalsLate = 0
  let lastAsked = 0
  // Everyone through prepare this page (one held from an earlier page may be found again), who of them had to wait,
  // and how many batches each waiting person has been asked about with and got no answer.
  const prepared = new Set<string>()
  const waited = new Set<string>()
  const unanswered = new Map<string, number>()
  /** Who of `people` has an employer with one of the signals asked for, each given those it has; `still`, those not known yet. */
  const withSignalsAsked = async (people: PersonResult[], asks?: number): Promise<{ kept: PersonResult[]; still: PersonResult[] }> => {
    let found = warm ? people.map((p) => withSignals(p, [warmFor(warm, { domain: p.companyDomain, ref: p.companyRef }) ?? warmByName.get(p.company.trim().toLowerCase())])) : people
    let notReady = new Set<string>()
    const keyOf = (p: PersonResult) => signalKey({ name: p.company, domain: p.companyDomain })
    // Someone at a company known ahead to have raised has its signal already, by its name.
    if (aheadByName.size) {
      found = found.map((p) => {
        const known = aheadByName.get(signalKey({ name: p.company }) ?? '')
        return known ? withSignals(p, known) : p
      })
    }
    // Those Warm already keeps needn't be looked up.
    const toLookUp = webKinds.length ? found.filter((p) => !hasSignal(p, kinds)) : []
    if (toLookUp.length) {
      lastAsked = Date.now()
      const answer = await employerSignals(toLookUp, webKinds, asks)
      notReady = answer.notReady
      for (const p of toLookUp) {
        const key = keyOf(p)
        if (key) signalCompanies.add(key)
      }
      found = found.map((p) => {
        const key = keyOf(p)
        return key && answer.signals[key]?.length ? withSignals(p, answer.signals[key]) : p
      })
    }
    const kept = found.filter((p) => hasSignal(p, kinds))
    for (const p of kept) if (waited.has(hashOf(p))) signalsLate++
    const still: PersonResult[] = []
    for (const p of found) {
      if (hasSignal(p, kinds)) continue
      const key = keyOf(p)
      if (key && notReady.has(key)) {
        still.push(p)
        waited.add(hashOf(p))
        unanswered.set(hashOf(p), (unanswered.get(hashOf(p)) ?? 0) + 1)
      } else tally.noSignal++
    }
    return { kept, still }
  }
  return {
    get plan() {
      return plan
    },
    at: { start, key: (cursor) => `${positionKey}|${cursor ?? ''}` },
    nextRound() {
      if (!plan.next) return false
      roundStart = plan.next
      planCursor = plan.next
      plan = placesOf(plan.next)
      warmSearched += plan.companies?.length ?? 0
      if (!warmTargetsHere && plan.companies) wentAhead = true
      return true
    },
    hidden,
    findableFirst,
    waiting: () => waitingNow().length,
    async prepare(people) {
      const unseen = people.filter((p) => !shownHashes.has(hashOf(p)))
      repeats += people.length - unseen.length
      const before = waitingNow()
      if (before.length && !prepared.size) signalsHeldOver = before.length
      // Each of them has waited, an earlier page's too.
      for (const p of before) {
        prepared.add(hashOf(p))
        waited.add(hashOf(p))
      }
      const fresh = unseen.filter((p) => !prepared.has(hashOf(p)))
      for (const p of fresh) prepared.add(hashOf(p))
      // Those waiting are asked about again with a new batch, or on their own once in a while (once, after
      // the page's first ask), up to MAX_PAGE_ASKS batches each; the rest wait for the asking after the page.
      const asking = before.filter((p) => (unanswered.get(hashOf(p)) ?? 0) < MAX_PAGE_ASKS)
      const resting = before.filter((p) => (unanswered.get(hashOf(p)) ?? 0) >= MAX_PAGE_ASKS)
      const alone = !fresh.length
      if (alone && (!asking.length || Date.now() - lastAsked < ASK_EVERY_MS)) return []
      // Before anything else is done for them: who's left out here isn't looked into or charged.
      let wanted = fresh
      if (kinds.length) {
        const answer = await withSignalsAsked([...asking, ...fresh], alone && lastAsked ? 1 : undefined)
        waiting = [...answer.still, ...resting]
        wanted = answer.kept
      }
      const batch = await processBatch(wanted, input.company ?? null, source, db, tally, hideUnverifiable, Boolean(input.includeContacts), undefined, undefined, free, undefined, VERIFIED_AHEAD_MS)
      spared += batch.spared
      return batch.items
    },
    finish(items, ran, citiesSearched = ran, full = false) {
      for (const p of items) shownHashes.add(hashOf(p))
      keepShown(positionKey, shownHashes)
      // Inside companies (Warm's, or the one chosen), a page that filled up has left people there
      // unread: Load more goes through the same companies again (nobody shown twice) before
      // moving on, rather than on to the next few, or to nothing after the last.
      const again = full && (input.company || plan.companies) ? (warmTargetsHere || input.company ? (planCursor ?? (warmTargetsHere ? 'warm:0' : 'company:0')) : AHEAD_CURSOR.test(planCursor ?? '') ? planCursor : 'ahead:0') : null
      // A search that failed hasn't been through its cities: the next one takes them. Nor has
      // one an earlier page's cut-short batch filled, which leaves the next where it started.
      // A page only for people held (HELD_CURSOR) comes after the last of them.
      const next = input.cursor === HELD_CURSOR ? null : !ran ? roundStart : citiesSearched ? (again ?? plan.next) : start
      if (ran || next !== (input.cursor ?? null)) db.setSearchPosition(positionKey, next)
      // Through the last of the funded companies: not again for a day. A search the host cut off
      // partway hasn't been through them (it left its place where it started, not among them).
      if (ran && wentAhead && citiesSearched && !AHEAD_CURSOR.test(next ?? '')) aheadDone.set(positionKey, Date.now())
      // Who's still waiting for their employer's signals is held for the next page, which shows those that pass.
      const signalsNotReady = waitingNow().length
      holdWaiting(positionKey, waitingNow(), webKinds)
      // With no more cities, Load more is still offered for them: a page of only those held.
      const nextCursor = next ?? (signalsNotReady ? HELD_CURSOR : null)
      const hiddenPeople = items.filter(hidden)
      const shared = items.filter((p) => p.shared && !hidden(p)).length
      const details: string[] = []
      if (tally.noSurname > 0) details.push(`${plural(tally.noSurname, 'person was', 'people were')} left out because LinkedIn hides ${tally.noSurname === 1 ? 'their surname' : 'their surnames'} (e.g. "Andy C."), so no email can be found.`)
      if (tally.remembered > 0) details.push(`${plural(tally.remembered, 'person was', 'people were')} left out because an earlier lookup couldn't verify ${tally.remembered === 1 ? 'their email' : 'their emails'}.`)
      if (tally.inContacts > 0) details.push(`${plural(tally.inContacts, 'person was', 'people were')} left out because they're already in your contacts. Turn on "Include existing contacts" to see them.`)
      if (tally.noSignal > 0) details.push(`${plural(tally.noSignal, 'person was', 'people were')} left out for having none of the signals chosen.`)
      if (signalsNotReady > 0) details.push(stillChecking(signalsNotReady, webKinds, Boolean(nextCursor)))
      if (warmTargetsHere && citiesSearched) {
        const noName = warmWithoutName(warm!)
        details.push(
          `Searched inside ${plural(warmSearched, 'warm company', 'warm companies')} of your ${warmTargetsHere.length}, where your emails, forms or proposals found interest in the last 90 days.${noName ? ` ${plural(noName, 'other is', 'others are')} known only by an email domain, so couldn't be searched.` : ''}`,
        )
      }
      if (wentAhead && citiesSearched) {
        details.push(`Searched first inside ${plural(aheadTargets && !warmTargetsHere ? Math.min(warmSearched, aheadTargets.length) : 0, 'company', 'companies')} known to have raised funding lately, of ${aheadTargets?.length ?? 0}.`)
      }
      return {
        counts: {
          repeats,
          ...(wentAhead ? { fundedCompanies: citiesSearched ? Math.min(warmSearched, aheadTargets?.length ?? 0) : 0 } : {}),
          ...(kinds.length ? { noSignal: tally.noSignal, signalsNotReady, signalCompanies: signalCompanies.size } : {}),
          ...(signalsHeldOver ? { signalsHeldOver } : {}),
          ...(signalsLate ? { signalsLate } : {}),
          ...(warmTargetsHere ? { warmCompanies: citiesSearched ? warmSearched : 0 } : {}),
          inContacts: tally.inContacts,
          noSurname: tally.noSurname,
          knownUnverifiable: tally.skippedUnverifiable,
          remembered: tally.remembered,
          noCompanyPage: tally.noCompany,
          noWebsite: tally.noWebsite,
          domainsCheckedAhead: tally.domainsChecked,
          domainsNotChecked: tally.domainsUnchecked,
          mailServerSilent: items.filter((p) => p.noAnswer).length,
          hiddenUnverifiable: hiddenPeople.length,
          fromSharedDatabase: shared,
          lookupsSpared: spared,
        },
        usage: {
          sharedPeople: shared,
          searchNoSite: hiddenPeople.filter((p) => p.noCompany).length,
          searchDeadDomain: hiddenPeople.filter((p) => !p.noCompany).length,
          searchSkippedUnverifiable: tally.skippedUnverifiable,
          searchSkippedContact: tally.skippedContact,
          searchSkippedNotWorking: tally.skippedNotWorking,
        },
        details,
        resumed: repeats > 0 || resumed,
        nextCursor,
      }
    },
  }
}

/**
 * People search. Search hits don't say where anyone works, and without an
 * employer there's no domain to find an email on, so every result's profile
 * is looked up (3 credits each) for their real current title and company.
 *
 * A page shows as many people as were asked for: when some are left out
 * (hidden surnames, opt-outs, other employers, filters, or — with
 * verified-only on — catch-all companies), up to three more search pages are
 * run to make up the numbers.
 */
export async function searchPeople(
  input: PeopleFilters & { company?: { ref: string; name: string } | null },
  /**
   * `onPeople`: called with each batch's people as soon as they're ready, before the page is done (/api/prospects/search streams them).
   * `listening`: whether anyone's still there, for a search that would go on working to fill its page.
   */
  opts: { onPeople?: (found: { items: PersonResult[]; refined: string[] }) => void; listening?: () => boolean } = {},
): Promise<Page<PersonResult> & { refined: string[]; resumed: boolean }> {
  // A demo copy shows nobody it finds (demoMask.ts).
  const { demoMode, demoPeopleSearch } = await import('./demoMask')
  return demoMode() ? demoPeopleSearch(input, opts, searchPeopleUnmasked) : searchPeopleUnmasked(input, opts)
}

async function searchPeopleUnmasked(
  input: PeopleFilters & { company?: { ref: string; name: string } | null },
  opts: { onPeople?: (found: { items: PersonResult[]; refined: string[] }) => void; listening?: () => boolean } = {},
): Promise<Page<PersonResult> & { refined: string[]; resumed: boolean }> {
  const { getSource } = await import('./runtime')
  const { db } = await import('../db')
  const { hidesUnverifiable, isVerifiedOnly } = await import('./settings')
  const { remaining, requireAllowance } = await import('../allowance')
  const { company, includeContacts = false, fromStart = false, ...filters } = input
  // Where the host runs the verified people search (liscrape over OpenSERP), a
  // people search by job title is answered there instead: each person is
  // confirmed against their live profile, so this orchestration's top-ups and
  // companies-first don't apply, but what's left of the funnel does
  // (verifiedFunnel). Any title search goes there, across companies or inside
  // one (the company narrows the query, and each person's live employer is
  // checked against it). A company search with no job title keeps the existing
  // path: the verified search needs a title to query on. The Signals filter
  // and the keyword, which the host can't search by, are applied to each batch
  // before anyone is shown or charged (verifiedFunnel, keywordFilter).
  {
    const { hostVerifiedPeopleSearch } = await import('./hostRules')
    if (hostVerifiedPeopleSearch() && (filters.titles?.length ?? 0) > 0) {
      // Refused, not ignored: it would otherwise leave everyone out, or nobody.
      if (filters.signals?.includes('new_in_role')) throw new Error(NEW_IN_ROLE_NOT_WITH_TITLE)
      // Warm searches inside the workspace's warm companies: with none to search, nothing is.
      // Those named only by a guess from their domain have their LinkedIn page looked for first.
      if (!company && filters.signals?.includes('warm')) await findWarmPages(db)
      if (!company && filters.signals?.includes('warm') && !warmCompaniesByName(db, filters).length) {
        const index = warmIndex(db.data)
        const noName = warmWithoutName(index)
        const why = !index.all.length
          ? NO_WARM_COMPANIES
          : warmTargetsByName(index).length
            ? `None of your warm companies is one of the sizes chosen, so there's nowhere to search.`
            : `Your ${plural(noName, 'warm company is', 'warm companies are')} known only by an email domain, so there's no company name to search inside. Adding ${noName === 1 ? 'it' : 'them'} in Companies, with ${noName === 1 ? 'its' : 'their'} website domain, lets the search find ${noName === 1 ? 'it' : 'them'}.`
        return { items: [], nextCursor: null, reportedTotal: 0, warnings: [why], details: [], requests: 0, refined: [], resumed: false }
      }
      const { verifiedPeopleSearch } = await import('./verifiedPeopleSource')
      return verifiedPeopleSearch({ ...filters, company: company ?? null }, opts, { funnel: await verifiedFunnel(input, fromStart) })
    }
  }
  // Whether a job title is one searched for, for choosing between someone's current jobs (refine.ts).
  const titleFits = filters.titles?.length ? fitsTitles(filters.titles) : undefined
  // Only people with one of these signals (signals.ts). Warm chooses the companies first, from the workspace's own.
  const kinds: SignalKind[] = filters.signals ?? []
  const warmFirst = !company && kinds.includes('warm')
  // Hiring and funding are about a company: the companies are found first, and kept only with one.
  const webFirst = !company && !warmFirst && kinds.some((k) => (WEB_SIGNAL_KINDS as readonly SignalKind[]).includes(k))
  const companyFirst = !company && (Boolean(filters.companySizes?.length) || warmFirst || webFirst)
  if (companyFirst && !warmFirst && !companyTerms(filters).length) throw new Error(filters.companySizes?.length ? SIZE_NEEDS_TERM : SIGNALS_NEED_TERM)
  // With company filters (size, industry, signals), or inside one company, SocialFetch's own search, which
  // knows who works where; by job title alone, the web's where it's on (runtime.ts getSource). A web search
  // can't tell an industry at all.
  const source: Source = getSource({ companies: companyFirst || Boolean(company) || Boolean(filters.industries?.length) })
  // People whose email can't be verified are hidden, unless the user chose
  // to see them marked as such (Settings → Prospect search).
  const hideUnverifiable = isVerifiedOnly() && hidesUnverifiable()
  const hidden = (p: PersonResult) => hideUnverifiable && Boolean(p.catchAll || p.noMail || p.noAnswer || p.noCompany)
  // Where the host's profile lookups are free, everyone is looked up, and in a
  // companies-first search someone working elsewhere is kept if that fits.
  const { profileLookupsFree } = await import('./hostRules')
  const free = profileLookupsFree() ? { fits: companyFirst ? (c: CompanyResult) => fitsFilters(c, filters) : null } : undefined
  // Batches searched once with no job title (searchedWithoutTitle).
  let noTitleSearches = 0
  // A plan's prospect credits: less than one left stops here, before anything is paid for.
  const left = remaining('prospects')
  if (left < 1) requireAllowance('prospects')

  // Results per page is the people on the page, whatever the number of job
  // titles: each title is its own search, and they share the page between
  // them (a request is sized to what's still needed, split across the titles).
  const titles = new Set((filters.titles ?? []).map((t) => t.trim()).filter(Boolean)).size
  const slots = Math.min(MAX_TITLES_SEARCHED, Math.max(1, titles))
  const asked = Math.min(PAGE_SIZES[PAGE_SIZES.length - 1], Math.max(1, filters.count ?? PAGE_SIZES[0]))
  // A credit per person shown, so a page asks for no more than are left.
  const target = Math.min(asked, Math.floor(left))
  // Searches the page takes before any top-up: over 50 a title needs two.
  const planned = Math.ceil(Math.ceil(target / slots) / MAX_PER_REQUEST)
  // Paid requests one of those searches takes: one per job title searched (several leadership
  // titles can share one). The page's limits count paid requests, people and company searches
  // alike, so a search served from held results (searchPool.ts) doesn't use one up.
  const perSearch = searchesForTitles(filters.titles, { small: onlySmallCompanies(filters.companySizes) })
  const capFor = (searchesAllowed: number) => searchesAllowed * perSearch
  // A hard stop on searches however little they cost, and with lookups free, on profiles read.
  // A source can take more top-ups than SocialFetch's credits allow (webSource.ts).
  const maxTopUps = source.maxTopUps ?? MAX_TOP_UPS
  const MAX_SEARCHES = 3 * (planned + maxTopUps)
  const maxReads = 3 * target

  const items: PersonResult[] = []
  const refined: string[] = []
  const seen = new Set<string>()
  const warnings: string[] = []
  const details: string[] = []
  const tally = emptyTally()
  // Hidden people don't fill the page.
  const usable = () => items.filter((p) => !hidden(p)).length
  // A batch can find a few more people than the page has room left for (each
  // title's search is asked for a share of what's needed, rounded up): the
  // page takes the first of them and stops at the number asked for.
  // The signals filter: people with none of the signals asked for are left out, and counted.
  const withSignalsAsked = (found: PersonResult[]) => {
    if (!kinds.length) return found
    const kept = found.filter((p) => hasSignal(p, kinds))
    tally.noSignal += found.length - kept.length
    return kept
  }
  const fitting = (found: PersonResult[], opts: { findableFirst?: boolean } = {}) => {
    let room = target - usable()
    if (!opts.findableFirst) return found.filter((p) => hidden(p) || room-- > 0)
    // Who takes the room is chosen by how findable their email is; they stay in the order found.
    const chosen = new Set(findableFirst(found.filter((p) => !hidden(p))).slice(0, Math.max(0, room)).map((p) => p.profileUrl))
    return found.filter((p) => hidden(p) || chosen.has(p.profileUrl))
  }

  // A new search carries on from where the last one with these filters
  // stopped, so the same first pages aren't paid for and shown again.
  const positionKey = searchPositionKey(input)
  const saved = !filters.cursor && !fromStart ? db.getSearchPosition(positionKey) : null
  let cursor = filters.cursor ?? saved ?? undefined
  // Carrying on (Load more, or where the last search stopped): nobody it already showed is shown again.
  const shownHashes = shownFor(positionKey, Boolean(cursor))
  const hashOf = (p: PersonResult) => profileHash(p.profileUrl) ?? p.profileUrl
  let nextCursor: string | null = null
  let reportedTotal: number | null = null
  let searches = 0
  // Paid people-search requests: a page served from held results (searchPool.ts) costs none.
  let requests = 0
  let lookupError: string | undefined
  let lookedUp = 0
  // People whose job and employer came from the host's shared database, and how many profile lookups that spared.
  let shared = 0
  let spared = 0
  const paidFor = new Set<string>()
  let wasteful = false
  /** Why the page stopped searching, for the search log: full, nothing more, most top-ups, few kept, budget, or a failure. */
  let stop = 'failure'
  let orgSearches = 0
  let companiesFound = 0
  // Set when the data source failed partway: the page keeps what it had found.
  let interrupted = false
  // People whose profile couldn't be confirmed (ProfileUnconfirmed), with the
  // companies their batch searched: asked about again if the page runs short.
  let heldBack: Array<{ person: PersonResult; companySet?: Map<string, string> }> = []
  // People in a related role, not a title searched (relatedRoles): they fill the page only if it ends short.
  const relatedHeld: Array<{ person: PersonResult; companySet?: Map<string, string> }> = []
  let relatedShown = 0
  // Set when a whole batch of profiles couldn't be confirmed: more searching wouldn't confirm any either.
  let cantConfirm = false
  // Companies left out before searching people there (screenCompanies).
  const screened = { unverifiable: 0, noDomain: 0, noWebsite: 0 }
  // How many companies match the filters in all, as SocialFetch counts them (up to 1,000).
  const org: { total: number | null } = { total: null }
  // What became of the people the searches returned, for the funnel log.
  const funnel = { hits: 0, offTitle: 0, filteredOut: 0, repeats: 0 }
  // For the search log (searchLog.ts): which search showed each person, and how long it took.
  const searchId = newSearchId()
  const startedAt = Date.now()
  // Batches searched again one company at a time (SINGLE_REQUESTS_AT_ONCE), and how many companies they held.
  const split = { batches: 0, companies: 0 }
  // One search page (a batch of companies, in a companies-first search), and what finding it took.
  type Fetched = {
    page: Page<PersonResult>
    companySet?: Map<string, string>
    splitCursor: string | null
    batchHasMore: boolean
    orgSearches: number
    found: number
    orgTotal: number | null
    screened: { unverifiable: number; noDomain: number; noWebsite: number }
    /** Hiring and funding filters: the signals of the companies searched, by ref. */
    signals?: Map<string, Signal[]>
    firstOfBatch?: boolean
  }
  // Hiring and funding filters: companies left out, and put back to wait, over the page,
  // and the signals of those searched, for the people found there.
  const signalTally = { noSignal: 0, waiting: 0 }
  const companySignalsByRef = new Map<string, Signal[]>()
  const withCompanySignals = (found: PersonResult[]) =>
    companySignalsByRef.size ? found.map((p) => (p.companyRef && companySignalsByRef.has(p.companyRef) ? withSignals(p, companySignalsByRef.get(p.companyRef)!) : p)) : found
  const fetchPage = async (at: string | undefined, count: number, need: number): Promise<Fetched> => {
    const sc = { unverifiable: 0, noDomain: 0, noWebsite: 0 }
    if (!companyFirst) {
      const page = await source.searchPeople(company ?? null, { ...filters, cursor: at, count })
      return { page, splitCursor: null, batchHasMore: false, orgSearches: 0, found: 0, orgTotal: null, screened: sc }
    }
    const r = await companyFirstPage(source, db, filters, at, count, need, hideUnverifiable ? sc : undefined, signalTally)
    return { page: r.page, companySet: r.companies, splitCursor: r.splitCursor, batchHasMore: r.batchHasMore, orgSearches: r.orgSearches, found: r.found, orgTotal: r.orgTotal, screened: sc, signals: r.signals, firstOfBatch: r.firstOfBatch }
  }
  // The next search page, started while this one's profiles are looked up
  // (only when the page certainly needs it), and any started but not used:
  // their credits are counted before the search ends, and their people are
  // held (searchPool.ts) for Load more.
  let ahead: { cursor: string; fetched: Promise<Fetched> } | null = null
  const unused: Promise<unknown>[] = []
  const dropAhead = () => {
    if (!ahead) return
    prefetch.dropped++
    unused.push(ahead.fetched.then((r) => ((requests += r.page.requests ?? 1), (orgSearches += r.orgSearches)), () => {}))
    ahead = null
  }
  // What a full page normally costs: its searches and a profile lookup per person.
  const pageBudget = planned * 3 + target * 3
  // Paid requests so far, and why the page would stop now that it has had its share (null: it carries on).
  const paid = () => requests + orgSearches
  const capped = (spent: () => number): string | null =>
    paid() >= capFor(planned + maxTopUps) || searches >= MAX_SEARCHES
      ? 'most top-ups'
      : free && lookedUp >= maxReads
        ? 'most reads'
        : paid() >= capFor(planned + TOP_UPS) && spent() >= pageBudget
          ? 'budget'
          : null
  // Set when the page has had its share but a search started ahead was already paid for: that
  // one is used (not thrown away and paid for again on Load more), and then the page stops.
  let finishing: string | null = null
  // Search pages started ahead and used, or dropped unused.
  const prefetch = { used: 0, dropped: 0 }
  // Companies-first: batches searched, the companies in them, and those of fewer than 10.
  const batches = { searched: 0, companies: 0, small: 0 }
  // From each page's own counts (socialfetch.ts): people counted once, empty requests, and so on.
  const once = { hits: 0, offTitle: 0, empty: 0, joinerRetries: 0, webPages: 0, webTries: 0, webPaid: 0 }
  const onlyByTitle: number[] = []
  await meterCredits(async (spent) => {
    for (;;) {
      const need = target - usable()
      const count = Math.min(MAX_PER_REQUEST, Math.max(1, Math.ceil(need / slots)))
      let r: Fetched
      try {
        if (ahead && ahead.cursor === cursor) {
          const { fetched } = ahead
          ahead = null
          prefetch.used++
          r = await fetched
        } else {
          dropAhead()
          r = await fetchPage(cursor, count, need)
        }
      } catch (err) {
        // SocialFetch failed partway (busy or down, after its own retries):
        // keep the people found so far and what they cost, rather than
        // failing the search. Load more carries on from the same place. With
        // nobody found yet it fails as before, and costs the customer nothing.
        dropAhead()
        await Promise.allSettled(unused)
        if (items.length === 0) throw err
        console.warn(`[Prospecting] Search stopped partway: ${(err as Error)?.message ?? err}`)
        interrupted = true
        break
      }
      const { page, companySet, splitCursor } = r
      r.signals?.forEach((signals, ref) => companySignalsByRef.set(ref, signals))
      let splitWhen: ((toLookUp: number) => boolean) | undefined
      // Searching companies one at a time saves lookups, which are nothing to save when free.
      if (splitCursor && !free) {
        // A batch with more people than this page is likely to need more lookups than it shows.
        const batchSize = r.companySet?.size ?? 0
        const more = r.batchHasMore
        splitWhen = (toLookUp) => toLookUp * (more ? 2 : 1) > batchSize * searchesForTitles(filters.titles, { small: onlySmallCompanies(filters.companySizes) })
      }
      orgSearches += r.orgSearches
      companiesFound += r.found
      screened.unverifiable += r.screened.unverifiable
      screened.noDomain += r.screened.noDomain
      screened.noWebsite += r.screened.noWebsite
      if (r.orgTotal !== null) org.total = Math.max(org.total ?? 0, r.orgTotal)
      searches++
      requests += page.requests ?? 1
      // The first search's notes describe the whole query; later top-ups would repeat them.
      if (searches === 1) {
        reportedTotal = page.reportedTotal
        warnings.push(...page.warnings)
        details.push(...(page.details ?? []))
      }
      nextCursor = page.nextCursor
      const unseen = page.items.filter((p) => !seen.has(p.profileUrl) && !shownHashes.has(hashOf(p)))
      // A companies-first search for one size: everyone found is at a company that size.
      if (companyFirst && filters.companySizes?.length === 1) for (const p of unseen) p.companySize ??= filters.companySizes[0]
      // People in a related role, not a title searched: held back to fill the page if it ends short.
      const fresh = unseen.filter((p) => !p.related)
      for (const person of unseen) if (person.related) relatedHeld.push({ person, companySet })

      // Even with everyone here shown the page won't be full, so the next
      // search page starts now rather than after these profiles are looked up.
      // Not when the page has had its share, or when this search's own cost would end it.
      const certain =
        nextCursor &&
        !finishing &&
        usable() + fresh.length < target &&
        paid() + perSearch <= capFor(planned + maxTopUps) &&
        searches + 1 < MAX_SEARCHES &&
        !(free && lookedUp >= maxReads) &&
        !(paid() + perSearch >= capFor(planned + TOP_UPS) && spent() + perSearch * 3 >= pageBudget)
      if (certain) {
        // Sized for what's still needed if everyone here is shown.
        const fetched = fetchPage(nextCursor!, Math.min(MAX_PER_REQUEST, Math.max(1, Math.ceil((need - fresh.length) / slots))), Math.max(1, need - fresh.length))
        fetched.catch(() => {})
        ahead = { cursor: nextCursor!, fetched }
      }

      const batch = await processBatch(fresh, company ?? null, source, db, tally, hideUnverifiable, includeContacts, companySet, splitWhen, free, titleFits)
      // Batches of companies as they were filled: each once, unless it was split to search its companies one at a time.
      if (r.firstOfBatch && companySet?.size && !(batch.split && splitCursor)) {
        batches.searched++
        batches.companies += companySet.size
        if (companySet.size < 10) batches.small++
        if (page.funnel?.noTitle) noTitleSearches++
      }
      if (batch.split && splitCursor) {
        // Searched again one company at a time: its people come back from those searches.
        split.batches++
        split.companies += companySet?.size ?? 0
        nextCursor = splitCursor
        cursor = splitCursor
        continue
      }
      funnel.hits += page.funnel?.hits ?? page.items.length
      funnel.offTitle += page.funnel?.offTitle ?? 0
      funnel.filteredOut += page.funnel?.filteredOut ?? 0
      funnel.repeats += page.items.length - unseen.length
      once.hits += page.funnel?.uniqueHits ?? page.funnel?.hits ?? page.items.length
      once.offTitle += page.funnel?.uniqueOffTitle ?? page.funnel?.offTitle ?? 0
      once.empty += page.funnel?.emptyRequests ?? 0
      once.joinerRetries += page.funnel?.joinerRetries ?? 0
      once.webPages += page.funnel?.webPages ?? 0
      once.webTries += page.funnel?.webTries ?? 0
      once.webPaid += page.funnel?.webPaid ?? 0
      page.funnel?.onlyByTitle?.forEach((n, i) => (onlyByTitle[i] = (onlyByTitle[i] ?? 0) + n))
      unseen.forEach((p) => seen.add(p.profileUrl))
      for (const p of batch.items) p.searchId = searchId
      // When there's less room than people, those whose email is likeliest to be found take it (mailCheck).
      const taken = fitting(withSignalsAsked(withCompanySignals(batch.items)), { findableFirst: true })
      const takenRefined = batch.refined.filter((url) => taken.some((p) => p.profileUrl === url))
      items.push(...taken)
      refined.push(...takenRefined)
      if (taken.length) opts.onPeople?.({ items: taken, refined: takenRefined })
      lookedUp += batch.lookedUp.length
      shared += batch.shared
      spared += batch.spared
      batch.lookedUp.forEach((url) => paidFor.add(url))
      heldBack.push(...batch.unconfirmed.map((person) => ({ person, companySet })))
      if (batch.lookupError) {
        lookupError = batch.lookupError
        break
      }
      if (batch.unconfirmed.length >= MIN_LOOKUPS_TO_JUDGE && batch.lookedUp.length === 0) {
        cantConfirm = true
        break
      }
      if (usable() >= target) {
        stop = 'full'
        break
      }
      if (!nextCursor) {
        stop = 'nothing more'
        break
      }
      if (finishing) {
        stop = finishing
        break
      }
      if (!free && searches >= planned && lookedUp >= MIN_LOOKUPS_TO_JUDGE && usable() / lookedUp < MIN_KEPT_SHARE) {
        wasteful = true
        stop = 'few kept'
        break
      }
      const reason = capped(spent)
      if (reason) {
        // The next search was started ahead and paid for: it's used, then the page stops.
        if (ahead && ahead.cursor === nextCursor) finishing = reason
        else {
          stop = reason
          break
        }
      }
      cursor = nextCursor
    }

    // Short of a full page: those whose profile couldn't be confirmed are
    // asked about once more. LinkedIn sometimes turns away a profile it would
    // show a moment later; one hidden from anyone not signed in stays hidden.
    if (heldBack.length && usable() < target && !lookupError && !interrupted && !cantConfirm) {
      const groups = new Map<Map<string, string> | undefined, PersonResult[]>()
      for (const { person, companySet } of heldBack) groups.set(companySet, [...(groups.get(companySet) ?? []), person])
      heldBack = []
      for (const [companySet, people] of groups) {
        const batch = await processBatch(people, company ?? null, source, db, tally, hideUnverifiable, includeContacts, companySet, undefined, free, titleFits)
        for (const p of batch.items) p.searchId = searchId
        const taken = fitting(withSignalsAsked(withCompanySignals(batch.items)))
        const takenRefined = batch.refined.filter((url) => taken.some((p) => p.profileUrl === url))
        items.push(...taken)
        refined.push(...takenRefined)
        if (taken.length) opts.onPeople?.({ items: taken, refined: takenRefined })
        lookedUp += batch.lookedUp.length
        shared += batch.shared
        spared += batch.spared
        batch.lookedUp.forEach((url) => paidFor.add(url))
        heldBack.push(...batch.unconfirmed.map((person) => ({ person, companySet })))
        if (batch.lookupError) {
          lookupError = batch.lookupError
          break
        }
      }
    }
    // Still short: people in related roles in the same department fill it, after everyone with a
    // title searched and marked as such. Only as many are looked up as there could be room for.
    if (filters.relatedRoles !== false && relatedHeld.length && usable() < target && !lookupError && !interrupted && !cantConfirm) {
      const groups = new Map<Map<string, string> | undefined, PersonResult[]>()
      for (const { person, companySet } of relatedHeld.slice(0, (target - usable()) * 2 + 5)) groups.set(companySet, [...(groups.get(companySet) ?? []), person])
      for (const [companySet, people] of groups) {
        if (usable() >= target) break
        const batch = await processBatch(people, company ?? null, source, db, tally, hideUnverifiable, includeContacts, companySet, undefined, free, titleFits)
        for (const p of batch.items) p.searchId = searchId
        const taken = fitting(withSignalsAsked(withCompanySignals(batch.items)))
        const takenRefined = batch.refined.filter((url) => taken.some((p) => p.profileUrl === url))
        items.push(...taken)
        refined.push(...takenRefined)
        relatedShown += taken.filter((p) => !hidden(p)).length
        if (taken.length) opts.onPeople?.({ items: taken, refined: takenRefined })
        lookedUp += batch.lookedUp.length
        batch.lookedUp.forEach((url) => paidFor.add(url))
        if (batch.lookupError) {
          lookupError = batch.lookupError
          break
        }
      }
    }
    tally.unconfirmed = heldBack.length
    dropAhead()
    await Promise.allSettled(unused)
  })

  // Where to carry on next time; at the end of the results, back to the top.
  if (!lookupError) db.setSearchPosition(positionKey, nextCursor)
  for (const p of items) shownHashes.add(hashOf(p))
  if (nextCursor) keepShown(positionKey, shownHashes)
  else shownBefore.delete(positionKey)

  // Where the people it returned went. Filters and counts only, nothing personal:
  // one line in the log, and one in the search log a host can read (searchLog.ts).
  const page = filters.cursor ? 'more' : saved ? 'resumed' : 'first'
  const hiddenPeople = items.filter(hidden)
  const counts = {
    companiesFirst: companyFirst,
    orgSearches,
    companiesFound,
    companiesInAll: org.total,
    companiesLeftOut: screened.unverifiable,
    companiesNoWebsite: screened.noWebsite,
    batchesSplit: split.batches,
    companiesSearchedAlone: split.companies,
    peopleSearches: requests,
    searchesRun: searches,
    emptySearches: once.empty,
    joinerRetries: once.joinerRetries,
    ...(once.webTries ? { webPages: once.webPages, webTries: once.webTries, webPaid: once.webPaid } : {}),
    batchesSearched: batches.searched,
    noTitleBatches: noTitleSearches,
    companiesInBatches: batches.companies,
    smallBatches: batches.small,
    prefetchUsed: prefetch.used,
    prefetchDropped: prefetch.dropped,
    hits: funnel.hits,
    offTitle: funnel.offTitle,
    uniqueHits: once.hits,
    uniqueOffTitle: once.offTitle,
    ...Object.fromEntries(onlyByTitle.map((n, i) => [`onlyByTitle_${i}`, n])),
    seniorityOrCountry: funnel.filteredOut,
    repeats: funnel.repeats,
    headlineLeft: tally.skippedNotWorking,
    headlineOtherEmployer: tally.skippedOtherEmployer,
    inContacts: tally.inContacts,
    paidInContacts: tally.paidInContacts,
    noSurname: tally.noSurname,
    knownUnverifiable: tally.skippedUnverifiable,
    noLookupNeeded: tally.noLookup,
    profilesBought: lookedUp,
    boughtWrongCompany: tally.wrongCompany,
    wrongCompanySameSlug: tally.wrongCompanySameSlug,
    boughtNoJob: tally.noJob,
    profileUnconfirmed: tally.unconfirmed,
    employerFromListing: tally.employerFromListing,
    employerByName: tally.employerByName,
    employerByPageGuess: tally.employerByGuess,
    employerByWebSearch: tally.employerBySite,
    noCompanyPage: tally.noCompany,
    companyPagesRead: tally.companyPagesRead,
    noWebsite: tally.noWebsite,
    siteLookupFailed: tally.siteLookupFailed,
    domainsCheckedAhead: tally.domainsChecked,
    domainsNotChecked: tally.domainsUnchecked,
    mailServerSilent: items.filter((p) => p.noAnswer).length,
    hiddenUnverifiable: items.filter(hidden).length,
    shown: usable(),
    fromSharedDatabase: shared,
    lookupsSpared: spared,
    prospectCredits: usable(),
    noSignal: tally.noSignal,
    relatedFound: relatedHeld.length,
    relatedShown,
    otherJobTaken: tally.otherJob,
    otherJobRefused: tally.otherJobRefused,
    companiesNoSignal: signalTally.noSignal,
    companiesSignalWaiting: signalTally.waiting,
    signalHiring: items.filter((p) => p.signals?.some((x) => x.kind === 'hiring')).length,
    signalFunding: items.filter((p) => p.signals?.some((x) => x.kind === 'funding')).length,
    signalWarm: items.filter((p) => p.signals?.some((x) => x.kind === 'warm')).length,
    signalNewInRole: items.filter((p) => p.signals?.some((x) => x.kind === 'new_in_role')).length,
    roleStartMonth: tally.roleStartMonth,
    roleStartYear: tally.roleStartYear,
  }
  console.log(
    `[Prospecting] Search funnel ${JSON.stringify({
      filters: {
        titles: filters.titles,
        seniorities: filters.seniorities,
        industries: filters.industries,
        sizes: filters.companySizes,
        country: filters.country,
        keyword: filters.keyword || undefined,
        company: company?.name,
        signals: kinds.length ? kinds : undefined,
        page,
      },
      stop: interrupted ? 'source failed' : lookupError ? 'lookup failed' : cantConfirm ? 'profiles unreadable' : stop,
      ...counts,
    })}`,
  )
  await logSearch({
    id: searchId,
    at: new Date().toISOString(),
    ms: Date.now() - startedAt,
    filters: {
      titles: filters.titles ?? [],
      seniorities: filters.seniorities ?? [],
      industries: filters.industries ?? [],
      sizes: filters.companySizes ?? [],
      country: filters.country?.trim() || null,
      company: company?.name ?? null,
      keyword: Boolean(filters.keyword?.trim()),
      ...(kinds.length ? { signals: kinds } : {}),
      page,
    },
    counts: Object.fromEntries(Object.entries(counts).filter((e): e is [string, number] => typeof e[1] === 'number')),
    stop: interrupted ? 'source failed' : lookupError ? 'lookup failed' : cantConfirm ? 'profiles unreadable' : stop,
  })

  // A prospect credit for each person shown; what finding them took isn't charged.
  const { recordUsage } = await import('../usage')
  recordUsage({
    searches: requests + orgSearches,
    prospects: usable(),
    prospectCredits: usable(),
    sharedPeople: shared,
    searchProfiles: lookedUp,
    searchHits: funnel.hits - funnel.repeats,
    searchShown: usable(),
    searchOffTitle: funnel.offTitle,
    searchUnconfirmed: tally.unconfirmed,
    searchNoJob: tally.noJob,
    // Someone with no current job has no company either: counted once, as no job.
    searchNoSite: Math.max(0, hiddenPeople.filter((p) => p.noCompany).length - tally.noJob),
    searchDeadDomain: hiddenPeople.filter((p) => !p.noCompany).length,
    searchPaidWrongCompany: tally.wrongCompany,
    searchPaidInContacts: tally.paidInContacts,
    searchPaidUnverifiable: items.filter((p) => hidden(p) && paidFor.has(p.profileUrl)).length,
    searchSkippedUnverifiable: tally.skippedUnverifiable,
    searchSkippedContact: tally.skippedContact,
    searchSkippedNotWorking: tally.skippedNotWorking,
    searchSkippedOtherEmployer: tally.skippedOtherEmployer,
    searchNoLookup: tally.noLookup,
    searchOrgRequests: orgSearches,
    searchCompaniesFound: companiesFound,
    searchCompaniesUnverifiable: screened.unverifiable,
    searchCompaniesNoDomain: screened.noDomain,
  })
  if (tally.noSignal > 0) {
    details.push(`${plural(tally.noSignal, 'person was', 'people were')} left out for having none of the signals chosen.`)
  }
  if (relatedShown > 0) {
    details.push(
      `Too few people here have the job titles searched, so ${plural(relatedShown, 'person', 'people')} in related roles in the same department ${relatedShown === 1 ? 'follows' : 'follow'} them, marked "Related role".`,
    )
  }
  if (signalTally.noSignal > 0) {
    details.push(`${plural(signalTally.noSignal, 'company was', 'companies were')} passed over for showing none of the signals chosen, before anyone there was searched for.`)
  }
  if (warmFirst) {
    // Warm companies known only by their domain can't be searched inside: say how many.
    const noRef = warmWithoutRef(warmIndex(db.data))
    details.push(
      companiesFound
        ? `Searched inside your warm companies: ${plural(companiesFound, 'company', 'companies')} where your emails, forms or proposals found interest in the last 90 days.${noRef ? ` ${plural(noRef, 'other has', 'others have')} no LinkedIn company page we know, so couldn't be searched.` : ''}`
        : !warmIndex(db.data).all.length
          ? NO_WARM_COMPANIES
          : `None of your warm companies has a LinkedIn company page we know, so there's nowhere to search${noRef ? ` (${plural(noRef, 'warm company', 'warm companies')} known only by email domain)` : ''}. Saving people from prospect search links their companies.`,
    )
  } else if (companyFirst && companiesFound) {
    details.push(`Found ${plural(companiesFound, 'company', 'companies')} of the chosen size first, then looked for people there.`)
  }
  if (split.companies) {
    details.push(
      `Searched ${plural(split.companies, 'company', 'companies')} one at a time: most people found there needed a profile lookup to tell which company they work at, and a search of one company needs none.`,
    )
  }
  if (screened.unverifiable) {
    details.push(
      `Left out ${plural(screened.unverifiable, 'company whose mail server accepts every address or takes no email', 'companies whose mail servers accept every address or take no email')}, where no email can be verified, before searching for people there.`,
    )
  }

  if (lookupError) details.push(`Couldn't look up profiles (${lookupError}), so titles and companies come from headlines.`)
  if (tally.noSurname > 0) {
    details.push(
      `${plural(tally.noSurname, 'person was', 'people were')} left out because LinkedIn hides ${tally.noSurname === 1 ? 'their surname' : 'their surnames'} (e.g. "Andy C."), so no email can be found.`,
    )
  }
  if (tally.failed > 0) details.push(`${plural(tally.failed, 'profile lookup', 'profile lookups')} failed (${tally.failedError}); showing the headline instead.`)
  if (tally.noJob > 0) {
    details.push(
      `${plural(tally.noJob, 'profile has', 'profiles have')} no current job listed${hideUnverifiable ? ', so there is no company to find an email at.' : '; showing the headline instead.'}`,
    )
  }
  if (tally.noCompany > tally.noJob) {
    const n = tally.noCompany - tally.noJob
    details.push(`${plural(n, "person's profile doesn't", "people's profiles don't")} link their employer's company page, so there's no website to find an email on.`)
  }
  if (tally.noWebsite > 0) {
    details.push(`${plural(tally.noWebsite, 'person works', 'people work')} at a company whose LinkedIn page lists no website, and none could be found, so there's nowhere to find an email.`)
  }
  if (tally.remembered > 0) {
    details.push(`${plural(tally.remembered, 'person was', 'people were')} left out because an earlier lookup couldn't verify ${tally.remembered === 1 ? 'their email' : 'their emails'}, and no profile lookup was paid for.`)
  }
  if (tally.skippedNotWorking > 0) {
    details.push(
      `${plural(tally.skippedNotWorking, 'person was', 'people were')} left out because ${tally.skippedNotWorking === 1 ? 'their headline says they have' : 'their headlines say they have'} left their job (e.g. "Former …"), and no profile lookup was paid for.`,
    )
  }
  if (tally.skippedOtherEmployer > 0) {
    details.push(
      `${plural(tally.skippedOtherEmployer, 'person was', 'people were')} left out because ${tally.skippedOtherEmployer === 1 ? 'their headline names' : 'their headlines name'} an employer that isn't one of these companies (they've moved on), and no profile lookup was paid for.`,
    )
  }
  if (tally.skippedUnverifiable > 0) {
    details.push(
      `${plural(tally.skippedUnverifiable, 'person was', 'people were')} left out because ${tally.skippedUnverifiable === 1 ? 'their headline names a company' : 'their headlines name companies'} where no email can be verified, and no profile lookup was paid for.`,
    )
  }
  if (tally.noLookup > 0 && company) {
    details.push(`LinkedIn's company filter says these people work at ${company.name}, so their titles come from their headlines and no profiles were paid for.`)
  }
  if (tally.inContacts > 0) {
    details.push(
      `${plural(tally.inContacts, 'person was', 'people were')} left out because they're already in your contacts. Turn on "Include existing contacts" to see them.`,
    )
  }
  if (tally.alreadySaved > 0) {
    details.push(`${plural(tally.alreadySaved, 'person is', 'people are')} already in your contacts, so their details come from there and no profile lookup was paid for.`)
  }
  if (company && tally.wrongCompany > 0) {
    details.push(`${plural(tally.wrongCompany, "person doesn't", "people don't")} currently work at ${company.name} and ${tally.wrongCompany === 1 ? 'was' : 'were'} left out.`)
  }

  if (requests > planned) {
    details.push(`Some results were left out, so ${plural(requests - planned, 'more search page was', 'more search pages were')} run to fill this page (3 credits each).`)
  }
  if (target < asked) {
    warnings.push(`Your plan has ${plural(Math.floor(left), 'prospect credit', 'prospect credits')} left this month, so this page shows at most that many people. Upgrade to get more.`)
  }
  if (wasteful) warnings.push(wastefulWarning(tally, items.length - usable(), lookedUp, company?.name))
  if (cantConfirm) {
    warnings.push(`Profiles can't be checked right now, so this page stopped at ${usable()} of the ${target} asked for. Load more in a few minutes to carry on.`)
  } else if (interrupted) {
    // A warning: a hosted copy shows it too, as it says what to do.
    warnings.push(`The people data source is busy right now, so this page stopped at ${usable()} of the ${target} asked for. Load more in a minute to carry on.`)
  } else if (!lookupError && usable() < target && nextCursor && !wasteful) {
    details.push(`Found ${usable()} of ${target} after ${plural(searches, 'search', 'searches')}. Load more to keep looking.`)
  } else if (!lookupError && usable() < target && companyFirst && !nextCursor && !wasteful && warmFirst) {
    warnings.push(`That's everyone at your warm companies: ${plural(usable(), 'person', 'people')} of the ${target} asked for. More job titles, or fewer filters, find more there.`)
  } else if (!lookupError && usable() < target && companyFirst && !nextCursor && !wasteful) {
    // The companies ran out: a small market, not a broken search. Say how small, and what widens it.
    const size = org.total !== null && org.total < 1000 ? `${org.total.toLocaleString('en-GB')} ${org.total === 1 ? 'company matches' : 'companies match'}` : 'Every company matching'
    const what = [filters.industries?.length ? filters.industries.join(', ') : null, filters.companySizes?.length ? `${filters.companySizes.join(', ')} staff` : null, filters.country || null]
      .filter(Boolean)
      .join(', ')
    warnings.push(
      `That's everyone at these companies: ${usable()} of the ${target} asked for. ${size} ${what ? `(${what}) ` : ''}in the data, and ${org.total !== null && org.total < 1000 ? 'all of them have' : 'they have all'} now been searched${saved ? ' (with your earlier searches)' : ''}. A wider industry, more company sizes or more job titles (Founders and owners adds Owner, CEO, Managing Director and President) will find more.`,
    )
  } else if (!lookupError && usable() < target) {
    // A warning, not a detail: a hosted copy shows it too, as it says what to do.
    warnings.push(`That's everyone this search found: ${usable()} of the ${target} asked for. Broader job titles or fewer filters will find more.`)
  }

  return { ...forThisCopy({ items, nextCursor, reportedTotal, warnings, details }), refined, resumed: Boolean(saved) }
}

/** Why a search stopped early: the filter that threw away most of the people paid for, and what to try. */
function wastefulWarning(tally: Tally, hidden: number, lookedUp: number, companyName?: string): string {
  const reasons: Array<[number, string, string]> = [
    [tally.wrongCompany, companyName ? `Working somewhere other than ${companyName}` : 'Their current employer', 'Try other job titles.'],
    [hidden, "Emails that can't be verified", 'Settings → Prospect search can show these people, marked as unverifiable.'],
    [tally.noSignal, 'Having none of the signals chosen', 'Fewer signals, or none, finds more people.'],
  ]
  const [n, why, next] = reasons.sort((a, b) => b[0] - a[0])[0]
  const left = n > 0 ? `${why} left out ${n} of the ${lookedUp} people whose profiles were checked` : `Most of the ${lookedUp} people whose profiles were checked were left out`
  return `${left}, so no more pages were searched, to save credits. ${n > 0 ? next : 'Try broader filters.'} Load more carries on if you want to keep looking.`
}

/** The same filters give the same key, whatever order titles or options were picked in. */
/**
 * Who a search with these filters has shown in the last hour, by the keyed
 * hash of their profile link (suppression.ts; never the link), so someone
 * found again on a later page, by another job title's request, isn't shown or
 * charged twice. In memory only, for at most MAX_SHOWN_SEARCHES searches.
 */
const SHOWN_TTL_MS = 3_600_000
const MAX_SHOWN_SEARCHES = 200
const shownBefore = new Map<string, { at: number; hashes: Set<string> }>()

function shownFor(positionKey: string, carriesOn: boolean): Set<string> {
  const held = shownBefore.get(positionKey)
  return carriesOn && held && Date.now() - held.at < SHOWN_TTL_MS ? held.hashes : new Set()
}

function keepShown(positionKey: string, hashes: Set<string>) {
  shownBefore.delete(positionKey)
  shownBefore.set(positionKey, { at: Date.now(), hashes })
  for (const [key, held] of shownBefore) if (Date.now() - held.at >= SHOWN_TTL_MS) shownBefore.delete(key)
  while (shownBefore.size > MAX_SHOWN_SEARCHES) shownBefore.delete(shownBefore.keys().next().value!)
}

/**
 * People a verified search found whose employer's hiring or funding was still
 * being looked up when its page ended (companySignals.ts `pending`), held for
 * the next page of a search with the same filters, which shows those that
 * pass: in memory only, as a cut-short batch's people are
 * (verifiedPeopleSource.ts), for at most WAITING_TTL_MS, and capped. Nobody
 * here has been shown or charged for. Their employers are asked about
 * meanwhile (askWhileHeld), so the host goes on looking them up and the next
 * page has its answers at once.
 */
const WAITING_TTL_MS = 3_600_000
const MAX_WAITING_SEARCHES = 50
const MAX_WAITING_PEOPLE = 100
/** How long the employers of people held are asked about after their page, and how many asks in a row may get nowhere. */
const ASK_WHILE_HELD_MS = 10 * 60_000
const MAX_STUCK_ASKS = 3
interface Waiting {
  at: number
  people: PersonResult[]
  kinds: WebSignalKind[]
  /** A page took them, or they were let go: asked about no more. */
  over: boolean
}
const waitingBefore = new Map<string, Waiting>()

function letGo(key: string) {
  const held = waitingBefore.get(key)
  if (held) held.over = true
  waitingBefore.delete(key)
}

/** The people an earlier page of this search left waiting for their employers' signals, now this page's. */
function takeWaiting(positionKey: string): PersonResult[] {
  const held = waitingBefore.get(positionKey)
  letGo(positionKey)
  return held && Date.now() - held.at < WAITING_TTL_MS ? held.people : []
}

/** Holds `people` for the next page of this search, in place of any held before, and asks about their employers meanwhile. */
function holdWaiting(positionKey: string, people: PersonResult[], kinds: WebSignalKind[]) {
  letGo(positionKey)
  for (const [key, held] of waitingBefore) if (Date.now() - held.at >= WAITING_TTL_MS) letGo(key)
  if (!people.length || !kinds.length) return
  const held: Waiting = { at: Date.now(), people: people.slice(0, MAX_WAITING_PEOPLE), kinds, over: false }
  waitingBefore.set(positionKey, held)
  while (waitingBefore.size > MAX_WAITING_SEARCHES) letGo(waitingBefore.keys().next().value!)
  void askWhileHeld(held).catch(() => {})
}

/**
 * Asks about held people's employers every ASK_EVERY_MS until each is known,
 * a page takes them, ASK_WHILE_HELD_MS has passed, or MAX_STUCK_ASKS asks in
 * a row got nowhere (the host is over its allowance, say). The answers stay
 * with the host (or this copy's own cache): nobody is shown from here.
 */
async function askWhileHeld(held: Waiting) {
  const until = Date.now() + ASK_WHILE_HELD_MS
  let people = held.people
  let stuck = 0
  while (people.length && Date.now() < until && stuck < MAX_STUCK_ASKS) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ASK_EVERY_MS)
      ;(timer as { unref?: () => void }).unref?.()
    })
    if (held.over) return
    const { signals, notReady } = await employerSignals(people, held.kinds, 1)
    const left = people.filter((p) => {
      const key = signalKey({ name: p.company, domain: p.companyDomain })
      return Boolean(key && notReady.has(key) && !signals[key]?.length)
    })
    stuck = left.length === people.length ? stuck + 1 : 0
    people = left
  }
}

/** For tests: lets go of everyone held, so nothing is asked about after a test. */
export function forgetWaitingForSignals() {
  for (const key of [...waitingBefore.keys()]) letGo(key)
}

function searchPositionKey(input: PeopleFilters & { company?: { ref: string; name: string } | null }): string {
  const sorted = (xs?: string[]) => [...(xs ?? [])].map((x) => x.trim().toLowerCase()).filter(Boolean).sort()
  const key = JSON.stringify({
    company: input.company?.ref ?? null,
    titles: sorted(input.titles),
    seniorities: sorted(input.seniorities),
    country: input.country?.trim().toLowerCase() || null,
    keyword: input.keyword?.trim().toLowerCase() || null,
    industries: sorted(input.industries),
    sizes: input.company ? [] : sorted(input.companySizes),
    includeContacts: Boolean(input.includeContacts),
    // Only when switched off, so searches from before keep their place.
    ...(input.relatedRoles === false ? { relatedRoles: false } : {}),
    // Only when used, so searches from before signals keep their place.
    ...(input.signals?.length ? { signals: sorted(input.signals) } : {}),
  })
  return createHash('sha256').update(key).digest('base64url').slice(0, 32)
}

export async function startSave(listId: number, people: PersonResult[], personaId?: string) {
  const { demoMode, DEMO_SAVE_REFUSED } = await import('./demoMask')
  if (demoMode()) throw new Error(DEMO_SAVE_REFUSED)
  const { db } = await import('../db')
  if (!db.data.lists.some((l) => l.id === listId)) throw new Error(`List ${listId} does not exist`)
  // One deleted since it was applied marks nobody.
  const persona = personaId && db.getPersona(personaId) ? personaId : undefined
  const { getSource, getFinderDeps } = await import('./runtime')
  const { saveProspects } = await import('./save')
  const { allowsFormatConfirmed, isVerifiedOnly } = await import('./settings')
  const { contribute, sharedEmail } = await import('./sharedPeople')
  const { sharedDatabase } = await import('./hostRules')
  return saveProspects(listId, people, {
    source: getSource(),
    finder: await getFinderDeps({ background: true }),
    db,
    verifiedOnly: isVerifiedOnly(),
    allowFormatConfirmed: allowsFormatConfirmed(),
    contribute,
    sharedEmail,
    sharedFree: Boolean(sharedDatabase()?.contributing),
    personaId: persona,
  })
}
