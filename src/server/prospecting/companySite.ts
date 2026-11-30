// Finds a company's website by web search, for an employer that has no
// LinkedIn page to read one from: mostly small firms whose founder typed the
// name in. A result is taken only when its domain plainly belongs to the
// name ("Tinderbox Research" -> tinderboxresearch.com), and never a
// directory, a social network or a registry. A domain that is only the first
// part of the name ("Acme Consulting" -> acme.co.uk) counts when the page
// names the company in full. The email check is the second safeguard: an
// address only counts once that domain's mail server confirms it.
//
// Sometimes the search turns up a LinkedIn company page instead: the person
// typed their employer's name in rather than picking its page, and the page
// goes by a name nobody would guess. Its website is then read from that page
// (the caller's `page`), which has to carry the same name.
//
// The search is for the name alone, from the company's own country: a small
// firm's site comes first there, and adding the country as a word, or "Ltd",
// brings up registries and directories instead.
//
// What was found, or that nothing was, is remembered by the company's name
// (db company_sites) so the same employer isn't searched for again: a
// website for six months, nothing found for one. Company data only.

import { companyKey, domainFromWebsite } from './socialfetch'
import type { WebResult, WebSearch } from './webSearch'

type Db = typeof import('../db')['db']

const DAY = 24 * 60 * 60_000
const FOUND_KEPT_MS = 180 * DAY
const NOT_FOUND_KEPT_MS = 30 * DAY

/** Sites that list companies rather than being one. Matched as a suffix. */
const NOT_THEIR_SITE = [
  'linkedin.com', 'facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'youtube.com', 'tiktok.com', 'pinterest.com', 'medium.com',
  'wikipedia.org', 'gov.uk', 'service.gov.uk', 'companieshouse.gov.uk', 'endole.co.uk', 'opencorporates.com', 'companycheck.co.uk', 'dnb.com',
  'crunchbase.com', 'pitchbook.com', 'cbinsights.com', 'zoominfo.com', 'apollo.io', 'rocketreach.co', 'signalhire.com', 'lusha.com',
  'glassdoor.com', 'glassdoor.co.uk', 'indeed.com', 'yell.com', 'yelp.com', 'trustpilot.com', 'bloomberg.com', 'reuters.com', 'ft.com',
  'google.com', 'apple.com', 'amazon.com', 'amazon.co.uk', 'bing.com', 'github.com', 'clutch.co', 'g2.com', 'capterra.com', 'theorg.com',
  'find-and-update.company-information.service.gov.uk', 'bizdb.co.uk', '192.com', 'cylex-uk.co.uk', 'thomsonlocal.com', 'scoot.co.uk',
]

/** Words on the end of a company's name that its domain often leaves off. */
const TRAILING = new Set(['uk', 'international', 'global', 'group', 'consulting', 'consultancy', 'consultants', 'research', 'solutions', 'services', 'partners', 'associates', 'agency', 'studio', 'media', 'digital', 'marketing', 'insight', 'insights'])
/** And what a domain often adds. */
const ADDED = ['uk', 'ltd', 'group', 'hq', 'global', 'online', 'co']
/** Or puts in front: "Frozen Garden" -> thefrozengarden.com. */
const PREFIXED = ['the', 'weare', 'get', 'hello', 'team', 'try', 'go', 'my']
const TWO_LEVEL_TLD = /\.(co|org|ac|ltd|plc|net|com|gov|nhs)\.[a-z]{2}$/
const LEGAL_FORM = /[\s,.]+(ltd|limited|llp|llc|plc|inc|incorporated|corp|corporation|gmbh|kg|ag|bv|pty|srl)\.?$/i

/** The health service's own sites for everyone, which name every trust and hospital without being theirs. */
const NHS_WIDE = /^(www\.)?((england|jobs|digital|111|nhsbsa)\.)?nhs\.uk$|(^|\.)service\.nhs\.uk$|^(www\.)?nhs\.(scot|wales)$|(^|\.)nhsinform\.scot$/
/** An NHS body's own domain: only they are given one (leedsth.nhs.uk, nhslothian.scot). */
const NHS_DOMAIN = /\.nhs\.(uk|scot|wales)$|^(www\.)?nhs[a-z]{3,}\.(scot|wales|org\.uk|co\.uk)$/
/** Words that say what kind of NHS body it is, not which. */
const NHS_KIND = new Set(['nhs', 'trust', 'foundation', 'ft', 'board', 'health', 'hospital', 'hospitals', 'university'])
/** First words too many organisations share for a domain that starts with one to mean anything. */
const SHARED_FIRST = new Set(['royal', 'north', 'south', 'east', 'west', 'northern', 'southern', 'eastern', 'western', 'central', 'national', 'first', 'united', 'university', 'general', 'great', 'saint', 'global', 'british', 'american', 'international', 'health', 'healthcare', 'medical', 'hospital', 'clinic', 'private', 'premier', 'advanced', 'community', 'county', 'city'])

const squash = (s: string) => s.replace(/[^a-z0-9]/g, '')

/**
 * The company's name by itself: without an aside in brackets, a strapline
 * ("onefoursix - Digital Marketing Agency") or its legal form, which bring
 * up registries and directories when searched for.
 */
export function plainName(name: string): string {
  let plain = name.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
  const strapline = plain.search(/\s[-–—|:]\s|\s?\|\s?/)
  if (strapline >= 3) plain = plain.slice(0, strapline)
  for (let i = 0; i < 3; i++) plain = plain.replace(/[\s,.&]+co\.?$/i, '').replace(LEGAL_FORM, '').trim()
  return plain.length >= 3 ? plain : name.trim()
}

/** The domain a company would have email on: "reimagine.nelson-hall.com" -> "nelson-hall.com". */
function siteDomain(host: string): string {
  return host.split('.').slice(TWO_LEVEL_TLD.test(host) ? -3 : -2).join('.')
}

/** The name part of a domain, letters and digits only: "nelson-hall.com" -> "nelsonhall". */
function labelOf(host: string): string {
  return squash(siteDomain(host).split('.')[0] ?? '')
}

const EXACT = 3
const WITH_ENDING = 2
/** Close, but other companies could have it: only taken when the page names the company. */
const LOOSE = 1

/**
 * How well a domain fits a company's name: exactly the name run together
 * ("Nelson Hall" -> nelson-hall.com), the name with a common ending
 * (acmeuk.com), or loosely: the name without its last word or two ("Acme
 * Consulting" -> acme.co.uk), with those as initials (finelinemr.co.uk),
 * with something in front (getacme.com), or without its "The".
 */
function fit(host: string, name: string): number {
  const label = labelOf(host)
  const plain = plainName(name)
  const the = /^the\s/i.test(plain) ? 'the' : ''
  let best = 0
  // "Smith & Jones" is smithjones or smithandjones.
  for (const spelt of [plain, plain.replace(/[&+]/g, ' and ')]) {
    const words = companyKey(spelt).split(' ').filter(Boolean)
    const whole = the + words.join('')
    // Too short to be anyone's in particular.
    if (whole.length < 4) continue
    // The name spread over the ending too: "Research Works" -> research.works.
    if (label === whole || (!TWO_LEVEL_TLD.test(host) && squash(siteDomain(host)) === whole)) return EXACT
    if (ADDED.some((extra) => label === whole + extra)) best = Math.max(best, WITH_ENDING)
    const core = [...words]
    while (core.length > 1 && TRAILING.has(core[core.length - 1])) core.pop()
    const short = the + core.join('')
    if (short !== whole && short.length >= 4 && ['', ...ADDED].some((extra) => label === short + extra)) best = Math.max(best, LOOSE)
    if (!the && PREFIXED.some((front) => label === front + whole)) best = Math.max(best, LOOSE)
    if (the && ['', ...ADDED].some((extra) => label === words.join('') + extra)) best = Math.max(best, LOOSE)
    if (words.length > 1 && words[0].length >= 4 && label === the + words[0] + words.slice(1).map((w) => w[0]).join('')) best = Math.max(best, LOOSE)
  }
  return best
}

/** Whether a domain could be this company's, going by its name alone. */
export function domainFitsName(domain: string, name: string): boolean {
  return fit(domain, name) > 0
}

/**
 * Whether a result's own words name the company in full, however it's
 * spaced: "NelsonHall | Analyst research". A name that starts with "The" has
 * to be there with it: "The Joy Club" isn't JOYclub.
 */
function namesCompany(r: WebResult, name: string): boolean {
  const plain = plainName(name)
  const whole = squash(companyKey(plain))
  if (whole.length < 4) return false
  const text = `${r.title} ${r.description}`
  return /^the\s/i.test(plain) ? squash(text.toLowerCase()).includes(`the${whole}`) : squash(companyKey(text)).includes(whole)
}

/**
 * A branch of a group, on the group's site: "Ramsay West Midlands" on
 * ramsayhealth.co.uk. The domain has to start with the name's first word and
 * the page has to say every word of the name, which a namesake's rarely does.
 */
function branchOf(r: WebResult, host: string, name: string): boolean {
  const words = companyKey(plainName(name)).split(' ').filter(Boolean)
  if (words.length < 2 || words[0].length < 5 || SHARED_FIRST.has(words[0]) || !labelOf(host).startsWith(words[0])) return false
  const said = new Set(companyKey(`${r.title} ${r.description}`).split(' '))
  return words.every((w) => said.has(w))
}

/**
 * An NHS body on its own NHS domain, which nobody else can have: the page
 * names it in full (Leeds Teaching Hospitals NHS Trust on leedsth.nhs.uk),
 * or it goes by its initials and the domain carries them ("BHRUT (NHS)" on
 * bhrhospitals.nhs.uk, "GGC&C NHS Trust" on nhsggc.scot).
 */
function nhsBody(r: WebResult, host: string, name: string): boolean {
  if (!/\bnhs\b/i.test(name) || !NHS_DOMAIN.test(host)) return false
  if (namesCompany(r, name)) return true
  const own = companyKey(name.replace(/[()]/g, ' ')).split(' ').filter((w) => w.length >= 3 && !NHS_KIND.has(w))
  const label = labelOf(host).replace(/^nhs/, '')
  return own.length === 1 && own[0].length <= 6 && (label.includes(own[0]) || label.startsWith(own[0].slice(0, 3)))
}

/**
 * The result whose domain is plainly the company's own: the closest fit to
 * its name, and the first of those. A loose fit needs the page to name the
 * company too, so that "Tinderbox Research" isn't given another Tinderbox's
 * site. A one-word name is shared by more companies than any other, so its
 * site has to be one of the first two results. Failing all that, one of the
 * first two results can be a group's site for its branch, or an NHS body's
 * own domain.
 */
export function siteFromResults(name: string, results: WebResult[]): string | null {
  const oneWord = !companyKey(plainName(name)).includes(' ')
  let found: { domain: string; fit: number } | null = null
  for (const r of oneWord ? results.slice(0, 2) : results) {
    const host = ownSite(r)
    if (!host) continue
    const how = fit(host, name)
    if (how > (found?.fit ?? 0) && (how > LOOSE || namesCompany(r, name))) found = { domain: siteDomain(host), fit: how }
  }
  if (found) return found.domain
  for (const r of results.slice(0, 2)) {
    const host = ownSite(r)
    if (host && (branchOf(r, host, name) || nhsBody(r, host, name))) return siteDomain(host)
  }
  return null
}

/** The LinkedIn company page among the results, when one names the company: its page name, or null. */
export function companyPageFromResults(name: string, results: WebResult[]): string | null {
  for (const r of results) {
    const pageName = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([^/?#]+)/i.exec(r.url)?.[1]
    if (!pageName || !namesCompany(r, name)) continue
    try {
      return decodeURIComponent(pageName).toLowerCase()
    } catch {
      return pageName.toLowerCase()
    }
  }
  return null
}

/** A result's host, unless it's a directory, a registry or a social network. */
function ownSite(r: WebResult): string | null {
  const host = domainFromWebsite(r.url)
  return host && !NHS_WIDE.test(host) && !NOT_THEIR_SITE.some((s) => host === s || host.endsWith(`.${s}`)) ? host : null
}

/**
 * Why a search gave no website, for the log: the kind of miss and the shape
 * of the name, never the name itself. It's what says which searches aren't
 * worth paying for, and what else could be read from the ones that are.
 */
export function whyNoSite(name: string, results: WebResult[]): string {
  const words = companyKey(plainName(name)).split(' ').filter(Boolean).length
  const shape = [
    `${words}-word name`,
    ...(/\b(ltd|limited|llp|llc|plc|inc|gmbh)\b/i.test(name) ? ['legal form'] : []),
    `${results.length} results`,
    // A company page we never knew of: its website could be read from there instead.
    ...(results.some((r) => /linkedin\.com\/company\//i.test(r.url) && namesCompany(r, name)) ? ['its LinkedIn page among them'] : []),
  ].join(', ')
  const sites = results.map((r, at) => ({ r, at, host: ownSite(r) })).filter((x): x is { r: WebResult; at: number; host: string } => Boolean(x.host))
  const fits = sites.filter((x) => fit(x.host, name) > 0)
  const why = !results.length
    ? 'no results'
    : !sites.length
      ? 'only directories and social sites'
      : words === 1 && fits.some((x) => x.at >= 2)
        ? 'a fit below the first two results'
        : fits.length
          ? "a near fit the page didn't name"
          : sites.some((x) => x.at < 3 && namesCompany(x.r, name))
            ? 'a page that names it, on a domain unlike its name'
            : 'no site fits the name'
  return `${why} (${shape})`
}

// One search for several people at the same employer.
const inflight = new Map<string, Promise<string | null | undefined>>()

/** Reads a LinkedIn company page for its website: null when the page isn't this company's or lists none, and throws when it couldn't be read. */
export type CompanyPageReader = (pageName: string) => Promise<string | null>

/** Whether a web search for this company's name lately found no website that's plainly theirs (kept as company_sites). */
export function knownToHaveNoSite(name: string, db: Pick<Db, 'getCompanySite'>, now = Date.now()): boolean {
  const key = companyKey(name)
  if (key.length < 3) return false
  const kept = db.getCompanySite(key)
  return Boolean(kept && !kept.domain && now - new Date(kept.at).getTime() < NOT_FOUND_KEPT_MS)
}

/**
 * A company's website domain from a web search for its name, or null when
 * there's none that's plainly theirs. Asks once per name and remembers the
 * answer. Undefined when nothing could be learned (the search failed, or the
 * LinkedIn page it turned up couldn't be read): not remembered, and tried
 * again next time. With `page`, a LinkedIn company page the search turns up
 * is read for the website when no result is the site itself.
 */
export async function findCompanySite(
  name: string,
  country: string | null,
  search: WebSearch,
  db: Pick<Db, 'getCompanySite' | 'setCompanySite'>,
  now = Date.now(),
  page?: CompanyPageReader,
): Promise<string | null | undefined> {
  const key = companyKey(name)
  if (key.length < 3) return null
  const kept = db.getCompanySite(key)
  if (kept && now - new Date(kept.at).getTime() < (kept.domain ? FOUND_KEPT_MS : NOT_FOUND_KEPT_MS)) return kept.domain
  const pending = inflight.get(key)
  if (pending) return pending
  const task = (async () => {
    let results: WebResult[]
    try {
      results = await search(plainName(name), country)
    } catch (err: any) {
      console.warn(`[CompanySite] web search failed: ${err?.message ?? err}`)
      return undefined
    }
    let domain = siteFromResults(name, results)
    const pageName = domain || !page ? null : companyPageFromResults(name, results)
    if (pageName && page) {
      try {
        domain = await page(pageName)
      } catch {
        // The page couldn't be read just now: nothing learned, so nothing remembered.
        console.log('[CompanySite] web search found their LinkedIn page, which could not be read')
        return undefined
      }
    }
    db.setCompanySite(key, domain)
    // The domain only: a small firm's name can be a person's.
    console.log(`[CompanySite] web search ${domain ? `found ${domain}${pageName ? ', on the LinkedIn page it turned up' : ''}` : `found no website that is plainly theirs: ${whyNoSite(name, results)}`}`)
    return domain
  })()
  inflight.set(key, task)
  try {
    return await task
  } finally {
    inflight.delete(key)
  }
}
