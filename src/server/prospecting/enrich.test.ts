import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProfileUnconfirmed, type CompanyResult, type Page, type PersonResult } from './types'

// Every people search looks up each result's profile for their real title
// and employer. SocialFetch source and db are replaced by fakes.

const profiles: Record<string, Partial<PersonResult>> = {
  ana: { title: 'Lead Business Analyst', seniority: 'senior', company: 'Barclays', companyRef: '42' },
  ben: { title: 'Business Analyst', seniority: null, company: 'Acme', companyRef: '7' },
  // A current job at a company without a company page.
  cat: { title: 'Senior Business Analyst', seniority: 'senior', company: 'Cat Consulting', companyRef: null },
  // Profile with no current position.
  dan: { title: '', company: '', companyRef: null },
}
const defaultGetPerson = async (url: string): Promise<PersonResult | null> => {
  const handle = url.split('/in/')[1]
  const p = profiles[handle]
  if (!p) return null
  return {
    profileUrl: url, firstName: handle, lastName: 'Smith', title: '', seniority: null, company: '', companyRef: null,
    companyDomain: null, country: 'United Kingdom', source: 'socialfetch', ...p,
  }
}
const getPerson = vi.fn(defaultGetPerson)
/** Companies a people search takes, as a source says (web search: 40); unset, SocialFetch's 20. */
let sourceBatch: number | undefined
/** Extra searches a page runs, as a source says (web search: 30); unset, search.ts's 10. */
let sourceTopUps: number | undefined
let searchPage: Page<PersonResult>
const searchPeopleMock = vi.fn(async () => structuredClone(searchPage))
let companyPage: any
const searchCompaniesMock = vi.fn(async () => structuredClone(companyPage))
// Company pages by ref, for checking where someone really works.
let employers: Record<string, Partial<CompanyResult>> = {}
const getCompanyMock = vi.fn(async (ref: string): Promise<CompanyResult | null> =>
  employers[ref] ? { ref, name: '', domain: null, industry: null, headcount: null, companyType: null, country: null, linkedinUrl: null, source: 'socialfetch', ...employers[ref] } : null,
)
// Checks of companies' mail servers (screenCompanies): which domains accept every address.
let catchAllDomains = new Set<string>()
let checkTakesMs = 0
// And which mail servers block the check, answering neither way.
let silentDomains = new Set<string>()
vi.mock('./runtime', () => ({
  getSource: () => ({ getPerson, searchPeople: searchPeopleMock, searchCompanies: searchCompaniesMock, getCompany: getCompanyMock, ...(sourceBatch ? { companiesPerSearch: sourceBatch } : {}), ...(sourceTopUps ? { maxTopUps: sourceTopUps } : {}) }),
  getFinderDeps: async () => ({
    getDomain: (d: string) => (emailDomains[d] ? { domain: d, ...emailDomains[d] } : null),
    updateDomain: (d: string, patch: any) => {
      emailDomains[d] = { ...{ catch_all: null, catch_all_checked_at: null, accepts_mail: null }, ...emailDomains[d], ...patch }
      return { domain: d, ...emailDomains[d] }
    },
    resolveMx: async () => ['mx.example'],
    verifier: {
      acquire: async () => ({ proxy: null, report: () => {} }),
      check: async (email: string) => {
        if (checkTakesMs) await new Promise((r) => setTimeout(r, checkTakesMs))
        return silentDomains.has(email.split('@')[1])
          ? { reachability: 'unknown', isCatchAll: null, outcome: 'blocked' }
          : { reachability: catchAllDomains.has(email.split('@')[1]) ? 'safe' : 'invalid', isCatchAll: null, outcome: 'ok' }
      },
    },
    now: () => Date.now(),
  }),
}))
let suppressedHashes = new Set<string>()
let allowance: any = null
let prospectingSettings: { hide_unverifiable?: boolean } | null = null
let unverifiable: Array<{ hash: string; outcome: string; created_at: string; finder?: number }> = []
let emailDomains: Record<string, { catch_all: boolean | null; catch_all_checked_at: string | null; accepts_mail: boolean | null }> = {}
vi.mock('../db', () => ({
  db: {
    getAllowance: () => allowance,
    getProspectCompany: (ref: string) =>
      ref === '42'
        ? { ref, name: 'Barclays', domain: 'barclays.com', headcount: 80000, slug: 'barclays' }
        : ref === '7'
          ? { ref, name: 'Acme', domain: 'acme.com', headcount: 30 }
          : (prospectCompanies.find((c: { ref: string }) => c.ref === ref) ?? null),
    getSuppressionHashes: () => suppressedHashes,
    getEmailDomain: (d: string) => (emailDomains[d] ? { domain: d, ...emailDomains[d] } : null),
    knownAddressesAt: () => [],
    getDisclosures: () => disclosures,
    upsertProspectCompanies: (entries: any[]) => {
      // Only where a test asks to see it: elsewhere caching companies would change what later lookups find.
      if (keepUpserts) for (const e of entries) prospectCompanies = [...prospectCompanies.filter((c) => c.ref !== e.ref), e]
    },
    addSearchLog: (entry: any) => void searchLog.push(entry),
    getProspectingSettings: () => prospectingSettings,
    saveProspectingSettings: (s: typeof prospectingSettings) => void (prospectingSettings = s),
    getUnverifiable: () => unverifiable,
    data: { get contacts() { return contacts }, get companies() { return crmCompanies }, get prospect_companies() { return prospectCompanies }, get campaign_recipients() { return recipients } },
    getSearchPosition: (key: string) => positions.get(key) ?? null,
    setSearchPosition: (key: string, cursor: string | null) => (cursor ? positions.set(key, cursor) : positions.delete(key)),
    getCompanySite: (key: string) => companySites.get(key) ?? null,
    setCompanySite: (key: string, domain: string | null) => void companySites.set(key, { domain, at: new Date().toISOString() }),
  },
}))
// Hiring and funding answers by company key (companySignals.ts), and what was asked.
let webSignalAnswers: Record<string, any[]> = {}
const companySignalsMock = vi.fn(async (companies: Array<{ name: string; domain?: string | null }>) => {
  const { signalKey } = await import('./signals')
  const signals: Record<string, any[]> = {}
  for (const c of companies) {
    const key = signalKey(c)!
    if (webSignalAnswers[key]) signals[key] = webSignalAnswers[key]
  }
  return { signals, pending: [] as string[] }
})
// Companies the host already knows have raised (fundedCompaniesAhead): none, unless a test says.
const fundedAheadMock = vi.fn(async (_opts?: { country?: string | null }) => [] as Array<{ name: string; domain: string | null; signals: any[] }>)
vi.mock('./companySignals', async (original) => ({
  ...(await original<any>()),
  companySignals: (...args: any[]) => (companySignalsMock as any)(...args),
  fundedCompaniesAhead: (...args: any[]) => (fundedAheadMock as any)(...args),
}))
const positions = new Map<string, string>()
// What each search was for and what came of it (searchLog.ts).
const searchLog: any[] = []
const companySites = new Map<string, { domain: string | null; at: string }>()
let disclosures: Array<{ event: string; profile_hash: string | null; contact_hash: string }> = []
let contacts: Array<{ email: string; job_title: string; company: string; email_status?: string; first_name?: string; last_name?: string }> = []
let prospectCompanies: Array<{ ref: string; name: string; domain: string | null; headcount?: number | null; slug?: string | null }> = []
/** Whether upsertProspectCompanies keeps what it's given (prospectCompanies). */
let keepUpserts = false
// The CRM's own companies, for the Warm filter's names.
let crmCompanies: Array<{ id: string; name: string; domain: string | null; linkedin_ref?: string | null }> = []
// Campaign results, for the Warm signal (warmAccounts.ts).
let recipients: any[] = []
const recordUsage = vi.fn()
vi.mock('../usage', async (original) => {
  const actual: any = await original()
  return { ...actual, recordUsage: (...args: any[]) => (recordUsage(...args), actual.recordUsage(...args)) }
})

const { searchPeople, searchCompanies, forgetWaitingForSignals } = await import('./search')
const { forgetCompanyGuesses } = await import('./companies')
const { forgetWarmIndex } = await import('./warmAccounts')
const { hashesFor, emailHash, profileHash } = await import('./suppression')

const hit = (handle: string, title = 'Business Analyst'): PersonResult => ({
  profileUrl: `https://www.linkedin.com/in/${handle}`,
  firstName: handle, lastName: 'Smith', title, seniority: null,
  company: '', companyRef: null, companyDomain: null, country: 'United Kingdom', source: 'socialfetch',
})
/** The note when a search runs out of people before the page is full. */
const allFound = (n: number) => `That's everyone this search found: ${n} of the 25 asked for. Broader job titles or fewer filters will find more.`
const pageOf = (...items: PersonResult[]): Page<PersonResult> => ({ items, nextCursor: null, reportedTotal: 100, warnings: [] })

beforeEach(() => {
  employers = {}
  getCompanyMock.mockClear()
  forgetCompanyGuesses()
  companySites.clear()
  getPerson.mockClear()
  getPerson.mockImplementation(defaultGetPerson)
  allowance = null
  suppressedHashes = new Set()
  emailDomains = {}
  prospectingSettings = null
  unverifiable = []
  disclosures = []
  contacts = []
  prospectCompanies = []
  crmCompanies = []
  keepUpserts = false
  recipients = []
  forgetWarmIndex()
  forgetWaitingForSignals()
  webSignalAnswers = {}
  companySignalsMock.mockClear()
  fundedAheadMock.mockClear()
  fundedAheadMock.mockImplementation(async () => [])
  catchAllDomains = new Set()
  checkTakesMs = 0
  silentDomains = new Set()
  recordUsage.mockClear()
  positions.clear()
})

describe('searchPeople with a plan allowance', () => {
  it('asks for no more people than the plan has prospect credits for', async () => {
    allowance = { periodStart: '2026-10-15T00:00:00Z', periodEnd: null, upgradeUrl: null, limits: { prospects: 100 }, used: { ...{ prospects: 0, reveals: 0, emailsSent: 0 }, prospects: 98.6 } }
    searchPage = pageOf(hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    expect((searchPeopleMock.mock.calls.at(-1) as unknown[])[1]).toMatchObject({ count: 1 })
    expect(res.warnings).toContain('Your plan has 1 prospect credit left this month, so this page shows at most that many people. Upgrade to get more.')
  })

  it('takes results per page as the people on the page, however many job titles are searched', async () => {
    // Five titles and a page of 25: each title's search is asked for five, not 25.
    const titles = ['Founder', 'Owner', 'CEO', 'Managing Director', 'President']
    const everyone = Array.from({ length: 30 }, (_, i) => `p${i}`)
    for (const h of everyone) profiles[h] = { title: 'Founder', seniority: 'founder', company: 'Acme', companyRef: '7' }
    try {
      searchPage = pageOf(...everyone.map((h) => hit(h, 'Founder')))
      const res = await searchPeople({ titles, count: 25 })
      expect((searchPeopleMock.mock.calls.at(-1) as unknown[])[1]).toMatchObject({ count: 5 })
      // The searches came back with 30 between them: the page stops at the 25 asked for, and charges for those.
      expect(res.items).toHaveLength(25)
      expect(res.refined).toHaveLength(25)
      expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 25, prospectCredits: 25 })

      // One title and a page of 50: all 50 from the one search.
      searchPage = pageOf(hit('ana'))
      await searchPeople({ titles: ['Business Analyst'], count: 50, fromStart: true })
      expect((searchPeopleMock.mock.calls.at(-1) as unknown[])[1]).toMatchObject({ count: 50 })
    } finally {
      for (const h of everyone) delete profiles[h]
    }
  })

  it('stops before searching when none are left', async () => {
    allowance = { periodStart: '2026-10-15T00:00:00Z', periodEnd: null, upgradeUrl: null, limits: { prospects: 100 }, used: { ...{ prospects: 0, reveals: 0, emailsSent: 0 }, prospects: 100 } }
    const calls = searchPeopleMock.mock.calls.length
    await expect(searchPeople({ titles: ['Business Analyst'] })).rejects.toThrow(/used all 100 prospect credits/)
    expect(searchPeopleMock.mock.calls.length).toBe(calls)
  })
})

describe('searchPeople profile lookups', () => {
  it('replaces headline titles with each profile’s current position and employer', async () => {
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.refined).toEqual(['https://www.linkedin.com/in/ana', 'https://www.linkedin.com/in/ben'])
    expect(res.items.map((p) => [p.title, p.company, p.companyDomain])).toEqual([
      ['Lead Business Analyst', 'Barclays', 'barclays.com'],
      ['Business Analyst', 'Acme', 'acme.com'],
    ])
    expect(res.warnings).toEqual([allFound(2)])
    // Marked so saving doesn't pay for the same lookup again.
    expect(res.items.every((p) => p.profileChecked)).toBe(true)
  })

  it("takes an employer named without its company page to be the one company known by that name", async () => {
    prospectCompanies = [{ ref: '77', name: 'Cat Consulting Ltd', domain: 'catconsulting.co.uk' }]
    searchPage = pageOf(hit('cat'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.company, p.companyRef, p.companyDomain, p.noCompany ?? false])).toEqual([['Cat Consulting', '77', 'catconsulting.co.uk', false]])
    expect(res.warnings).toEqual([allFound(1)])
  })

  it('shows people with no company page, marked, when unverifiable people are shown', async () => {
    prospectingSettings = { hide_unverifiable: false }
    searchPage = pageOf(hit('cat'), hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.firstName, p.noCompany ?? false])).toEqual([['cat', true], ['ana', false]])
    expect(res.warnings).toEqual([allFound(2), "1 person's profile doesn't link their employer's company page, so there's no website to find an email on."])
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 2 })
  })

  it("uses the profile's title and employer even when the company has no company page", async () => {
    searchPage = pageOf(hit('cat', 'Analyst | Consultant | Speaker'), hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.refined).toEqual(['https://www.linkedin.com/in/cat', 'https://www.linkedin.com/in/ana'])
    const cat = res.items[0]
    expect([cat.title, cat.seniority, cat.company, cat.companyRef, cat.profileChecked]).toEqual(['Senior Business Analyst', 'senior', 'Cat Consulting', null, true])
    // No company page means no website to find an email on: marked, and not counted while such people are hidden.
    expect(cat.noCompany).toBe(true)
    expect(res.warnings).toEqual([allFound(1), "1 person's profile doesn't link their employer's company page, so there's no website to find an email on."])
  })

  it('keeps looking up the rest when the first person has no current job listed', async () => {
    searchPage = pageOf(hit('dan'), hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson).toHaveBeenCalledTimes(3)
    expect(res.refined).toEqual(['https://www.linkedin.com/in/ana', 'https://www.linkedin.com/in/ben'])
    expect(res.items[0].title).toBe('Business Analyst') // the headline's, as nothing better is known
    expect(res.warnings).toEqual([allFound(2), '1 profile has no current job listed, so there is no company to find an email at.'])
  })

  it('hides people who turn out to work somewhere other than the chosen company', async () => {
    searchPage = pageOf(hit('ana'), hit('ben'))
    // A company known only by its page name is searched by name, so where people work is checked.
    const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'acme-ltd', name: 'Acme' } })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(res.warnings).toContain("1 person doesn't currently work at Acme and was left out.")
  })

  it("doesn't take a short name shared by hundreds of firms for the company searched, nor a profile named for a business", async () => {
    const saved = { ...profiles }
    // Typed with no company page, as LinkedIn files them under MCS Management Consulting & Selection.
    profiles.mia = { title: 'Owner', seniority: 'owner', company: 'MCS Inc', companyRef: null }
    profiles.mo = { title: 'President', seniority: 'c_suite', company: 'mcs', companyRef: null }
    profiles.max = { title: 'President', seniority: 'c_suite', company: 'MCS Management Corp', companyRef: null }
    // Linking a page, or typing the firm's own longer name, still counts.
    profiles.meg = { title: 'Founder', seniority: 'founder', company: 'MCS Management Consulting & Selection', companyRef: '4410' }
    profiles.mel = { title: 'Partner', seniority: 'partner', company: 'MCS Management Consulting & Selection Ltd', companyRef: null }
    profiles.biz = { title: 'Business Owner', seniority: 'owner', company: 'Business Exit Advisors', companyRef: null }
    try {
      searchPage = pageOf(...['mia', 'mo', 'max', 'meg', 'mel'].map((h) => hit(h, 'Owner')), { ...hit('biz', 'Owner'), firstName: 'Business', lastName: 'Exit Advisors' })
      const res = await searchPeople({ titles: ['Owner'], company: { ref: 'mcs-consulting', name: 'MCS Management Consulting & Selection' } })
      expect(res.items.map((p) => p.firstName)).toEqual(['meg', 'mel'])
      // With no company chosen, the business's own profile still isn't shown as a person.
      searchPage = pageOf({ ...hit('biz', 'Owner'), firstName: 'Business', lastName: 'Exit Advisors' }, hit('ana', 'Owner'))
      const anyone = await searchPeople({ titles: ['Owner'], fromStart: true })
      expect(anyone.items.map((p) => p.firstName)).toEqual(['ana'])
    } finally {
      for (const key of Object.keys(profiles)) if (!(key in saved)) delete profiles[key]
    }
  })

  it('keeps someone who holds several jobs when one at the chosen company has a title searched for, and shows that job', async () => {
    const ana = profiles.ana
    // Her profile lists Barclays first; she's also an analyst at Acme.
    profiles.ana = { ...ana, otherJobs: [{ title: 'Business Analyst, Acme Ltd', company: 'Acme Ltd', companyRef: '7' }] }
    try {
      searchPage = pageOf(hit('ana'), hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'acme-ltd', name: 'Acme' } })
      expect(res.items.map((p) => [p.firstName, p.title, p.company, p.companyRef, p.companyDomain, 'otherJobs' in p])).toEqual([
        ['ana', 'Business Analyst', 'Acme Ltd', '7', 'acme.com', false],
        ['ben', 'Business Analyst', 'Acme', '7', 'acme.com', false],
      ])
      expect(res.warnings.join(' ')).not.toMatch(/currently work at Acme/)
      // A second job there with another title, that her headline doesn't name: maybe one she never ended, so not taken.
      profiles.ana = { ...ana, otherJobs: [{ title: 'Founder, Acme Ltd', company: 'Acme Ltd', companyRef: '7' }] }
      searchPage = pageOf(hit('ana'), hit('ben'))
      const stale = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'acme-ltd', name: 'Acme' }, fromStart: true })
      expect(stale.items.map((p) => p.firstName)).toEqual(['ben'])
      // Searching Barclays instead, she's shown in the job there.
      searchPage = pageOf(hit('ana'))
      const there = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'barclays', name: 'Barclays' }, fromStart: true })
      expect(there.items.map((p) => [p.title, p.company])).toEqual([['Lead Business Analyst', 'Barclays']])
    } finally {
      profiles.ana = ana
    }
  })

  it('keeps the results when profile lookups fail, instead of failing the search', async () => {
    searchPage = pageOf(hit('ana'), hit('ben'))
    getPerson.mockRejectedValueOnce(new Error('SocialFetch credits are exhausted.'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    // The failure stops the page: the rest would fail the same way.
    expect(getPerson).toHaveBeenCalledTimes(1)
    expect(res.items).toHaveLength(2)
    expect(res.refined).toEqual([])
    expect(res.warnings[0]).toMatch(/credits are exhausted/)
    // A failed lookup isn't marked checked, so saving can try again.
    expect(res.items[0].profileChecked).toBeUndefined()
  })

  it('never pays to look up someone who opted out', async () => {
    searchPage = pageOf(hit('ana'), hit('ben'))
    suppressedHashes = new Set(hashesFor({ profileUrl: 'https://www.linkedin.com/in/ana' }).map((h) => h.hash))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(getPerson).toHaveBeenCalledTimes(1)
    expect(getPerson).toHaveBeenCalledWith('https://www.linkedin.com/in/ben')
  })
})

describe('searchPeople pays for no profile it can tell is wasted', () => {
  const now = new Date().toISOString()

  it('inside one company searched by its LinkedIn id, takes everyone as working there, with no profile lookups', async () => {
    searchPage = pageOf(hit('ana'), { ...hit('ben', 'Head of Sales at Acme'), company: 'Acme', companyRef: '7' })
    const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: '7', name: 'Acme' } })
    expect(getPerson).not.toHaveBeenCalled()
    expect(res.items.map((p) => [p.firstName, p.title, p.company, p.companyRef, p.companyDomain])).toEqual([
      ['ana', 'Business Analyst', 'Acme', '7', 'acme.com'],
      ['ben', 'Head of Sales at Acme', 'Acme', '7', 'acme.com'],
    ])
    // Headline titles, so not marked as checked against the profile.
    expect(res.refined).toEqual([])
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchProfiles: 0, searchNoLookup: 2, prospects: 2 }))
  })

  it('still leaves out existing contacts found inside the company, for free', async () => {
    contacts = [{ email: 'ana@acme.com', job_title: 'BA', company: 'Acme', first_name: 'ana', last_name: 'Smith' }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: '7', name: 'Acme' } })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(getPerson).not.toHaveBeenCalled()
  })

  it('in a companies-first search, takes people whose headline names one of the companies, and looks up the rest', async () => {
    companyPage = { items: [{ ref: '42', name: 'Barclays', domain: 'barclays.com', industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' }], nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf({ ...hit('eve', 'Analyst at Barclays UK'), company: 'Barclays UK' }, hit('ana'))
    const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
    expect(getPerson).toHaveBeenCalledTimes(1)
    expect(getPerson).toHaveBeenCalledWith('https://www.linkedin.com/in/ana')
    expect(res.items.map((p) => [p.firstName, p.companyRef])).toEqual([
      ['eve', '42'],
      ['ana', '42'],
    ])
  })

  it('runs as many extra searches to fill a page as the source allows', async () => {
    // Every search finds nobody new, with more always to come: the page stops at its limit.
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation(async () => ({ ...pageOf(), nextCursor: 'more' }))
    try {
      await searchPeople({ titles: ['Business Analyst'] })
      const usual = searchPeopleMock.mock.calls.length
      sourceTopUps = 20
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Business Analyst'] })
      expect(searchPeopleMock.mock.calls.length).toBe(usual + 10)
    } finally {
      sourceTopUps = undefined
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
    }
  })

  it('fills a batch to as many companies as the source takes a search', async () => {
    const company = (i: number) => ({ ref: String(100 + i), name: `Firm ${String.fromCharCode(65 + i)}`, domain: `firm${i}.example`, industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' as const })
    companyPage = { items: Array.from({ length: 30 }, (_, i) => company(i)), nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf(hit('ana'))
    try {
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
      expect((searchPeopleMock.mock.calls[0] as any[])[1].companyRefs).toHaveLength(20)
      sourceBatch = 25
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
      expect((searchPeopleMock.mock.calls[0] as any[])[1].companyRefs).toHaveLength(25)
    } finally {
      sourceBatch = undefined
    }
  })

  it('marks people at a company where the workspace found interest, and with Warm chosen searches only those companies', async () => {
    const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
    recipients = [{ campaign_id: 1, contact_email: 'someone@acme.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
    prospectCompanies = [{ ref: '7', name: 'Acme', domain: 'acme.com', headcount: 30 }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    // Ben's profile says Acme (ref 7): its domain is acme.com, where someone clicked.
    expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.label) ?? []])).toEqual([
      ['ana', []],
      ['ben', ['Warm · 1 click']],
    ])

    // Warm chosen: no company search; the people search is inside Acme.
    searchCompaniesMock.mockClear()
    searchPeopleMock.mockClear()
    searchPage = pageOf(hit('ben'))
    const warm = await searchPeople({ titles: ['Business Analyst'], signals: ['warm'], fromStart: true })
    expect(searchCompaniesMock).not.toHaveBeenCalled()
    expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ companyRefs: ['7'] })
    expect(warm.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(warm.warnings.join(' ')).toMatch(/Searched inside your warm companies: 1 company/)
    expect(warm.warnings.join(' ')).toMatch(/That's everyone at your warm companies: 1 person of the 25 asked for/)
    expect(warm.warnings.join(' ')).not.toMatch(/Every company matching/)
    // A size the warm company isn't: nothing to search, said plainly.
    searchPeopleMock.mockClear()
    const small = await searchPeople({ titles: ['Business Analyst'], signals: ['warm'], companySizes: ['1-10'], fromStart: true })
    expect(searchPeopleMock).not.toHaveBeenCalled()
    expect(small.items).toEqual([])
  })

  it('with Hiring chosen, finds companies first and searches only those hiring, giving their people the badge', async () => {
    const hiring = { kind: 'hiring', label: 'Hiring · 4 open roles', source: 'web' }
    companyPage = {
      items: [
        { ref: '42', name: 'Barclays', domain: 'barclays.com', industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' },
        { ref: '7', name: 'Acme', domain: 'acme.com', industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' },
      ],
      nextCursor: null,
      reportedTotal: null,
      warnings: [],
    }
    prospectCompanies = [
      { ref: '42', name: 'Barclays', domain: 'barclays.com' },
      { ref: '7', name: 'Acme', domain: 'acme.com' },
    ]
    webSignalAnswers = { 'acme.com': [hiring] }
    searchPeopleMock.mockClear()
    searchPage = pageOf(hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'], industries: ['Banking'], signals: ['hiring'] })
    // Only Acme is searched inside.
    expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ companyRefs: ['7'] })
    expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.label)])).toEqual([['ben', ['Hiring · 4 open roles']]])
    expect(res.warnings).toContain('1 company was passed over for showing none of the signals chosen, before anyone there was searched for.')
    // Without an industry or keyword there are no companies to find.
    await expect(searchPeople({ titles: ['Business Analyst'], signals: ['hiring'] })).rejects.toThrow(/need an industry or keyword/)
  })

  it('carries on past pages of companies that are all left out, rather than ending the search', async () => {
    let call = 0
    searchCompaniesMock.mockImplementation(async () => {
      call++
      // Four pages of companies with no LinkedIn id (left out), then one to search inside.
      const company = call <= 4 ? { ref: `page-${call}`, name: `Nameless ${call}` } : { ref: '7', name: 'Acme' }
      return {
        items: [{ ...company, domain: null, industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' }],
        nextCursor: call < 6 ? `org-${call}` : null,
        reportedTotal: 1000,
        warnings: [],
      } as any
    })
    try {
      searchPeopleMock.mockClear()
      searchPage = pageOf(hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'], industries: ['Banking'], companySizes: ['11-50'] })
      expect(call).toBeGreaterThanOrEqual(5)
      expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ companyRefs: ['7'] })
      expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    } finally {
      searchCompaniesMock.mockImplementation(async () => structuredClone(companyPage))
    }
  })

  it("doesn't show someone again on Load more whom an earlier page of the same search showed", async () => {
    // Found by one title's request on the first page and another's on the next.
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementationOnce(async () => ({ ...pageOf(hit('ana')), nextCursor: 'p2' }))
    searchPeopleMock.mockImplementationOnce(async () => ({ ...pageOf(hit('ana'), hit('ben')), nextCursor: null }))
    try {
      const first = await searchPeople({ titles: ['Business Analyst'], count: 1, fromStart: true })
      expect(first.items.map((p) => p.firstName)).toEqual(['ana'])
      const more = await searchPeople({ titles: ['Business Analyst'], count: 1, cursor: first.nextCursor! })
      expect(more.items.map((p) => p.firstName)).toEqual(['ben'])
    } finally {
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
    }
  })

  it('fills a short page with people in related roles, after the exact matches and marked, unless that’s switched off', async () => {
    const ben = profiles.ben
    profiles.ben = { ...ben, title: 'Sales Executive' }
    try {
      // Ana has the title searched; Ben only works in the same department.
      searchPage = pageOf(hit('ben', 'Sales Executive'), hit('ana'))
      searchPage.items[0] = { ...searchPage.items[0], related: true }
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(res.items.map((p) => [p.firstName, p.related ?? false])).toEqual([
        ['ana', false],
        ['ben', true],
      ])
      expect(res.warnings).toContain('Too few people here have the job titles searched, so 1 person in related roles in the same department follows them, marked "Related role".')
      // A page the exact matches fill has no room for them, and their profiles aren't read.
      getPerson.mockClear()
      const full = await searchPeople({ titles: ['Business Analyst'], count: 1, fromStart: true })
      expect(full.items.map((p) => p.firstName)).toEqual(['ana'])
      expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ana'])
      // Switched off: none.
      const off = await searchPeople({ titles: ['Business Analyst'], relatedRoles: false, fromStart: true })
      expect(off.items.map((p) => p.firstName)).toEqual(['ana'])
    } finally {
      profiles.ben = ben
    }
  })

  it('with New in role chosen, keeps only people whose job started lately, and counts the rest', async () => {
    const thisMonth = new Date().toISOString().slice(0, 7)
    const ana = profiles.ana
    profiles.ana = { ...ana, roleStartedOn: thisMonth }
    try {
      searchPage = pageOf(hit('ana'), hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'], signals: ['new_in_role'] })
      expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
      expect(res.items[0].signals?.[0]).toMatchObject({ kind: 'new_in_role', at: thisMonth })
      expect(res.warnings).toContain('1 person was left out for having none of the signals chosen.')
    } finally {
      profiles.ana = ana
    }
  })

  it("doesn't place someone at a company because they typed what they do as their employer and a company goes by that word", async () => {
    // An agency called Clean. LinkedIn's search files everyone who typed "clean" under it.
    companyPage = { items: [{ ref: '55', name: 'Clean', domain: 'cleanagency.com', industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' }], nextCursor: null, reportedTotal: null, warnings: [] }
    profiles.eve = { title: 'Owner', seniority: 'owner', company: 'clean', companyRef: null }
    profiles.fay = { title: 'Owner', seniority: 'owner', company: 'Clean.', companyRef: null }
    profiles.gus = { title: 'Owner', seniority: 'owner', company: 'Food Industry', companyRef: null }
    // Someone whose profile links the agency's own page does work there.
    profiles.hal = { title: 'Owner', seniority: 'owner', company: 'Clean', companyRef: '55' }
    try {
      searchPage = pageOf(hit('eve', 'Owner'), hit('fay', 'Owner'), hit('gus', 'Owner'), hit('hal', 'Owner'))
      const res = await searchPeople({ titles: ['Owner'], companySizes: ['11-50'], industries: ['Banking'] })
      expect(res.items.map((p) => [p.firstName, p.companyRef])).toEqual([['hal', '55']])

      // The same in a search inside one company, known here by its page name, so where people work is checked by name.
      searchPage = pageOf(hit('eve', 'Owner'), hit('hal', 'Owner'))
      const inside = await searchPeople({ titles: ['Owner'], company: { ref: 'clean-agency', name: 'Clean' } })
      expect(inside.items.map((p) => p.firstName)).toEqual(['hal'])
    } finally {
      for (const h of ['eve', 'fay', 'gus', 'hal']) delete profiles[h]
    }
  })

  it("leaves out, before paying for them, people whose headline says they've left their job", async () => {
    searchPage = pageOf(hit('fay', 'Former CFO'), hit('gus', 'Ex-Googler, now Head of Sales'), hit('ana'), hit('hal', 'Open to Work'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/gus', 'https://www.linkedin.com/in/ana'])
    expect(res.items.map((p) => p.firstName)).toEqual(['gus', 'ana'])
    expect(res.warnings).toContain('2 people were left out because their headlines say they have left their job (e.g. "Former …"), and no profile lookup was paid for.')
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchSkippedNotWorking: 2, searchProfiles: 2 }))
  })

  it("leaves out, before paying for them, people whose headline names a company where nothing can be verified, only while they're hidden", async () => {
    prospectCompanies = [{ ref: '7', name: 'Acme Ltd', domain: 'acme.com' }]
    emailDomains = { 'acme.com': { catch_all: true, catch_all_checked_at: now, accepts_mail: true } }
    searchPage = pageOf({ ...hit('ben', 'Analyst at Acme'), company: 'Acme' }, hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ana'])
    expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchSkippedUnverifiable: 1 }))

    prospectingSettings = { hide_unverifiable: false }
    getPerson.mockClear()
    await searchPeople({ titles: ['Business Analyst'], fromStart: true })
    expect(getPerson).toHaveBeenCalledTimes(2)
  })

  it('leaves out, before paying for them, contacts with the same name at the company their headline names', async () => {
    contacts = [{ email: 'ben@acme.com', job_title: 'BA', company: 'Acme Ltd', first_name: 'ben', last_name: 'Smith' }]
    searchPage = pageOf({ ...hit('ben', 'Analyst at Acme'), company: 'Acme' }, hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ana'])
    expect(res.warnings.join(' ')).toContain("1 person was left out because they're already in your contacts.")
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchSkippedContact: 1, searchPaidInContacts: 0 }))
  })

  it('counts the profiles paid for and why any of them were left out', async () => {
    emailDomains = { 'acme.com': { catch_all: true, catch_all_checked_at: now, accepts_mail: true } }
    contacts = [{ email: 'cat@x.test', job_title: '', company: 'Cat Consulting', first_name: 'cat', last_name: 'Smith' }]
    searchPage = pageOf(hit('ana'), hit('ben'), hit('cat'))
    await searchPeople({ titles: ['Business Analyst'] })
    // Ben's profile shows Acme, which accepts every address (hidden); Cat is a contact.
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ searchProfiles: 3, searchPaidUnverifiable: 1, searchPaidInContacts: 1, searchPaidWrongCompany: 0, prospects: 1 }),
    )
  })
})

describe('searchPeople with profiles that can’t be confirmed', () => {
  /** A lookup of these handles can't be confirmed, the first `times` times each is asked. */
  const unconfirmedFor = (handles: string[], times = Infinity) => {
    const asked = new Map<string, number>()
    getPerson.mockImplementation(async (url: string) => {
      const handle = url.split('/in/')[1]
      const n = (asked.get(handle) ?? 0) + 1
      asked.set(handle, n)
      if (handles.includes(handle) && n <= times) throw new ProfileUnconfirmed()
      return defaultGetPerson(url)
    })
    return asked
  }

  it('leaves them out after asking once more, quietly, and charges nothing for them', async () => {
    const asked = unconfirmedFor(['zed'])
    searchPage = pageOf(hit('ana'), hit('zed'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ana', 'ben'])
    expect(asked.get('zed')).toBe(2)
    expect(res.warnings).toEqual([allFound(2)])
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchProfiles: 2, prospects: 2 }))
  })

  it('shows them when the second ask confirms them', async () => {
    unconfirmedFor(['ana'], 1)
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.firstName, p.company])).toEqual([
      ['ben', 'Acme'],
      ['ana', 'Barclays'],
    ])
    expect(res.refined).toContain('https://www.linkedin.com/in/ana')
    expect(res.warnings.join(' ')).not.toContain("couldn't be read")
  })

  it('searches on for others in their place, and asks about them again only if the page is still short', async () => {
    const asked = unconfirmedFor(['zed'])
    searchPeopleMock.mockClear()
    searchPeopleMock
      .mockImplementationOnce(async () => ({ ...pageOf(hit('ana'), hit('zed')), nextCursor: 'c1' }))
      .mockImplementationOnce(async () => pageOf(hit('ben')))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 2 } as any)
    expect(searchPeopleMock).toHaveBeenCalledTimes(2)
    expect(res.items.map((p) => p.firstName)).toEqual(['ana', 'ben'])
    // The page filled up without them: not asked about again.
    expect(asked.get('zed')).toBe(1)
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })

  it('stops searching when no profile in a batch can be confirmed, as more searching would confirm none either', async () => {
    const handles = Array.from({ length: 10 }, (_, i) => `p${i}`)
    unconfirmedFor(handles)
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementationOnce(async () => ({ ...pageOf(...handles.map((h) => hit(h))), nextCursor: 'c1' }))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    // The next page may have been started ahead, but no one on it is looked up, and no one is asked about again.
    expect(getPerson).toHaveBeenCalledTimes(10)
    expect(res.items).toEqual([])
    expect(res.warnings).toContain("Profiles can't be checked right now, so this page stopped at 0 of the 25 asked for. Load more in a few minutes to carry on.")
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })
})

describe('searchPeople when the data source fails partway', () => {
  it('keeps the people found so far, and what they cost, and carries on from the same place on Load more', async () => {
    searchPeopleMock.mockClear()
    searchPeopleMock
      .mockImplementationOnce(async () => ({ ...pageOf(hit('ana')), nextCursor: 'c1' }))
      .mockImplementationOnce(async () => {
        throw new Error('SocialFetch is busy (503).')
      })
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    expect(res.nextCursor).toBe('c1')
    expect(res.warnings).toContain('The people data source is busy right now, so this page stopped at 1 of the 25 asked for. Load more in a minute to carry on.')
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ prospects: 1, searchProfiles: 1 }))
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })

  it('fails as before when it fails before finding anyone', async () => {
    searchPeopleMock.mockImplementationOnce(async () => {
      throw new Error('SocialFetch is busy (503).')
    })
    await expect(searchPeople({ titles: ['Business Analyst'] })).rejects.toThrow('busy')
    expect(recordUsage).not.toHaveBeenCalled()
  })
})

describe('searchPeople counts only paid search requests', () => {
  it('records no search request for a page served from people already held', async () => {
    searchPeopleMock.mockImplementationOnce(async () => ({ ...pageOf(hit('ana')), requests: 0 }))
    await searchPeople({ titles: ['Business Analyst'] })
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searches: 0 }))
  })
})

describe('searchPeople catch-all marking', () => {
  const now = new Date().toISOString()

  it('marks people at companies already known to accept every address, from the cache only', async () => {
    emailDomains = { 'barclays.com': { catch_all: true, catch_all_checked_at: now, accepts_mail: true } }
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.company, p.catchAll ?? false])).toEqual([
      ['Barclays', true],
      ['Acme', false],
    ])
  })

  it('in a hosted copy, also marks companies another copy there found out about', async () => {
    emailDomains = {}
    Object.assign(process.env, { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme' })
    const asked: any[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const { companies } = JSON.parse(String(init.body))
      asked.push(...companies)
      return Response.json({ companies: companies.map((c: any) => ({ ...c, catchAll: c.ref === '7' })) })
    }) as unknown as typeof fetch
    try {
      searchPage = pageOf(hit('ana'), hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(res.items.map((p) => [p.company, p.catchAll ?? false])).toEqual([
        ['Barclays', false],
        ['Acme', true],
      ])
      // Company refs and domains only, nothing about the people.
      expect(asked).toEqual([{ ref: '42', domain: 'barclays.com' }, { ref: '7', domain: 'acme.com' }])
    } finally {
      globalThis.fetch = realFetch
      for (const k of ['PROSPECTING_MANAGED', 'REACHER_URL', 'REACHER_SECRET']) delete process.env[k]
    }
  })

  it("doesn't trust a catch-all result older than 180 days", async () => {
    emailDomains = { 'barclays.com': { catch_all: true, catch_all_checked_at: '2020-01-01T00:00:00Z', accepts_mail: true } }
    searchPage = pageOf(hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items[0].catchAll).toBeUndefined()
  })
})

describe('searchPeople and people who couldn\'t be verified', () => {
  it('leaves out people an earlier lookup couldn\'t verify, before paying for their profile', async () => {
    unverifiable = [{ hash: profileHash('https://www.linkedin.com/in/ana')!, outcome: 'rejected', created_at: new Date().toISOString() }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(getPerson).not.toHaveBeenCalledWith('https://www.linkedin.com/in/ana')
  })

  it("looks again at someone every address was rejected for before, when today's guesses try others for their name", async () => {
    // Ana Smith-Jones: today's six checks try Smith as well as Smith-Jones; the guesses before didn't.
    unverifiable = [{ hash: profileHash('https://www.linkedin.com/in/ana')!, outcome: 'rejected', created_at: new Date().toISOString() }]
    profiles.ana = { ...profiles.ana }
    searchPage = pageOf({ ...hit('ana'), lastName: 'Smith-Jones' }, hit('ben'))
    expect((await searchPeople({ titles: ['Business Analyst'] })).items.map((p) => p.firstName)).toEqual(['ana', 'ben'])
    // Remembered by today's way of guessing, she stays out.
    unverifiable[0].finder = 2
    expect((await searchPeople({ titles: ['Business Analyst'], fromStart: true })).items.map((p) => p.firstName)).toEqual(['ben'])
  })

  it('forgets them after 90 days, and looks them up while hiding is turned off', async () => {
    unverifiable = [{ hash: profileHash('https://www.linkedin.com/in/ana')!, outcome: 'rejected', created_at: new Date(Date.now() - 91 * 86_400_000).toISOString() }]
    searchPage = pageOf(hit('ana'))
    expect((await searchPeople({ titles: ['Business Analyst'] })).items.map((p) => p.firstName)).toEqual(['ana'])
    unverifiable[0].created_at = new Date().toISOString()
    prospectingSettings = { hide_unverifiable: false }
    expect((await searchPeople({ titles: ['Business Analyst'] })).items.map((p) => p.firstName)).toEqual(['ana'])
  })

  it('marks people at a company whose domain is known to take no email', async () => {
    const now = new Date().toISOString()
    emailDomains = { 'barclays.com': { catch_all: null, catch_all_checked_at: null, accepts_mail: false, mx_checked_at: now } as any }
    prospectingSettings = { hide_unverifiable: false }
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.company, p.noMail ?? false])).toEqual([
      ['Barclays', true],
      ['Acme', false],
    ])
  })
})

describe('searchPeople and people seen before', () => {
  it('leaves out people already in contacts by default, paying for no profile lookup', async () => {
    contacts = [{ email: 'ana.x@barclays.com', job_title: 'Head of Analytics', company: 'Barclays', email_status: 'verified' }]
    disclosures = [{ event: 'saved', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: emailHash('ana.x@barclays.com') }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ben'])
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(res.warnings).toContain('1 person was left out because they\'re already in your contacts. Turn on "Include existing contacts" to see them.')
  })

  it('leaves out a contact added another way once their profile shows the same name at the same company', async () => {
    // Imported, not saved from a search: no profile hash to match on.
    contacts = [{ email: 'ana.smith@barclays.com', first_name: 'Ana', last_name: 'Smith', job_title: '', company: 'Barclays' }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(res.warnings).toContain('1 person was left out because they\'re already in your contacts. Turn on "Include existing contacts" to see them.')

    const included = await searchPeople({ titles: ['Business Analyst'], includeContacts: true })
    expect(included.items.map((p) => p.firstName)).toEqual(['ana', 'ben'])
  })

  it('searches again to fill the page when contacts are left out', async () => {
    contacts = [{ email: 'ana.x@barclays.com', job_title: 'Head of Analytics', company: 'Barclays' }]
    disclosures = [{ event: 'saved', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: emailHash('ana.x@barclays.com') }]
    const pages = [{ ...pageOf(hit('ana'), hit('ben')), nextCursor: 'p2' }, pageOf(hit('cat'))]
    searchPeopleMock.mockImplementationOnce(async () => structuredClone(pages[0])).mockImplementationOnce(async () => structuredClone(pages[1]))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 2 })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben', 'cat'])
  })

  it('with existing contacts included, fills an already-saved person from their contact and pays for no profile lookup', async () => {
    contacts = [{ email: 'ana.x@barclays.com', job_title: 'Head of Analytics', company: 'Barclays', email_status: 'verified' }]
    disclosures = [{ event: 'saved', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: emailHash('ana.x@barclays.com') }]
    searchPage = pageOf(hit('ana'), hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'], includeContacts: true })
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ben'])
    expect(res.items[0]).toMatchObject({
      previously: 'saved',
      title: 'Head of Analytics',
      seniority: 'head',
      company: 'Barclays',
      email: 'ana.x@barclays.com',
      emailStatus: 'verified',
      profileChecked: true,
    })
    expect(res.items[1]).toMatchObject({ company: 'Acme' })
    expect(res.items[1].previously).toBeUndefined()
    expect(res.warnings).toContain('1 person is already in your contacts, so their details come from there and no profile lookup was paid for.')
  })

  it('looks a saved person up normally when their contact has since been deleted', async () => {
    disclosures = [{ event: 'saved', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: emailHash('gone@barclays.com') }]
    searchPage = pageOf(hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson).toHaveBeenCalledTimes(1)
    expect(res.items[0]).toMatchObject({ company: 'Barclays' })
    expect(res.items[0].previously).toBeUndefined()
  })

  it('marks people revealed before but still looks them up (their email was never kept)', async () => {
    disclosures = [{ event: 'revealed', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: 'x' }]
    searchPage = pageOf(hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(getPerson).toHaveBeenCalledTimes(1)
    expect(res.items[0]).toMatchObject({ previously: 'revealed', company: 'Barclays', companyDomain: 'barclays.com' })
    expect(res.items[0].email).toBeUndefined()
  })
})

describe('searchCompanies catch-all marking', () => {
  it('marks companies whose mail domain is known to accept every address, from the cache only', async () => {
    emailDomains = { 'natwest.com': { catch_all: true, catch_all_checked_at: new Date().toISOString(), accepts_mail: true } }
    const company = (ref: string, name: string, domain: string | null) => ({
      ref, name, domain, industry: null, headcount: null, companyType: null, country: null, linkedinUrl: null, source: 'socialfetch',
    })
    companyPage = { items: [company('4777', 'NatWest', 'natwest.com'), company('9', 'Acme', 'acme.com'), company('10', 'No Site', null)], nextCursor: null, reportedTotal: 3, warnings: [] }
    const res = await searchCompanies({ keyword: 'bank' })
    expect(res.items.map((c) => [c.name, c.catchAll ?? false])).toEqual([
      ['NatWest', true],
      ['Acme', false],
      ['No Site', false],
    ])
  })
})

describe('searchPeople hidden surnames', () => {
  it('leaves out people whose surname is only an initial, before paying for their profile', async () => {
    const initialOnly = { ...hit('ana'), lastName: 'C.' }
    searchPage = pageOf(initialOnly, hit('ben'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/ben'])
    expect(res.warnings).toContain('1 person was left out because LinkedIn hides their surname (e.g. "Andy C."), so no email can be found.')
  })
})

describe('searchPeople fills the page', () => {
  const withCursor = (page: Page<PersonResult>, cursor: string | null) => ({ ...page, nextCursor: cursor })

  it('runs another search page when people are left out, so the page still has as many as asked for', async () => {
    searchPeopleMock.mockClear()
    searchPeopleMock
      .mockImplementationOnce(async () => withCursor(pageOf({ ...hit('ana'), lastName: 'C.' }, hit('ben')), 'c1'))
      .mockImplementationOnce(async () => pageOf(hit('cat')))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 2 })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben', 'cat'])
    expect(searchPeopleMock).toHaveBeenCalledTimes(2)
    // The top-up continues from where the first page ended, asking only for what's missing.
    expect((searchPeopleMock.mock.calls as unknown as Array<[unknown, Record<string, unknown>]>)[1][1]).toMatchObject({ cursor: 'c1', count: 1 })
    expect(res.warnings).toContain('Some results were left out, so 1 more search page was run to fill this page (3 credits each).')
  })

  it('stops after ten extra searches when nothing found is worth paying for, and says so', async () => {
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation(async () => withCursor(pageOf({ ...hit(`x${Math.random()}`), lastName: 'C.' }), 'more'))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 1 })
    // Hidden surnames are left out for free, so the page stays under its usual cost.
    expect(searchPeopleMock).toHaveBeenCalledTimes(11)
    expect(res.items).toEqual([])
    expect(res.warnings).toContain('Found 0 of 1 after 11 searches. Load more to keep looking.')
    expect(res.warnings).toContain('11 people were left out because LinkedIn hides their surnames (e.g. "Andy C."), so no email can be found.')
    // A hosted copy shows the results and Load more, without the tally.
    process.env.PROSPECTING_MANAGED = 'on'
    try {
      expect((await searchPeople({ titles: ['Business Analyst'], count: 1 })).warnings.join(' ')).not.toContain('Found 0 of 1')
    } finally {
      delete process.env.PROSPECTING_MANAGED
    }
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })

  it('by default hides unverifiable people and fills the page from the next search', async () => {
    searchPeopleMock.mockClear()
    emailDomains = { 'barclays.com': { catch_all: true, catch_all_checked_at: new Date().toISOString(), accepts_mail: true } }
    searchPeopleMock
      .mockImplementationOnce(async () => withCursor(pageOf(hit('ana')), 'c1'))
      .mockImplementationOnce(async () => pageOf(hit('ben')))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 1 })
    // Ana (catch-all) is still returned, marked, for "Show them"; Ben fills the page.
    expect(res.items.map((p) => [p.firstName, p.catchAll ?? false])).toEqual([
      ['ana', true],
      ['ben', false],
    ])
    expect(searchPeopleMock).toHaveBeenCalledTimes(2)
  })

  it('with hiding turned off, lists unverifiable people, marked, like everyone else', async () => {
    prospectingSettings = { hide_unverifiable: false }
    searchPeopleMock.mockClear()
    emailDomains = { 'barclays.com': { catch_all: true, catch_all_checked_at: new Date().toISOString(), accepts_mail: true } }
    searchPeopleMock.mockImplementationOnce(async () => withCursor(pageOf(hit('ana')), 'c1'))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 1 })
    expect(res.items.map((p) => [p.firstName, p.catchAll ?? false])).toEqual([['ana', true]])
    expect(searchPeopleMock).toHaveBeenCalledTimes(1)
  })

  it('runs a page over 50 as more than one request, without calling them top-ups', async () => {
    searchPeopleMock.mockClear()
    const fullPage = async (_company: unknown, f: { count: number; cursor?: string }) =>
      withCursor(pageOf(...Array.from({ length: f.count }, (_, i) => ({ ...hit('ben'), profileUrl: `https://www.linkedin.com/in/ben-${f.cursor ?? 'a'}-${i}` }))), 'next')
    searchPeopleMock.mockImplementation(fullPage as unknown as () => Promise<Page<PersonResult>>)
    // Everyone found works at Acme, so each has somewhere to find an email.
    getPerson.mockImplementation(async (url: string) => ({ ...(await defaultGetPerson('https://www.linkedin.com/in/ben'))!, profileUrl: url }))
    try {
      const res = await searchPeople({ titles: ['Business Analyst'], count: 75 })
      expect(searchPeopleMock.mock.calls.map((c: any[]) => c[1].count)).toEqual([50, 25])
      expect(res.items).toHaveLength(75)
      expect(res.warnings.join(' ')).not.toMatch(/more search page/)
    } finally {
      getPerson.mockImplementation(defaultGetPerson)
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
    }
  })

  it('hands over each batch of people as soon as it is ready, before the page is done', async () => {
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation((async (_c: unknown, f: { cursor?: string }) => (f.cursor ? pageOf(hit('cat')) : withCursor(pageOf(hit('ana')), 'p2'))) as any)
    try {
      const batches: string[][] = []
      const res = await searchPeople({ titles: ['Business Analyst'], count: 25 }, { onPeople: (f) => batches.push(f.items.map((p) => p.firstName)) })
      expect(batches).toEqual([['ana'], ['cat']])
      expect(res.items.map((p) => p.firstName)).toEqual(['ana', 'cat'])
    } finally {
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
    }
  })

  it("starts the next search page while this page's profiles are looked up, when the page can't be full without it", async () => {
    searchPeopleMock.mockClear()
    const order: string[] = []
    getPerson.mockImplementation((async (url: string) => {
      order.push(`lookup ${url.split('/in/')[1]}`)
      await new Promise((r) => setTimeout(r, 20))
      return null
    }) as any)
    searchPeopleMock.mockImplementation((async (_c: unknown, f: { cursor?: string }) => {
      order.push(`search ${f.cursor ?? 'first'}`)
      return f.cursor ? pageOf(hit('cat')) : withCursor(pageOf(hit('ana')), 'p2')
    }) as any)
    try {
      const res = await searchPeople({ titles: ['Business Analyst'], count: 25 })
      expect(order.slice(0, 3)).toEqual(['search first', 'search p2', 'lookup ana'])
      expect(res.items.map((p) => p.firstName)).toEqual(['ana', 'cat'])
      expect(searchPeopleMock).toHaveBeenCalledTimes(2)
    } finally {
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
      getPerson.mockImplementation(defaultGetPerson)
    }
  })

  it('does not top up when the first page is already full', async () => {
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementationOnce(async () => withCursor(pageOf(hit('ana'), hit('ben')), 'c1'))
    await searchPeople({ titles: ['Business Analyst'], count: 2 })
    expect(searchPeopleMock).toHaveBeenCalledTimes(1)
  })
})

describe('searchPeople testing mail domains before people are shown', () => {
  const funnel = (log: { mock: { calls: unknown[][] } }) => JSON.parse(String(log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('Search funnel'))).split('Search funnel ')[1])

  it('hides people at a domain that turns out to accept every address, and remembers what it learned', async () => {
    catchAllDomains = new Set(['barclays.com'])
    searchPage = pageOf(hit('ana'), hit('ben'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(res.items.map((p) => [p.firstName, p.companyDomain, Boolean(p.catchAll)])).toEqual([['ana', 'barclays.com', true], ['ben', 'acme.com', false]])
      expect(funnel(log)).toMatchObject({ domainsCheckedAhead: 2, domainsNotChecked: 0, hiddenUnverifiable: 1, shown: 1, prospectCredits: 1 })
      // Kept for the Reveal that follows, which doesn't test the domain again.
      expect(emailDomains['barclays.com']).toMatchObject({ catch_all: true })
      expect(emailDomains['acme.com']).toMatchObject({ catch_all: false, accepts_mail: true })
    } finally {
      log.mockRestore()
    }
  })

  it("hides people at a domain whose mail server won't answer the test, until it's due another try", async () => {
    silentDomains = new Set(['barclays.com'])
    searchPage = pageOf(hit('ana'), hit('ben'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(res.items.map((p) => [p.firstName, Boolean(p.noAnswer)])).toEqual([['ana', true], ['ben', false]])
      expect(funnel(log)).toMatchObject({ mailServerSilent: 1, hiddenUnverifiable: 1, shown: 1, prospectCredits: 1 })
      // Not asked again by the next search: the same answer stands for a day.
      const before = JSON.stringify(emailDomains['barclays.com'])
      await searchPeople({ titles: ['Business Analyst'], fromStart: true })
      expect(JSON.stringify(emailDomains['barclays.com'])).toBe(before)
    } finally {
      log.mockRestore()
    }
  })

  it('logs what the search was for and what came of it, never who, and marks each person with the search', async () => {
    searchLog.length = 0
    catchAllDomains = new Set(['barclays.com'])
    searchPage = pageOf(hit('ana'), hit('ben'), hit('dan'))
    const res = await searchPeople({ titles: ['Business Analyst'], country: 'United Kingdom', industries: ['Banking'], keyword: 'treasury' })
    expect(searchLog).toHaveLength(1)
    const [entry] = searchLog
    expect(entry.filters).toEqual({ titles: ['Business Analyst'], seniorities: [], industries: ['Banking'], sizes: [], country: 'United Kingdom', company: null, keyword: true, page: 'first' })
    expect(entry.counts).toMatchObject({ hits: 3, shown: 1, hiddenUnverifiable: 2, boughtNoJob: 1, profilesBought: 3 })
    expect(entry.lookups).toEqual({})
    expect(entry.ms).toBeGreaterThanOrEqual(0)
    // Nobody's name, profile or employer.
    expect(JSON.stringify(entry)).not.toMatch(/\bana\b|\bben\b|Smith|linkedin|barclays|acme/i)
    // Each person carries the search's id, so a Reveal can count against it.
    expect(new Set(res.items.map((p) => p.searchId))).toEqual(new Set([entry.id]))
    // And the month's counts have what the yield is worked out from.
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ searchHits: 3, searchShown: 1, prospects: 1, searchNoJob: 1, searchDeadDomain: 1, searchNoSite: 0 })
  })

  it('tests nothing where such people are shown anyway', async () => {
    prospectingSettings = { hide_unverifiable: false }
    catchAllDomains = new Set(['barclays.com'])
    searchPage = pageOf(hit('ana'))
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.items.map((p) => [p.firstName, p.companyDomain, Boolean(p.catchAll)])).toEqual([['ana', 'barclays.com', false]])
    expect(emailDomains).toEqual({})
  })
})

describe('searchPeople in a workspace run by its host', () => {
  it('keeps only the notes the user can act on, not how the page was put together', async () => {
    process.env.PROSPECTING_MANAGED = 'on'
    try {
      searchPage = { ...pageOf(hit('dan'), hit('ana')), warnings: ['Only the first 5 job titles were searched.'], details: ['1 person was hidden.'] }
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(res.warnings).toEqual(['Only the first 5 job titles were searched.', allFound(1)])
    } finally {
      delete process.env.PROSPECTING_MANAGED
    }
    const res = await searchPeople({ titles: ['Business Analyst'] })
    expect(res.warnings).toEqual([
      'Only the first 5 job titles were searched.',
      allFound(1),
      '1 person was hidden.',
      '1 profile has no current job listed, so there is no company to find an email at.',
    ])
  })
})

describe("searchPeople with the host's shared database", () => {
  const ENV = { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme' }
  const url = (handle: string) => `https://www.linkedin.com/in/${handle}`
  /** A host holding these people: handle → what it knows. */
  function hosted(contributing: boolean, held: Record<string, { company: string; companyRef: string | null; verifiedAt?: string; title?: string }>) {
    Object.assign(process.env, ENV)
    ;(globalThis as any).__hostRules = { rules: {}, pool: { canJoin: true, search: true, contributing, byDefault: false, termsVersion: '1', termsUrl: null } }
    const asked: string[][] = []
    vi.stubGlobal('fetch', async (target: string, init: RequestInit) => {
      if (!String(target).endsWith('/v1/pool/known')) return Response.json({})
      const profiles: string[] = JSON.parse(String(init.body)).profiles
      asked.push(profiles)
      return Response.json({
        people: Object.entries(held)
          .filter(([handle]) => profiles.includes(profileHash(url(handle))!))
          .map(([handle, k]) => ({
            profile: profileHash(url(handle)), handle: `handle-${handle}`, title: k.title ?? 'Head of Analysis', seniority: 'head', company: k.company, companyRef: k.companyRef,
            companyDomain: 'barclays.com', country: 'United Kingdom', verifiedAt: k.verifiedAt ?? new Date().toISOString(),
          })),
      })
    })
    return asked
  }
  const unhost = () => {
    for (const k of Object.keys(ENV)) delete process.env[k]
    delete (globalThis as any).__hostRules
    vi.unstubAllGlobals()
  }

  it("takes someone it holds from it, with no profile bought, and looks everyone else up", async () => {
    const asked = hosted(true, { ana: { company: 'Barclays', companyRef: '42' } })
    try {
      searchPage = pageOf(hit('ana'), hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(asked).toHaveLength(1)
      expect(getPerson.mock.calls.map((c) => c[0])).toEqual([url('ben')])
      expect(res.items.map((p) => [p.firstName, p.title, p.company, p.companyRef, p.shared, p.profileChecked])).toEqual([
        ['ana', 'Head of Analysis', 'Barclays', '42', 'handle-ana', true],
        ['ben', 'Business Analyst', 'Acme', '7', undefined, true],
      ])
      expect(res.refined).toEqual([url('ben'), url('ana')])
      // A credit for each person shown, wherever their details came from.
      expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ sharedPeople: 1, searchProfiles: 1, prospectCredits: 2 })
    } finally {
      unhost()
    }
  })

  it("charges a copy that doesn't contribute a credit for the person shown, like anyone else", async () => {
    hosted(false, { ana: { company: 'Barclays', companyRef: '42' } })
    try {
      searchPage = pageOf(hit('ana'))
      await searchPeople({ titles: ['Business Analyst'] })
      expect(getPerson).not.toHaveBeenCalled()
      expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ sharedPeople: 1, prospectCredits: 1 })
    } finally {
      unhost()
    }
  })

  describe('where the host’s profile lookups are free', () => {
    const free = () => {
      hosted(true, {})
      ;(globalThis as any).__hostRules.profileLookupsFree = true
    }
    const barclays = { items: [{ ref: '42', name: 'Barclays', domain: 'barclays.com', industry: 'Banking', headcount: 30, companyType: null, country: 'United Kingdom', linkedinUrl: null, source: 'socialfetch' as const }], nextCursor: null, reportedTotal: null, warnings: [] }

    it('looks everyone up in a companies-first search, and keeps someone working elsewhere when that fits the filters', async () => {
      free()
      try {
        employers = { '7': { name: 'Acme', domain: 'acme.com', industry: 'Banking', headcount: 30 } }
        companyPage = barclays
        // Eve's headline names Barclays, which would have been taken without a lookup.
        searchPage = pageOf({ ...hit('eve', 'Analyst at Barclays UK'), company: 'Barclays UK' }, hit('ana'), hit('ben'))
        const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
        expect(getPerson).toHaveBeenCalledTimes(3)
        // Ben works at Acme, not Barclays: a bank of 11-50 too, so he's kept, at Acme.
        expect(res.items.map((p) => [p.firstName, p.company, p.companyDomain])).toEqual([
          // Her profile didn't say, but the name is the company searched inside, so that's taken as her employer.
          ['eve', 'Barclays UK', 'barclays.com'],
          ['ana', 'Barclays', 'barclays.com'],
          ['ben', 'Acme', 'acme.com'],
        ])
        expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 3, prospectCredits: 3 })
      } finally {
        unhost()
      }
    })

    it('reads the profile of anyone a web search result places at one of the companies, and leaves out one placed at another', async () => {
      free()
      try {
        employers = {}
        companyPage = barclays
        const web = (p: PersonResult): PersonResult => ({ ...p, source: 'web' })
        // Eve's and Fay's results name Barclays, Hal's no one: their profiles are read for where they work now
        // (Google's can be a job they've left). Gus's names another employer, so he's left out unread.
        profiles.eve = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: '42' }
        profiles.fay = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: '42' }
        profiles.hal = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: '42' }
        searchPage = pageOf(
          web({ ...hit('eve', 'Analyst'), company: 'Barclays', companyRef: '42' }),
          web({ ...hit('fay', 'Analyst'), company: 'Barclays UK' }),
          web({ ...hit('gus', 'Analyst'), company: 'Lloyds' }),
          web(hit('hal', 'Analyst')),
        )
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
        const funnel = JSON.parse(String(log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('Search funnel'))).split('Search funnel ')[1])
        log.mockRestore()
        expect(getPerson.mock.calls.map((c) => c[0]).sort()).toEqual(['eve', 'fay', 'hal'].map((h) => `https://www.linkedin.com/in/${h}`))
        expect(res.items.map((p) => [p.firstName, p.company, p.companyRef]).sort()).toEqual([
          ['eve', 'Barclays', '42'],
          ['fay', 'Barclays', '42'],
          ['hal', 'Barclays', '42'],
        ])
        expect(funnel).toMatchObject({ profilesBought: 3, headlineOtherEmployer: 1 })
      } finally {
        for (const h of ['eve', 'fay', 'hal']) delete profiles[h]
        unhost()
      }
    })

    it("leaves out someone at another company of the same name, by its LinkedIn page", async () => {
      free()
      try {
        employers = {}
        companyPage = barclays
        const web = (p: PersonResult): PersonResult => ({ ...p, source: 'web', company: 'Barclays' })
        // All three profiles say Barclays. Eve's links another company's page (a same-named firm), Fay's the
        // searched one's, and Hal's none, which can't say she's elsewhere.
        profiles.eve = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: 'barclays-design-studio', companySlug: 'barclays-design-studio' }
        profiles.fay = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: 'barclays', companySlug: 'barclays' }
        profiles.hal = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: null }
        searchPage = pageOf(web(hit('eve', 'Analyst')), web(hit('fay', 'Analyst')), web(hit('hal', 'Analyst')))
        const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
        expect(res.items.map((p) => p.firstName).sort()).toEqual(['fay', 'hal'])
      } finally {
        for (const h of ['eve', 'fay', 'hal']) delete profiles[h]
        unhost()
      }
    })

    it('leaves out a web search result naming no employer whose profile shows no current job either', async () => {
      free()
      try {
        employers = {}
        companyPage = barclays
        // Dan's result names no employer and his profile no current job: nothing says he works at Barclays.
        profiles.hal = { title: 'Analyst', seniority: null, company: 'Barclays', companyRef: '42' }
        searchPage = pageOf({ ...hit('dan', 'Analyst'), source: 'web' }, { ...hit('hal', 'Analyst'), source: 'web' })
        const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
        expect(res.items.map((p) => [p.firstName, p.companyRef])).toEqual([['hal', '42']])
      } finally {
        delete profiles.hal
        unhost()
      }
    })

    it("in a search by title, reads each profile for the employer they're at now, whatever the web search result says", async () => {
      free()
      try {
        employers = {}
        profiles.eve = { title: 'Business Analyst', seniority: null, company: 'Initrode', companyRef: '9' }
        profiles.hal = { title: 'Business Analyst', seniority: null, company: 'Acme', companyRef: '7' }
        searchPage = pageOf({ ...hit('eve'), company: 'Initech', source: 'web' }, { ...hit('hal'), source: 'web' })
        const res = await searchPeople({ titles: ['Business Analyst'] })
        expect(getPerson.mock.calls.map((c) => c[0]).sort()).toEqual(['https://www.linkedin.com/in/eve', 'https://www.linkedin.com/in/hal'])
        // Eve's result had her at Initech, a job she's since left.
        expect(res.items.map((p) => [p.firstName, p.company]).sort()).toEqual([
          ['eve', 'Initrode'],
          ['hal', 'Acme'],
        ])
      } finally {
        delete profiles.eve
        delete profiles.hal
        unhost()
      }
    })

    it("keeps searching when few of the people looked up are kept, as there are no credits to save by stopping", async () => {
      free()
      try {
        // Page after page of twelve people found at Initech whose profiles all say they're at Acme now.
        let page = 0
        searchPeopleMock.mockClear()
        searchPeopleMock.mockImplementation(async () => {
          const n = page++
          for (let i = 0; i < 12; i++) profiles[`q${n}x${i}`] = profiles.ben
          return { ...pageOf(...Array.from({ length: 12 }, (_, i) => hit(`q${n}x${i}`))), nextCursor: `page-${n + 1}` }
        })
        getPerson.mockClear()
        const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'initech', name: 'Initech' } })
        // Where lookups are paid for this stops after the first page (the test above); here it carries on
        // until it has read three pages' worth of profiles (75 for a page of 25), and stops soon after.
        expect(searchPeopleMock.mock.calls.length).toBeGreaterThanOrEqual(7)
        expect(getPerson.mock.calls.length).toBeGreaterThanOrEqual(75)
        expect(getPerson.mock.calls.length).toBeLessThanOrEqual(75 + 24)
        expect(res.items).toEqual([])
        expect(res.warnings.join(' ')).not.toMatch(/to save credits/)
        expect(res.nextCursor).toBeTruthy()
      } finally {
        for (const key of Object.keys(profiles)) if (/^q\d+x/.test(key)) delete profiles[key]
        searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
        unhost()
      }
    })

    it('uses a search page it started ahead and paid for, rather than stopping without it', async () => {
      // Every search finds twelve people. The page reaches its most profiles read (75 for a page of
      // 25) with the next search already started, which it then uses: Load more won't pay for it again.
      free()
      let n = 0
      searchPeopleMock.mockClear()
      searchPeopleMock.mockImplementation(async () => {
        const i = n++
        for (let j = 0; j < 12; j++) profiles[`pf${i}x${j}`] = profiles.ben
        return { ...pageOf(...Array.from({ length: 12 }, (_, j) => hit(`pf${i}x${j}`))), nextCursor: `page-${i + 1}`, requests: 1 }
      })
      try {
        const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'initech', name: 'Initech' } })
        const calls = searchPeopleMock.mock.calls.length
        // Initech's people all work at Acme now, so nobody is kept: with lookups free the page searches until its limits.
        expect(res.items).toEqual([])
        // The last search it ran is the one it carries on from: none was started and dropped.
        expect(res.nextCursor).toBe(`page-${calls}`)
      } finally {
        for (const key of Object.keys(profiles)) if (/^pf\d+x/.test(key)) delete profiles[key]
        searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
        unhost()
      }
    })

    it("places someone whose profile doesn't link their employer at the page its name would have, and leaves them out when there's none", async () => {
      free()
      try {
        // Cat Consulting has a page, which her profile didn't link.
        employers = { 'cat-consulting': { ref: '77', name: 'Cat Consulting Ltd', domain: 'catconsulting.co.uk' } }
        profiles.eve = { title: 'Analyst', seniority: null, company: 'Nowhere Much', companyRef: null }
        searchPage = pageOf(hit('cat'), hit('eve'))
        const res = await searchPeople({ titles: ['Business Analyst'] })
        expect(res.items.map((p) => [p.firstName, p.companyRef, p.companyDomain, p.noCompany ?? false])).toEqual([
          ['cat', '77', 'catconsulting.co.uk', false],
          ['eve', null, null, true],
        ])
        expect(getCompanyMock.mock.calls.map((c) => [c[0], (c as unknown[])[2]])).toEqual([
          ['cat-consulting', { pageOnly: true }],
          ['nowhere-much', { pageOnly: true }],
        ])
        expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 1 })
      } finally {
        delete profiles.eve
        unhost()
      }
    })

    it("reads a company's page for its website before showing its people, and hides them where there's none to be found", async () => {
      free()
      const { CompanyUnconfirmed } = await import('./types')
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        // Three companies nothing is known about yet: a website on its page, none there, and a page that can't be read.
        employers = { '61': { name: 'Sited', domain: 'sited.example' }, '62': { name: 'Unsited', domain: null } }
        getCompanyMock.mockImplementation(async (ref: string) => {
          if (ref === '63') throw new CompanyUnconfirmed()
          return employers[ref] ? ({ ref, name: '', domain: null, industry: null, headcount: null, companyType: null, country: null, linkedinUrl: null, source: 'socialfetch', ...employers[ref] } as CompanyResult) : null
        })
        profiles.eve = { title: 'Analyst', seniority: null, company: 'Sited', companyRef: '61' }
        profiles.fay = { title: 'Analyst', seniority: null, company: 'Unsited', companyRef: '62' }
        profiles.gil = { title: 'Analyst', seniority: null, company: 'Unread', companyRef: '63' }
        searchPage = pageOf(hit('eve'), hit('fay'), hit('gil'))
        const res = await searchPeople({ titles: ['Business Analyst'] })
        expect(res.items.map((p) => [p.firstName, p.companyDomain, p.noCompany ?? false])).toEqual([
          ['eve', 'sited.example', false],
          ['fay', null, true],
          // Nothing learned about it: shown, and its page is read when someone asks for the email.
          ['gil', null, false],
        ])
        const funnel = JSON.parse(String(log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('Search funnel'))).split('Search funnel ')[1])
        expect(funnel).toMatchObject({ companyPagesRead: 2, noWebsite: 1, hiddenUnverifiable: 1, shown: 2, prospectCredits: 2 })
        // The website found is tested like any other before its people are shown.
        expect(emailDomains['sited.example']).toMatchObject({ accepts_mail: true, catch_all: false })
      } finally {
        log.mockRestore()
        getCompanyMock.mockReset()
        getCompanyMock.mockImplementation(async (ref: string) =>
          employers[ref] ? ({ ref, name: '', domain: null, industry: null, headcount: null, companyType: null, country: null, linkedinUrl: null, source: 'socialfetch', ...employers[ref] } as CompanyResult) : null,
        )
        delete profiles.eve
        delete profiles.fay
        delete profiles.gil
        unhost()
      }
    })

    it("gives someone whose employer has no LinkedIn page the website a web search finds for it, where the host offers one", async () => {
      free()
      ;(globalThis as any).__hostRules.webSearch = true
      const searched: string[] = []
      vi.stubGlobal('fetch', async (target: string, init: RequestInit) => {
        if (!String(target).endsWith('/v1/web-search')) return Response.json({})
        const { query, country } = JSON.parse(String(init.body))
        searched.push(`${query}, from ${country}`)
        return Response.json({ results: query.includes('Cat Consulting') ? [{ url: 'https://uk.linkedin.com/company/x', title: '', description: '' }, { url: 'https://www.catconsulting.co.uk/', title: 'Cat Consulting', description: '' }] : [] })
      })
      try {
        profiles.eve = { title: 'Analyst', seniority: null, company: 'Nowhere Much', companyRef: null }
        profiles.fay = { title: 'Analyst', seniority: null, company: 'Self-employed', companyRef: null }
        profiles.gus = { title: 'Analyst', seniority: null, company: 'food industry', companyRef: null }
        searchPage = pageOf(hit('cat'), hit('eve'), hit('fay'), hit('gus'))
        const res = await searchPeople({ titles: ['Business Analyst'] })
        expect(res.items.map((p) => [p.firstName, p.companyRef, p.companyDomain, p.noCompany ?? false])).toEqual([
          ['cat', null, 'catconsulting.co.uk', false],
          ['eve', null, null, true],
          ['fay', null, null, true],
          ['gus', null, null, true],
        ])
        // The employer's name and country only; never for what isn't a company.
        expect(searched.sort()).toEqual(['Cat Consulting, from United Kingdom', 'Nowhere Much, from United Kingdom'])
        expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 1 })
      } finally {
        delete profiles.eve
        delete profiles.fay
        delete profiles.gus
        unhost()
      }
    })

    it('leaves out someone whose real employer doesn’t fit', async () => {
      free()
      try {
        employers = { '7': { name: 'Acme', domain: 'acme.com', industry: 'Retail', headcount: 30 } }
        companyPage = barclays
        searchPage = pageOf(hit('ana'), hit('ben'))
        const res = await searchPeople({ titles: ['Analyst'], companySizes: ['11-50'], industries: ['Banking'] })
        expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
        expect(getCompanyMock).toHaveBeenCalledWith('7', null)
      } finally {
        unhost()
      }
    })
  })

  it("looks someone up after all when they may have moved on: another employer in their headline, or an old record", async () => {
    hosted(true, { ana: { company: 'Lloyds', companyRef: '99' }, ben: { company: 'Acme', companyRef: '7', verifiedAt: new Date(Date.now() - 200 * 86_400_000).toISOString() } })
    try {
      searchPage = pageOf({ ...hit('ana'), company: 'Barclays' }, hit('ben'))
      const res = await searchPeople({ titles: ['Business Analyst'] })
      expect(getPerson).toHaveBeenCalledTimes(2)
      expect(res.items.every((p) => !p.shared)).toBe(true)
    } finally {
      unhost()
    }
  })

  it('still leaves out a contact, and still searches when the host is down', async () => {
    hosted(true, { ana: { company: 'Barclays', companyRef: '42' } })
    try {
      contacts = [{ email: 'ana.smith@barclays.com', first_name: 'ana', last_name: 'Smith', job_title: 'x', company: 'Barclays' }]
      searchPage = pageOf(hit('ana'))
      expect((await searchPeople({ titles: ['Business Analyst'] })).items).toEqual([])

      contacts = []
      vi.stubGlobal('fetch', async () => Promise.reject(new Error('down')))
      const res = await searchPeople({ titles: ['Business Analyst'], fromStart: true })
      expect(res.items.map((p) => [p.firstName, p.shared])).toEqual([['ana', undefined]])
      expect(getPerson).toHaveBeenCalledTimes(1)
    } finally {
      unhost()
    }
  })
})

describe('searchPeople carries on where the last search stopped', () => {
  const cursorArg = () => (searchPeopleMock.mock.calls.at(-1) as unknown[])[1] as { cursor?: string }

  it('starts the same search again from where the last one stopped, and says so', async () => {
    searchPage = { ...pageOf(hit('ana')), nextCursor: 'after-ana' }
    const first = await searchPeople({ titles: ['Business Analyst'], count: 1 })
    expect(first.resumed).toBe(false)
    expect(cursorArg().cursor).toBeUndefined()

    searchPage = { ...pageOf(hit('ben')), nextCursor: 'after-ben' }
    // Same filters, titles in another case and order of options: the same search.
    const again = await searchPeople({ titles: ['business analyst '], count: 1 })
    expect(cursorArg().cursor).toBe('after-ana')
    expect(again.resumed).toBe(true)
    expect(again.items.map((p) => p.firstName)).toEqual(['ben'])
  })

  it('starts at the top when asked, and for different filters', async () => {
    searchPage = { ...pageOf(hit('ana')), nextCursor: 'after-ana' }
    await searchPeople({ titles: ['Business Analyst'], count: 1 })
    await searchPeople({ titles: ['Business Analyst'], count: 1, fromStart: true })
    expect(cursorArg().cursor).toBeUndefined()
    await searchPeople({ titles: ['Business Analyst'], country: 'United Kingdom', count: 1 })
    expect(cursorArg().cursor).toBeUndefined()
  })

  it('goes back to the top once the results run out', async () => {
    searchPage = { ...pageOf(hit('ana')), nextCursor: 'after-ana' }
    await searchPeople({ titles: ['Business Analyst'], count: 1 })
    searchPage = pageOf(hit('ben')) // the last page
    await searchPeople({ titles: ['Business Analyst'], count: 1 })
    await searchPeople({ titles: ['Business Analyst'], count: 1 })
    expect(cursorArg().cursor).toBeUndefined()
  })

  it('keeps searching past pages of people it skips for free, within what a page normally costs', async () => {
    // Five pages of people already in contacts, then someone new.
    contacts = [{ email: 'ana.x@barclays.com', job_title: 'Head of Analytics', company: 'Barclays' }]
    disclosures = [{ event: 'saved', profile_hash: profileHash('https://www.linkedin.com/in/ana'), contact_hash: emailHash('ana.x@barclays.com') }]
    for (let i = 0; i < 5; i++) {
      searchPeopleMock.mockImplementationOnce(async () => ({ ...pageOf(hit('ana')), nextCursor: `p${i + 1}` }))
    }
    searchPeopleMock.mockImplementationOnce(async () => pageOf(hit('ben')))
    const res = await searchPeople({ titles: ['Business Analyst'], count: 1 })
    expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
    expect(searchPeopleMock.mock.calls.length).toBeGreaterThanOrEqual(6)
  })
})

describe('searchPeople stops early when its filters throw away nearly everyone paid for', () => {
  it('stops after the first page when most people turn out to work elsewhere, and says why', async () => {
    // Twelve people found at Initech whose profiles all say they're at Acme now.
    for (let i = 0; i < 12; i++) profiles[`p${i}`] = profiles.ben
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation(async () => ({
      ...pageOf(...Array.from({ length: 12 }, (_, i) => hit(`p${i}`))),
      nextCursor: 'more',
    }))
    const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: 'initech', name: 'Initech' } })
    // The next page was started early (its people are held for Load more), but no profile there was paid for.
    expect(searchPeopleMock).toHaveBeenCalledTimes(2)
    expect(getPerson).toHaveBeenCalledTimes(12)
    expect(res.items).toEqual([])
    expect(res.warnings).toContain(
      'Working somewhere other than Initech left out 12 of the 12 people whose profiles were checked, so no more pages were searched, to save credits. Try other job titles. Load more carries on if you want to keep looking.',
    )
    expect(res.nextCursor).toBe('more')
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })

  it('keeps topping up when enough of the people paid for are kept', async () => {
    for (let i = 0; i < 12; i++) profiles[`p${i}`] = profiles.ben
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation(async () => ({ ...pageOf(...Array.from({ length: 12 }, (_, i) => hit(`p${i}`))), nextCursor: 'more' }))
    const res = await searchPeople({ titles: ['Business Analyst'], company: { ref: '7', name: 'Acme' } })
    expect(res.warnings.join(' ')).not.toContain('no more pages were searched')
    searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
  })
})

describe('searchPeople with a company size finds companies first', () => {
  const org = (ref: string, name: string, country: string | null) => ({
    ref, name, domain: `${name.toLowerCase()}.example`, industry: 'Banking', headcount: 30, companyType: null, country, linkedinUrl: null, source: 'socialfetch',
  })

  it('needs an industry or keyword to find the companies', async () => {
    await expect(searchPeople({ titles: ['Founder'], companySizes: ['11-50'] })).rejects.toThrow(
      'Company size needs an industry or keyword, to find companies of that size first.',
    )
  })

  it('searches companies of that size in the chosen industry, then people inside them, without sizing anyone', async () => {
    searchCompaniesMock.mockClear()
    searchPeopleMock.mockClear()
    getPerson.mockClear()
    // Barclays (ref 42) is in the UK; Globex isn't, so it isn't searched.
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom'), org('77', 'Globex', 'United States'), org('7', 'Acme', null)], nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf(hit('ana'), hit('cat'))
    const res = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'], country: 'United Kingdom' })

    expect((searchCompaniesMock.mock.calls[0] as unknown[])[0]).toMatchObject({ keyword: 'Banking', industry: 'Banking', headcount: ['11-50'], country: 'United Kingdom' })
    const asked = (searchPeopleMock.mock.calls.at(-1) as unknown[])[1] as Record<string, unknown>
    expect(asked).toMatchObject({ titles: ['Founder'], companyRefs: ['42', '7'], country: 'United Kingdom' })
    // The company's industry and keyword found the companies; they don't narrow the people.
    expect(asked.industries).toBeUndefined()
    expect(asked.keyword).toBeUndefined()
    // Ana works at Barclays (42), one of them. Cat's profile shows a company that isn't: left out.
    expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    expect(res.nextCursor).toBeNull()
  })

  it("leaves out companies where nothing can be verified before searching people there, from what's known and a check of their mail server", async () => {
    const now = new Date().toISOString()
    // Acme is known to accept every address; Globex turns out to on a check. Initech's search hit has no
    // website, as most of SocialFetch's don't, which says nothing about its mail: it's searched.
    emailDomains = { 'acme.example': { catch_all: true, catch_all_checked_at: now, accepts_mail: true } }
    catchAllDomains = new Set(['globex.example'])
    companyPage = {
      items: [org('42', 'Barclays', 'United Kingdom'), org('7', 'Acme', null), org('77', 'Globex', null), { ...org('88', 'Initech', null), domain: null }],
      nextCursor: null, reportedTotal: null, warnings: [],
    }
    searchPage = pageOf(hit('ana'))
    searchPeopleMock.mockClear()
    const res = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'] })
    expect(((searchPeopleMock.mock.calls.at(-1) as unknown[])[1] as { companyRefs: string[] }).companyRefs).toEqual(['42', '88'])
    expect(res.warnings).toContain(
      'Left out 2 companies whose mail servers accept every address or take no email, where no email can be verified, before searching for people there.',
    )
    // Kept for the lookups that follow.
    expect(emailDomains['globex.example'].catch_all).toBe(true)
    // Counted, for the admin portal's search yield.
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ searchOrgRequests: 1, searchCompaniesFound: 4, searchCompaniesUnverifiable: 2, searchCompaniesNoDomain: 1 }),
    )
  })

  it('says when every company matching the filters has been searched, and how many there are', async () => {
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom')], nextCursor: null, reportedTotal: 60, warnings: [] }
    searchPage = pageOf({ ...hit('ana'), company: 'Barclays' })
    const res = await searchPeople({ titles: ['Founder'], companySizes: ['1-10', '11-50'], industries: ['Banking'], country: 'United Kingdom' })
    expect(res.warnings.join(' ')).toContain(
      "That's everyone at these companies: 1 of the 25 asked for. 60 companies match (Banking, 1-10, 11-50 staff, United Kingdom) in the data, and all of them have now been searched.",
    )
  })

  it("doesn't pay for the profile of someone whose headline names another employer", async () => {
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom'), org('7', 'Acme', null)], nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf({ ...hit('ana'), company: 'Barclays' }, { ...hit('ben'), company: 'Globex Corp' }, hit('cat'))
    const res = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'] })
    // Ana's headline names Barclays (no lookup), Ben's another company (left out), Cat's none (looked up).
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/cat'])
    expect(res.items.map((p) => p.firstName)).not.toContain('ben')
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchSkippedOtherEmployer: 1 }))
    expect(res.warnings.join(' ')).toMatch(/1 person was left out because their headline names an employer that isn't one of these companies/)
  })

  it('searches them all while unverifiable people are shown', async () => {
    prospectingSettings = { hide_unverifiable: false }
    emailDomains = { 'acme.example': { catch_all: true, catch_all_checked_at: new Date().toISOString(), accepts_mail: true } }
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom'), org('7', 'Acme', null)], nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf(hit('ana'))
    searchPeopleMock.mockClear()
    await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'] })
    expect(((searchPeopleMock.mock.calls.at(-1) as unknown[])[1] as { companyRefs: string[] }).companyRefs).toEqual(['42', '7'])
  })

  it('searches a batch again one company at a time when most of its people would need a profile lookup', async () => {
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom'), org('7', 'Acme', null), org('88', 'Initech', null)], nextCursor: null, reportedTotal: null, warnings: [] }
    // Together, nobody's headline says which company: five lookups, against three single-company searches.
    const together = pageOf(hit('p1'), hit('p2'), hit('p3'), hit('p4'), hit('p5'))
    const alone: Record<string, PersonResult[]> = { '42': [hit('p1'), hit('p2')], '7': [hit('p3'), hit('p4')], '88': [hit('p5')] }
    searchPeopleMock.mockClear()
    searchPeopleMock.mockImplementation((async (company: { ref: string } | null) => (company ? pageOf(...alone[company.ref]) : structuredClone(together))) as any)
    try {
      const res = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'] })
      expect(getPerson).not.toHaveBeenCalled()
      expect(searchPeopleMock.mock.calls.map((c) => ((c as unknown[])[0] as { ref: string } | null)?.ref ?? 'together')).toEqual(['together', '42', '7', '88'])
      expect(res.items.map((p) => [p.firstName, p.companyRef, p.companyDomain])).toEqual([
        ['p1', '42', 'barclays.com'],
        ['p2', '42', 'barclays.com'],
        ['p3', '7', 'acme.com'],
        ['p4', '7', 'acme.com'],
        ['p5', '88', null],
      ])
      expect(res.warnings.join(' ')).toContain('Searched 3 companies one at a time')
      // Counted once each, as people found without a lookup.
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ searchProfiles: 0, searchNoLookup: 5, prospects: 5 }))
    } finally {
      searchPeopleMock.mockImplementation(async () => structuredClone(searchPage))
    }
  })

  it('keeps a batch together when fewer of its people need a lookup than single searches would cost', async () => {
    companyPage = { items: [org('42', 'Barclays', 'United Kingdom'), org('7', 'Acme', null), org('88', 'Initech', null)], nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf({ ...hit('ana'), company: 'Barclays' }, hit('cat'), hit('ben'))
    searchPeopleMock.mockClear()
    await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], industries: ['Banking'] })
    expect(searchPeopleMock).toHaveBeenCalledTimes(1)
    expect(getPerson.mock.calls.map((c) => c[0])).toEqual(['https://www.linkedin.com/in/cat', 'https://www.linkedin.com/in/ben'])
  })

  it('carries on with the next companies on Load more', async () => {
    const many = Array.from({ length: 25 }, (_, i) => org(String(1000 + i), `Co${i}`, 'United Kingdom'))
    companyPage = { items: many, nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf()
    searchPeopleMock.mockClear()
    const first = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], keyword: 'fintech', country: 'United Kingdom', count: 25 })
    expect(((searchPeopleMock.mock.calls[0] as unknown[])[1] as { companyRefs: string[] }).companyRefs).toHaveLength(20)
    // The first twenty had nobody; the page tops up with the other five.
    const refs = searchPeopleMock.mock.calls.map((c) => ((c as unknown[])[1] as { companyRefs: string[] }).companyRefs)
    expect(refs[1]).toEqual(['1020', '1021', '1022', '1023', '1024'])
    expect(first.nextCursor).toBeNull()
  })

  it('searches a batch of tiny companies once with no title, and one with a bigger company a title at a time', async () => {
    const tiny = Array.from({ length: 4 }, (_, i) => org(String(5000 + i), `Tiny${i}`, 'United Kingdom'))
    prospectCompanies = tiny.map((c) => ({ ref: c.ref, name: c.name, domain: null, headcount: 6 }))
    companyPage = { items: tiny, nextCursor: null, reportedTotal: null, warnings: [] }
    searchPage = pageOf()
    try {
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Founder', 'Owner', 'CEO'], companySizes: ['1-10'], keyword: 'fintech', fromStart: true })
      // One request asked for what the page needs (25), not a third of it per title.
      expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ noTitle: true, count: 25 })
      // One of 40 staff in the batch: a request a title, as before.
      prospectCompanies = [...prospectCompanies.slice(1), { ref: '5000', name: 'Tiny0', domain: null, headcount: 40 }]
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Founder', 'Owner', 'CEO'], companySizes: ['1-10'], keyword: 'fintech', fromStart: true })
      expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ noTitle: false })
      // With a single title there's nothing to save.
      prospectCompanies = tiny.map((c) => ({ ref: c.ref, name: c.name, domain: null, headcount: 6 }))
      searchPeopleMock.mockClear()
      await searchPeople({ titles: ['Founder'], companySizes: ['1-10'], keyword: 'fintech', fromStart: true })
      expect((searchPeopleMock.mock.calls[0] as unknown[])[1]).toMatchObject({ noTitle: false })
    } finally {
      prospectCompanies = []
    }
  })

  it('keeps the cursor of a search with companies waiting well inside what Load more accepts', async () => {
    // Long company names, a page of companies held and more to come: the most a cursor carries.
    searchCompaniesMock.mockImplementation(async () => ({
      items: Array.from({ length: 25 }, (_, i) => org(String(3_000_000_000 + Math.floor(Math.random() * 1e9) + i), `${'Very Long Company Name Holdings International '.repeat(2)}${i}`, 'United Kingdom')),
      nextCursor: 'org-more',
      reportedTotal: null,
      warnings: [],
    }) as any)
    try {
      searchPage = pageOf()
      const res = await searchPeople({ titles: ['Founder', 'Owner', 'CEO', 'Managing Director', 'President'], companySizes: ['1-10'], keyword: 'fintech', count: 25 })
      expect(res.nextCursor).toBeTruthy()
      // The search API takes cursors of up to 20,000 characters (functions/prospects.ts).
      expect(res.nextCursor!.length).toBeLessThan(10_000)
    } finally {
      searchCompaniesMock.mockImplementation(async () => structuredClone(companyPage))
    }
  })

  it('fills each batch to twenty companies from the next page of companies, instead of searching the few left over alone', async () => {
    // Pages of 15 companies: 20 per batch means the first batch takes 5 from the second page.
    let call = 0
    searchCompaniesMock.mockImplementation(async () => {
      const page = call++
      return {
        items: Array.from({ length: 15 }, (_, i) => org(String(2000 + page * 15 + i), `Co${page}-${i}`, 'United Kingdom')),
        nextCursor: page < 2 ? `org-${page + 1}` : null,
        reportedTotal: null,
        warnings: [],
      } as any
    })
    try {
      searchPage = pageOf()
      searchPeopleMock.mockClear()
      const res = await searchPeople({ titles: ['Founder'], companySizes: ['11-50'], keyword: 'fintech', country: 'United Kingdom', count: 25 })
      const refs = searchPeopleMock.mock.calls.map((c) => ((c as unknown[])[1] as { companyRefs: string[] }).companyRefs)
      // 45 companies: batches of 20, 20 and the last 5, never a batch of a few with more to come.
      expect(refs.map((r) => r.length)).toEqual([20, 20, 5])
      expect(new Set(refs.flat()).size).toBe(45)
      expect(res.nextCursor).toBeNull()
    } finally {
      searchCompaniesMock.mockImplementation(async () => structuredClone(companyPage))
    }
  })

})

describe('the verified people search, through the funnel', () => {
  const ENV = { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme', SOCIALFETCH_API_KEY: 'k', SOCIALFETCH_BASE_URL: 'https://host.test' }
  const person = (handle: string, website: string | null, over: Record<string, unknown> = {}) => ({
    profileUrl: `https://www.linkedin.com/in/${handle}`, name: `${handle} Jones`, title: 'Founder', titleVerified: true, country: 'US',
    company: { name: `${handle} Co`, slug: `${handle}-co`, url: null, industry: null, sizeBand: '2-10', employees: 5, website },
    ...over,
  })
  let asked: { method: string; body: any }[] = []
  function hostFinds(people: unknown[], pool: unknown = null) {
    Object.assign(process.env, ENV)
    ;(globalThis as any).__hostRules = { rules: {}, verifiedPeopleSearch: true, pool }
    asked = []
    vi.stubGlobal('fetch', async (target: URL | string, init?: RequestInit) => {
      const url = String(target)
      if (url.endsWith('/v1/pool/known')) {
        const hashes: string[] = JSON.parse(String(init?.body)).profiles
        return Response.json({ people: hashes.map((h) => ({ profile: h, handle: 'held', title: 'Founder', seniority: 'founder', company: 'held Co', companyRef: null, companyDomain: 'held.example', country: 'US', verifiedAt: new Date().toISOString() })) })
      }
      if (!url.includes('/v2/linkedin/people/searches')) return Response.json({})
      asked.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
      if (init?.method === 'POST') return Response.json({ id: 's1' })
      return Response.json({ status: 'done', found: people.length, next_cursor: null, people })
    })
  }
  beforeEach(() => {
    return () => {
      for (const k of Object.keys(ENV)) delete process.env[k]
      delete (globalThis as any).__hostRules
      vi.unstubAllGlobals()
    }
  })

  it('tests each company ahead, and marks people where nothing can be verified, charging only for the rest', async () => {
    catchAllDomains = new Set(['dead.example'])
    hostFinds([person('ana', 'https://dead.example'), person('ben', 'https://good.example')])
    const res = await searchPeople({ titles: ['Founder'], country: 'United States', count: 4, fromStart: true })
    expect(res.items.map((p) => [p.firstName, Boolean(p.catchAll)])).toEqual([['ana', true], ['ben', false]])
    expect(res.items[1].mailCheck).toBe('tested')
    // Their live profiles were read at the host: nothing is looked up again.
    expect(getPerson).not.toHaveBeenCalled()
    expect(asked[0].body.limit).toBe(16)
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 1, prospectCredits: 1, searchShown: 1, searchDeadDomain: 1 })
    expect(searchLog.at(-1).counts).toMatchObject({ hits: 2, shown: 1, hiddenUnverifiable: 1, domainsCheckedAhead: 2 })
  })

  it('waits for a company that takes two slow checks to show it accepts every address, rather than charge for someone there', async () => {
    catchAllDomains = new Set(['dead.example'])
    checkTakesMs = 30_000
    hostFinds([person('ana', 'https://dead.example')])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const search = searchPeople({ titles: ['Founder'], country: 'United States', count: 4, fromStart: true })
      await vi.advanceTimersByTimeAsync(200_000)
      const res = await search
      expect(res.items.map((p) => [p.firstName, Boolean(p.catchAll)])).toEqual([['ana', true]])
      expect(searchLog.at(-1).counts).toMatchObject({ shown: 0, hiddenUnverifiable: 1, domainsCheckedAhead: 1, domainsNotChecked: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves out opted-out people, existing contacts and hidden surnames before anyone is charged', async () => {
    suppressedHashes = new Set(hashesFor({ profileUrl: 'https://www.linkedin.com/in/opted' }).map((h) => h.hash))
    contacts = [{ email: 'cat@known.example', job_title: 'Founder', company: 'cat Co', first_name: 'cat', last_name: 'Jones' }]
    hostFinds([
      person('opted', 'https://opted.example'),
      person('cat', 'https://known.example'),
      person('dan', 'https://dan.example', { name: 'dan J.' }),
      person('eve', 'https://eve.example'),
    ])
    const res = await searchPeople({ titles: ['Founder'], country: 'United States', fromStart: true })
    expect(res.items.map((p) => p.firstName)).toEqual(['eve'])
    expect(res.details?.join(' ')).toMatch(/hides their surname/)
    expect(res.details?.join(' ')).toMatch(/already in your contacts/)
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospectCredits: 1 })
  })

  it('takes someone from the shared database, so their email can come from it', async () => {
    hostFinds([person('held', 'https://held.example')], { canJoin: true, search: true, contributing: true, byDefault: false, termsVersion: '1', termsUrl: null })
    const res = await searchPeople({ titles: ['Founder'], country: 'United States', fromStart: true })
    expect(res.items[0]).toMatchObject({ firstName: 'held', shared: 'held' })
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ sharedPeople: 1 })
  })

  it("doesn't show or charge for anyone a search with these filters just showed, unless started from the top", async () => {
    hostFinds([person('ana', 'https://ana.example')])
    const filters = { titles: ['Founder'], country: 'Canada' }
    expect((await searchPeople({ ...filters, fromStart: true })).items).toHaveLength(1)
    const again = await searchPeople(filters)
    expect(again.items).toEqual([])
    expect(again.resumed).toBe(true)
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 0, prospectCredits: 0 })
    expect((await searchPeople({ ...filters, fromStart: true })).items).toHaveLength(1)
  })

  it("asks about the country's cities a few at a time, and takes up where the last search stopped", async () => {
    hostFinds([])
    const filters = { titles: ['Founder'], country: 'United States' }
    const first = await searchPeople({ ...filters, fromStart: true })
    expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['New York']), placesOnly: false })
    expect(first.nextCursor).toBe('places:6')
    asked = []
    const next = await searchPeople(filters)
    expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['Boston']), placesOnly: true })
    expect(next).toMatchObject({ resumed: true, nextCursor: 'places:12' })
    asked = []
    await searchPeople({ ...filters, fromStart: true })
    expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['New York']), placesOnly: false })
  })

  it('asks about cities around the world for a search with no country, still leaving anyone anywhere to pass', async () => {
    hostFinds([])
    const first = await searchPeople({ titles: ['Head of Customer Insights'], fromStart: true })
    expect(asked[0].body).toMatchObject({ locations: [], places: expect.arrayContaining(['London', 'New York', 'Singapore']), placesOnly: false })
    expect(first.nextCursor).toBe('places:6')
  })

  it('works through more cities to fill its page while someone is watching, and remembers how far it got', async () => {
    hostFinds([person('ana', 'https://good.example')])
    const filters = { titles: ['Founder'], country: 'United States', count: 5 }
    const page = await searchPeople({ ...filters, fromStart: true }, { listening: () => true })
    const starts = asked.filter((a) => a.method === 'POST').map((a) => a.body)
    expect(starts.map((b) => [b.places[0], b.placesOnly])).toEqual([['New York', false], ['Boston', true], ['Houston', true]])
    expect(page).toMatchObject({ resumed: false, nextCursor: 'places:18' })
    expect(page.items).toHaveLength(1)
    expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ searches: 1, prospects: 1, prospectCredits: 1 })
    asked = []
    await searchPeople(filters, { listening: () => false })
    expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['Portland']), placesOnly: true })
  })

  it('lets a batch the time limit cut short finish for the next search with these filters, which shows who it found first', async () => {
    hostFinds([])
    let finished = false
    let starts = 0
    const polled: string[] = []
    vi.stubGlobal('fetch', async (target: URL | string, init?: RequestInit) => {
      const url = String(target)
      if (!url.includes('/v2/linkedin/people/searches')) return Response.json({})
      asked.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
      if (init?.method === 'POST') return Response.json({ id: `s${++starts}` })
      if (init?.method === 'DELETE') return Response.json({ deleted: true })
      polled.push(new URL(url).pathname.split('/').at(-1)!)
      if (!url.includes('/s1?')) return Response.json({ status: 'done', found: 0, next_cursor: null, people: [] })
      if (url.includes('cursor=0')) return Response.json({ status: 'running', found: 1, next_cursor: 1, people: [person('ana', 'https://ana.example')] })
      return Response.json(finished ? { status: 'done', found: 2, next_cursor: null, people: [person('ben', 'https://ben.example')] } : { status: 'running', found: 1, next_cursor: 1, people: [] })
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const filters = { titles: ['Founder'], country: 'United States', count: 5 }
      const first = searchPeople({ ...filters, fromStart: true })
      await vi.advanceTimersByTimeAsync(8 * 60_000)
      expect((await first).items.map((p) => p.firstName)).toEqual(['ana'])
      expect(searchLog.at(-1)).toMatchObject({ stop: 'time limit', counts: expect.objectContaining({ leftFinishing: 1 }) })
      expect(asked.some((a) => a.method === 'DELETE')).toBe(false)
      finished = true
      await vi.advanceTimersByTimeAsync(10_000)
      asked = []
      polled.length = 0
      const next = searchPeople(filters)
      await vi.advanceTimersByTimeAsync(200_000)
      const res = await next
      expect(res.items.map((p) => p.firstName)).toEqual(['ben'])
      // Nothing more was asked of the batch: the next cities were searched after who it found.
      expect(polled).toEqual(['s2'])
      expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['Boston']), placesOnly: true })
      expect(searchLog.at(-1).counts).toMatchObject({ heldOver: 1, hits: 1, shown: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes up the cities of a batch that failed next time', async () => {
    hostFinds([person('ana', 'https://good.example')])
    const hosted = fetch
    let starts = 0
    vi.stubGlobal('fetch', async (target: URL | string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(target).includes('/v2/linkedin/people/searches') && ++starts === 2) return new Response('{}', { status: 429 })
      return hosted(target, init)
    })
    const filters = { titles: ['Founder'], country: 'United States', count: 5 }
    const page = await searchPeople({ ...filters, fromStart: true }, { listening: () => true })
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).toBe('places:6')
    asked = []
    await searchPeople(filters, { listening: () => false })
    expect(asked[0].body).toMatchObject({ places: expect.arrayContaining(['Boston']), placesOnly: true })
  })

  describe('the Signals filter, which the host can\'t search by', () => {
    const hiring = { kind: 'hiring', label: 'Hiring · 4 open roles', source: 'web' }
    const funding = { kind: 'funding', label: 'Raised funding · Series A', source: 'web' }

    it('keeps only people whose employer is hiring, with its badge, before anyone else is looked into or charged', async () => {
      webSignalAnswers = { 'hire.example': [hiring] }
      hostFinds([person('ana', 'https://hire.example'), person('ben', 'https://quiet.example')])
      // No industry or keyword needed: each person's employer is checked, not companies found first.
      const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['hiring'], fromStart: true })
      expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.label)])).toEqual([['ana', ['Hiring · 4 open roles']]])
      // Both employers were asked about; the host was asked only by title.
      expect(companySignalsMock.mock.calls[0][0].map((c: any) => c.domain).sort()).toEqual(['hire.example', 'quiet.example'])
      expect(asked[0].body).not.toHaveProperty('signals')
      // Ben's employer's mail server wasn't tested, and he wasn't charged for.
      expect(searchLog.at(-1).counts).toMatchObject({ hits: 2, shown: 1, noSignal: 1, signalsNotReady: 0, signalCompanies: 2, domainsCheckedAhead: 1, prospectCredits: 1 })
      expect(searchLog.at(-1).filters.signals).toEqual(['hiring'])
      expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ prospects: 1, prospectCredits: 1 })
      expect(res.warnings).toEqual(['Found 1 of the 25 asked for: the signals chosen left out 1 of the people found. Fewer filters find more. Load more carries on.'])
    })

    it('on Load more, says how many more it found, not how many of a page', async () => {
      webSignalAnswers = { 'hire.example': [hiring] }
      hostFinds([person('ben', 'https://quiet.example')])
      const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['hiring'], cursor: 'places:6' })
      expect(res.items).toEqual([])
      expect(res.warnings[0]).toMatch(/^No more found: the signals chosen left out 1 of the people found\./)
    })

    it('keeps someone with either of two signals asked for', async () => {
      webSignalAnswers = { 'hire.example': [hiring], 'funded.example': [funding] }
      hostFinds([person('ana', 'https://hire.example'), person('ben', 'https://funded.example'), person('cat', 'https://quiet.example')])
      const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['hiring', 'funding'], fromStart: true })
      expect(res.items.map((p) => p.firstName)).toEqual(['ana', 'ben'])
    })

    it('asks again about employers still being looked up, and holds, uncharged, those still not known for the next page', async () => {
      const { signalKey } = await import('./signals')
      let asks = 0
      companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
        asks++
        const keys = companies.map((c) => signalKey(c)!)
        // The first ask finds nothing yet; the second finds the slow one; the stuck one never comes.
        const signals: Record<string, any[]> = asks > 1 && keys.includes('slow.example') ? { 'slow.example': [hiring] } : {}
        return { signals, pending: asks === 1 ? keys : keys.filter((k) => k === 'stuck.example') }
      })
      try {
        hostFinds([person('ana', 'https://slow.example'), person('ben', 'https://stuck.example')])
        const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['hiring'], fromStart: true })
        expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
        // Asked three times: the third got nowhere, so it stopped there.
        expect(asks).toBe(3)
        expect(searchLog.at(-1).counts).toMatchObject({ shown: 1, noSignal: 0, signalsNotReady: 1, prospectCredits: 1 })
        // Said as the host's, not the filters': the signals didn't leave Ben out, his employer is still being checked.
        expect(res.warnings).toEqual(["Found 1 of the 25 asked for. Still checking 1 person's employer for hiring: Load more shows them if it passes."])
      } finally {
        companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
          const { signalKey } = await import('./signals')
          const signals: Record<string, any[]> = {}
          for (const c of companies) if (webSignalAnswers[signalKey(c)!]) signals[signalKey(c)!] = webSignalAnswers[signalKey(c)!]
          return { signals, pending: [] as string[] }
        })
      }
    })

    it('shows on the next page someone held for their employer, once it passes, charged only then and only once', async () => {
      const { signalKey } = await import('./signals')
      let known = false
      companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
        const keys = companies.map((c) => signalKey(c)!)
        if (!known) return { signals: {}, pending: keys }
        const signals: Record<string, any[]> = keys.includes('late.example') ? { 'late.example': [hiring] } : {}
        return { signals, pending: [] as string[] }
      })
      try {
        hostFinds([person('ben', 'https://late.example')])
        const filters = { titles: ['Founder'], country: 'United States', signals: ['hiring' as const] }
        const first = await searchPeople({ ...filters, fromStart: true })
        expect(first.items).toEqual([])
        expect(searchLog.at(-1).counts).toMatchObject({ shown: 0, noSignal: 0, signalsNotReady: 1, prospectCredits: 0 })
        expect(first.warnings).toEqual(["Found 0 of the 25 asked for. Still checking 1 person's employer for hiring: Load more shows them if it passes."])
        expect(first.nextCursor).toBeTruthy()

        // The host has found his employer hiring since, and the next page's own search finds him again.
        known = true
        const next = await searchPeople({ ...filters, cursor: first.nextCursor! })
        expect(next.items.map((p) => [p.firstName, p.signals?.map((s) => s.kind)])).toEqual([['ben', ['hiring']]])
        // This page's, so how his email lookup ends is put down to it.
        expect(next.items[0].searchId).toBe(searchLog.at(-1).id)
        expect(searchLog.at(-1).counts).toMatchObject({ shown: 1, signalsHeldOver: 1, signalsLate: 1, signalsNotReady: 0, prospectCredits: 1 })
        expect(next.warnings).toEqual([])

        // Nobody's held now: the page after asks about no one.
        companySignalsMock.mockClear()
        hostFinds([])
        const after = await searchPeople({ ...filters, cursor: next.nextCursor ?? first.nextCursor! })
        expect(after.items).toEqual([])
        expect(companySignalsMock).not.toHaveBeenCalled()
      } finally {
        companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
          const signals: Record<string, any[]> = {}
          for (const c of companies) if (webSignalAnswers[signalKey(c)!]) signals[signalKey(c)!] = webSignalAnswers[signalKey(c)!]
          return { signals, pending: [] as string[] }
        })
      }
    })

    it('with no more cities, still offers Load more for those held: a page of only them, with no search of its own', async () => {
      const { signalKey } = await import('./signals')
      let known = false
      companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
        const keys = companies.map((c) => signalKey(c)!)
        if (!known) return { signals: {}, pending: keys }
        const signals: Record<string, any[]> = keys.includes('late.example') ? { 'late.example': [hiring] } : {}
        return { signals, pending: [] as string[] }
      })
      try {
        // Inside one company there are no cities to go on to.
        hostFinds([person('ben', 'https://late.example')])
        const filters = { titles: ['Founder'], signals: ['hiring' as const], company: { ref: 'ben-co', name: 'ben Co' } }
        const first = await searchPeople({ ...filters, fromStart: true })
        expect(first.items).toEqual([])
        expect(first.nextCursor).toBe('held')
        expect((first as { stillChecking?: number }).stillChecking).toBe(1)
        expect(first.warnings).toEqual(["Found 0 of the 25 asked for. Still checking 1 person's employer for hiring: Load more shows them if it passes."])

        known = true
        hostFinds([])
        recordUsage.mockClear()
        const next = await searchPeople({ ...filters, cursor: 'held' })
        expect(next.items.map((p) => p.firstName)).toEqual(['ben'])
        // Nothing was asked of the host's search, nor counted as one; he's charged for as he's shown.
        expect(asked.filter((a) => a.method === 'POST')).toEqual([])
        expect(recordUsage.mock.calls.at(-1)![0]).toMatchObject({ searches: 0, prospects: 1, prospectCredits: 1 })
        expect(next.nextCursor).toBeNull()
        expect((next as { stillChecking?: number }).stillChecking).toBeUndefined()
      } finally {
        companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
          const signals: Record<string, any[]> = {}
          for (const c of companies) if (webSignalAnswers[signalKey(c)!]) signals[signalKey(c)!] = webSignalAnswers[signalKey(c)!]
          return { signals, pending: [] as string[] }
        })
      }
    })

    it('asks about an employer the host never gets to with three batches at most, so it slows no more of the page', async () => {
      const { signalKey } = await import('./signals')
      let asksAboutStuck = 0
      companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
        const keys = companies.map((c) => signalKey(c)!)
        if (keys.includes('stuck.example')) asksAboutStuck++
        return { signals: {}, pending: keys.filter((k) => k === 'stuck.example') }
      })
      try {
        hostFinds([])
        // Six full batches (no wait between them), Ben at the stuck company in the first, nobody else at a hiring one.
        const batch = (n: number) => Array.from({ length: 50 }, (_, i) => person(`p${n}x${i}`, `https://co${n}x${i}.example`))
        let polls = 0
        vi.stubGlobal('fetch', async (target: URL | string, init?: RequestInit) => {
          if (!String(target).includes('/v2/linkedin/people/searches')) return Response.json({})
          if (init?.method === 'POST') return Response.json({ id: 's1' })
          if (init?.method === 'DELETE') return Response.json({})
          if (++polls > 6) return Response.json({ status: 'done', found: 300, next_cursor: null, people: [] })
          const people = polls === 1 ? [person('ben', 'https://stuck.example'), ...batch(1).slice(1)] : batch(polls)
          return Response.json({ status: 'running', found: polls * 50, next_cursor: polls * 50, people })
        })
        await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['hiring'], fromStart: true })
        // Two asks with each of the first three batches (the second gets nowhere), then none.
        expect(asksAboutStuck).toBe(6)
        expect(searchLog.at(-1).counts).toMatchObject({ signalsNotReady: 1, noSignal: 299 })
      } finally {
        companySignalsMock.mockImplementation(async (companies: Array<{ name: string; domain?: string | null }>) => {
          const signals: Record<string, any[]> = {}
          for (const c of companies) if (webSignalAnswers[signalKey(c)!]) signals[signalKey(c)!] = webSignalAnswers[signalKey(c)!]
          return { signals, pending: [] as string[] }
        })
      }
    })

    it('with Warm, searches inside the warm companies a few a round, and keeps only people there', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      recipients = [{ campaign_id: 1, contact_email: 'someone@acme.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      prospectCompanies = [{ ref: 'acme', slug: 'acme', name: 'Acme', domain: 'acme.com', headcount: 30 }]
      const atAcme = person('ana', 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([atAcme, person('ben', 'https://elsewhere.example')])
      const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['warm'], fromStart: true }, { listening: () => true })
      const starts = asked.filter((a) => a.method === 'POST').map((a) => a.body)
      // Inside Acme, named and by its company page, with no cities, industries or sizes.
      expect(starts).toHaveLength(1)
      expect(starts[0]).toMatchObject({ companies: ['Acme'], companySlugs: ['acme'], industries: [], sizes: [] })
      expect(starts[0]).not.toHaveProperty('places')
      expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.kind)])).toEqual([['ana', ['warm']]])
      expect(searchLog.at(-1).counts).toMatchObject({ shown: 1, noSignal: 1, warmCompanies: 1 })
      expect(res.nextCursor).toBeNull()
      // Not one hiring or funding lookup: Warm needs none.
      expect(companySignalsMock).not.toHaveBeenCalled()
    })

    it('with Warm, goes inside a warm company known only by name, as one saved from a hosted search is', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      // Someone there answered: not linked to the company, which is known by its domain and has no LinkedIn id.
      recipients = [{ campaign_id: 1, contact_email: 'ada@acme.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      crmCompanies = [{ id: 'co1', name: 'Acme', domain: 'acme.com', linkedin_ref: null }]
      const atAcme = person('ana', 'https://acme.com', { company: { name: 'Acme', slug: 'acme-inc', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([atAcme, person('ben', 'https://elsewhere.example')])
      const res = await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      const starts = asked.filter((a) => a.method === 'POST').map((a) => a.body)
      expect(starts).toHaveLength(1)
      expect(starts[0]).toMatchObject({ companies: ['Acme'], companySlugs: [] })
      expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.kind)])).toEqual([['ana', ['warm']]])
      expect(res.warnings.join(' ')).not.toMatch(/nowhere to search/)
    })

    it('with Raised funding, goes first inside the companies the host knows have raised, who need no lookup, then searches as usual', async () => {
      const raised = { kind: 'funding', label: 'Raised $5M Seed · Dec 2026', detail: 'Reported on wire.example.', at: '2026-12-03', url: 'https://wire.example/acme', source: 'web' }
      fundedAheadMock.mockImplementation(async () => [{ name: 'Acme', domain: null, signals: [raised] }])
      const atAcme = person('ana', 'https://acme.com', { company: { name: 'Acme Inc', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([atAcme, person('ben', 'https://elsewhere.example')])
      const res = await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['funding'], fromStart: true }, { listening: () => true })
      expect(fundedAheadMock.mock.calls[0][0]).toMatchObject({ country: 'United States' })
      const starts = asked.filter((a) => a.method === 'POST').map((a) => a.body)
      // First inside Acme, by name; then the country's own search, cities and all.
      expect(starts[0]).toMatchObject({ companies: ['Acme'], companySlugs: [], industries: [], sizes: [] })
      expect(starts[0]).not.toHaveProperty('places')
      expect(starts.length).toBeGreaterThan(1)
      expect(starts[1]).not.toHaveProperty('companies')
      expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.label)])).toEqual([['ana', ['Raised $5M Seed · Dec 2026']]])
      // Acme's funding came with it: only the other employer was looked up.
      const lookedUp = companySignalsMock.mock.calls.flatMap((c) => c[0].map((x: any) => x.domain))
      expect(lookedUp).not.toContain('acme.com')
      expect(lookedUp).toContain('elsewhere.example')
      expect(searchLog.at(-1).counts).toMatchObject({ shown: 1, fundedCompanies: 1 })
      expect([...res.warnings, ...(res.details ?? [])].join(' ')).toMatch(/Searched first inside 1 company known to have raised funding lately, of 1\./)
    })

    it('with Raised funding, a page the funded companies fill offers Load more through them again, and an industry or size searches as before', async () => {
      const raised = { kind: 'funding', label: 'Raised funding · Dec 2026', at: '2026-12-03', source: 'web' }
      fundedAheadMock.mockImplementation(async () => [{ name: 'Acme', domain: null, signals: [raised] }])
      const at = (handle: string) => person(handle, 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([at('ana'), at('ben')])
      const first = await searchPeople({ titles: ['Founder'], signals: ['funding'], count: 1, fromStart: true }, { listening: () => true })
      expect(first.items.map((p) => p.firstName)).toEqual(['ana'])
      expect(first.nextCursor).toBe('ahead:0')
      const more = await searchPeople({ titles: ['Founder'], signals: ['funding'], count: 1, cursor: first.nextCursor! }, { listening: () => true })
      expect(more.items.map((p) => p.firstName)).toEqual(['ben'])

      fundedAheadMock.mockClear()
      asked = []
      await searchPeople({ titles: ['Founder'], signals: ['funding'], industries: ['Software Development'], fromStart: true }, { listening: () => true })
      expect(fundedAheadMock).not.toHaveBeenCalled()
      expect(asked.filter((a) => a.method === 'POST')[0].body).not.toHaveProperty('companies')
    })

    it('goes inside as many companies a round as the host says, where it searches each once for all the titles', async () => {
      const raised = { kind: 'funding', label: 'Raised funding · Dec 2026', at: '2026-12-03', source: 'web' }
      fundedAheadMock.mockImplementation(async () => Array.from({ length: 30 }, (_, i) => ({ name: `Funded ${i}`, domain: null, signals: [raised] })))
      hostFinds([])
      const filters = { titles: ['Founder', 'Co-Founder', 'Owner', 'Chief Executive Officer', 'Managing Director'], signals: ['funding' as const], fromStart: true }
      // Title by title, five titles share a round's searches between three companies.
      await searchPeople(filters, { listening: () => true })
      expect(asked.filter((a) => a.method === 'POST')[0].body.companies).toHaveLength(3)

      ;(globalThis as any).__hostRules.companiesPerRound = 25
      asked = []
      await searchPeople(filters, { listening: () => true })
      const first = asked.filter((a) => a.method === 'POST')[0].body
      expect(first.companies).toHaveLength(25)
      expect(first.companies[0]).toBe('Funded 0')
      expect(first.titles).toHaveLength(5)
    })

    it('with Raised funding, a search carrying on from where its last one stopped goes inside the funded companies first too, once a day', async () => {
      const { forgetAheadDone } = await import('./search')
      forgetAheadDone()
      const raised = { kind: 'funding', label: 'Raised funding · Dec 2026', at: '2026-12-03', source: 'web' }
      const atAcme = person('ana', 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([atAcme])
      // An earlier search with these filters, before the host knew of any, left its place among the cities.
      await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['funding'], count: 1, fromStart: true }, { listening: () => true })
      const filters = { titles: ['Founder'], country: 'United States', signals: ['funding' as const] }
      const place = [...positions.values()].find((v) => /^places:\d+$/.test(v))
      expect(place).toBeDefined()

      fundedAheadMock.mockImplementation(async () => [{ name: 'Acme', domain: null, signals: [raised] }])
      asked = []
      await searchPeople(filters, { listening: () => true })
      const starts = asked.filter((a) => a.method === 'POST').map((a) => a.body)
      // Inside Acme first, then on from where the earlier search stopped: cities only, not the country's own search again.
      expect(starts[0]).toMatchObject({ companies: ['Acme'] })
      expect(starts[1]).toMatchObject({ placesOnly: true })
      expect(starts.filter((b) => b.companies?.length)).toHaveLength(1)

      // Asked again the same day: not through them a second time.
      asked = []
      await searchPeople(filters, { listening: () => true })
      expect(asked.filter((a) => a.method === 'POST').some((a) => a.body.companies?.length)).toBe(false)
    })

    it('with Raised funding, a search cut off inside the funded companies goes inside them again the next time', async () => {
      const { forgetAheadDone } = await import('./search')
      forgetAheadDone()
      const raised = { kind: 'funding', label: 'Raised funding · Dec 2026', at: '2026-12-03', source: 'web' }
      const atAcme = person('ana', 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([atAcme])
      // An earlier search with these filters left its place among the cities.
      await searchPeople({ titles: ['Founder'], country: 'United States', signals: ['funding'], count: 1, fromStart: true }, { listening: () => true })
      const filters = { titles: ['Founder'], country: 'United States', signals: ['funding' as const] }
      fundedAheadMock.mockImplementation(async () => [{ name: 'Acme', domain: null, signals: [raised] }])

      // The host stops answering while the round inside Acme is running.
      const up = globalThis.fetch
      vi.stubGlobal('fetch', async (target: URL | string, init?: RequestInit) =>
        String(target).includes('/v2/linkedin/people/searches') && (init?.method ?? 'GET') === 'GET' ? new Response('', { status: 502 }) : up(target, init),
      )
      asked = []
      const cut = await searchPeople(filters, { listening: () => true })
      expect(asked.filter((a) => a.method === 'POST')[0].body).toMatchObject({ companies: ['Acme'] })
      expect(cut.items).toEqual([])
      expect(cut.warnings.join(' ')).toMatch(/cut off before it finished/)

      // Asked again once it's back: inside Acme first, as if the cut-off search hadn't been.
      vi.stubGlobal('fetch', up)
      asked = []
      const again = await searchPeople(filters, { listening: () => true })
      expect(asked.filter((a) => a.method === 'POST')[0].body).toMatchObject({ companies: ['Acme'] })
      expect(again.items.map((p) => p.firstName)).toEqual(['ana'])
    })

    it('with Warm, a page that fills up offers Load more, which goes through the same companies again for the rest', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      recipients = [{ campaign_id: 1, contact_email: 'ada@acme.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      crmCompanies = [{ id: 'co1', name: 'Acme', domain: 'acme.com', linkedin_ref: null }]
      const at = (handle: string) => person(handle, 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })
      hostFinds([at('ana'), at('ben')])
      const first = await searchPeople({ titles: ['Founder'], signals: ['warm'], count: 1, fromStart: true }, { listening: () => true })
      expect(first.items.map((p) => p.firstName)).toEqual(['ana'])
      // Its only warm company has been searched, but not everyone there read.
      expect(first.nextCursor).toBe('warm:0')
      const more = await searchPeople({ titles: ['Founder'], signals: ['warm'], count: 1, cursor: first.nextCursor! }, { listening: () => true })
      expect(more.items.map((p) => p.firstName)).toEqual(['ben'])
      // Full again, but nobody was left unread: no Load more that would find nothing.
      expect(more.nextCursor).toBeNull()
      // The host is asked past the one already shown there.
      const limits = asked.filter((a) => a.method === 'POST').map((a) => a.body.limit)
      expect(limits.at(-1)).toBe(limits[0] + 1)
      // Asked again all the same (an old page's Load more), it says there's no more rather than nothing.
      const last = await searchPeople({ titles: ['Founder'], signals: ['warm'], count: 1, cursor: 'warm:0' }, { listening: () => true })
      expect(last.items).toEqual([])
      expect(last.nextCursor).toBeNull()
      expect(last.warnings).toEqual(["No more found: that's everyone this search finds."])
    })

    it("with Warm, looks up the LinkedIn page of a warm company the CRM named only by guessing from its domain", async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      keepUpserts = true
      recipients = [{ campaign_id: 1, contact_email: 'ada@quillmoor.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      // syncCompanies' guess from the domain; LinkedIn calls it Quillmoor Studio.
      crmCompanies = [{ id: 'co1', name: 'Quillmoor', domain: 'quillmoor.com', linkedin_ref: null }]
      const studio = { ref: 'quillmoor-studio', name: 'Quillmoor Studio', domain: 'quillmoor.com', industry: 'Design Services', headcount: 12, companyType: null, country: 'GB', linkedinUrl: 'https://www.linkedin.com/company/quillmoor-studio', source: 'socialfetch' }
      const other = { ...studio, ref: 'quillmoor-bakery', name: 'Quillmoor', domain: 'quillmoor-bakery.co.uk', linkedinUrl: 'https://www.linkedin.com/company/quillmoor-bakery' }
      searchCompaniesMock.mockImplementationOnce(async () => ({ items: [other, studio], nextCursor: null, reportedTotal: 2, warnings: [], details: [], requests: 1 }) as any)
      hostFinds([person('ana', 'https://quillmoor.com', { company: { name: 'Quillmoor Studio', slug: 'quillmoor-studio', url: null, industry: null, sizeBand: '11-50', employees: 12, website: 'https://quillmoor.com' } })])
      const res = await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      // Looked up by the guessed name, and only the result at its own domain taken.
      expect(searchCompaniesMock).toHaveBeenLastCalledWith({ keyword: 'Quillmoor' })
      expect(asked.find((a) => a.method === 'POST')?.body).toMatchObject({ companies: ['Quillmoor Studio'], companySlugs: ['quillmoor-studio'] })
      expect(res.items.map((p) => [p.firstName, p.signals?.map((s) => s.kind)])).toEqual([['ana', ['warm']]])
      // Kept with the other companies, so it isn't looked up again.
      searchCompaniesMock.mockClear()
      asked = []
      await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(searchCompaniesMock).not.toHaveBeenCalled()
    })

    it('with Warm, keeps the guessed name where no page at its domain is found, and does not look again for a day', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      recipients = [{ campaign_id: 1, contact_email: 'ada@brindleway.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      crmCompanies = [{ id: 'co1', name: 'Brindleway', domain: 'brindleway.com', linkedin_ref: null }]
      searchCompaniesMock.mockImplementationOnce(async () => ({ items: [], nextCursor: null, reportedTotal: 0, warnings: [], details: [], requests: 1 }) as any)
      hostFinds([])
      await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(asked.find((a) => a.method === 'POST')?.body).toMatchObject({ companies: ['Brindleway'], companySlugs: [] })
      searchCompaniesMock.mockClear()
      await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(searchCompaniesMock).not.toHaveBeenCalled()
    })

    it("with Warm, tries a guessed name's page again soon where the host failed, not a day later", async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      keepUpserts = true
      recipients = [{ campaign_id: 1, contact_email: 'ada@harrowgate.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      crmCompanies = [{ id: 'co1', name: 'Harrowgate', domain: 'harrowgate.com', linkedin_ref: null }]
      hostFinds([])
      searchCompaniesMock.mockImplementationOnce(async () => {
        throw new Error('host 503')
      })
      await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(searchCompaniesMock).toHaveBeenCalledTimes(1)
      searchCompaniesMock.mockClear()
      // Straight after, it waits; ten minutes on, it asks again.
      await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(searchCompaniesMock).not.toHaveBeenCalled()
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 })
      try {
        searchCompaniesMock.mockImplementationOnce(async () => ({ items: [], nextCursor: null, reportedTotal: 0, warnings: [], details: [], requests: 1 }) as any)
        await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
        expect(searchCompaniesMock).toHaveBeenCalledWith({ keyword: 'Harrowgate' })
      } finally {
        vi.useRealTimers()
      }
    })

    it('never sends a numeric LinkedIn id as a company page name: the name still finds them', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      recipients = [{ campaign_id: 1, contact_email: 'someone@acme.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      prospectCompanies = [{ ref: '7', name: 'Acme', domain: 'acme.com', headcount: 30 }]
      hostFinds([person('ana', 'https://acme.com', { company: { name: 'Acme', slug: 'acme', url: null, industry: null, sizeBand: '11-50', employees: 30, website: 'https://acme.com' } })])
      const res = await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true }, { listening: () => true })
      expect(asked.find((a) => a.method === 'POST')?.body).toMatchObject({ companies: ['Acme'], companySlugs: [] })
      expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    })

    it('with Warm and no warm companies at all, searches nothing and says there are none yet', async () => {
      hostFinds([person('ana', 'https://ana.example')])
      const res = await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true })
      expect(res.items).toEqual([])
      expect(res.warnings.join(' ')).toMatch(/You have no warm companies yet/)
      expect(asked).toEqual([])
    })

    it('with Warm and warm companies known only by an email domain, searches nothing and says how to add them', async () => {
      const lately = new Date(Date.now() - 3 * 86_400_000).toISOString()
      recipients = [{ campaign_id: 1, contact_email: 'ada@nowhere-known.com', status: 'clicked', opened_at: lately, clicked_at: lately, sent_at: lately }]
      hostFinds([person('ana', 'https://ana.example')])
      const res = await searchPeople({ titles: ['Founder'], signals: ['warm'], fromStart: true })
      expect(res.items).toEqual([])
      expect(res.warnings.join(' ')).toMatch(/Your 1 warm company is known only by an email domain.*Companies, with its website domain/)
      expect(asked).toEqual([])
    })

    it("refuses New in role, which the host's people can't tell, rather than leave out everyone or nobody", async () => {
      hostFinds([person('ana', 'https://ana.example')])
      await expect(searchPeople({ titles: ['Founder'], signals: ['new_in_role'], fromStart: true })).rejects.toThrow(/New in role can't be used with a job title here/)
      await expect(searchPeople({ titles: ['Founder'], signals: ['hiring', 'new_in_role'], fromStart: true })).rejects.toThrow(/New in role/)
      expect(asked).toEqual([])
    })
  })

  it('keeps only people whose job, employer or its industry has the keyword, before anything is done for the rest', async () => {
    const at = (handle: string, name: string, industry: string | null) => person(handle, `https://${handle}.example`, { company: { name, slug: handle, url: null, industry, sizeBand: '11-50', employees: 30, website: `https://${handle}.example` } })
    hostFinds([at('ana', 'Larkspur', 'Software Development'), at('ben', 'Brightsoft', 'IT Services'), at('cat', 'Harbour Freight', 'Logistics')])
    const res = await searchPeople({ titles: ['Founder'], country: 'United States', keyword: 'software', fromStart: true })
    expect(res.items.map((p) => p.firstName)).toEqual(['ana'])
    // The host searches with it too, and it's still applied here to what comes back.
    expect(asked[0].body).toMatchObject({ keyword: 'software' })
    expect(searchLog.at(-1).counts).toMatchObject({ hits: 3, shown: 1, noKeyword: 2, domainsCheckedAhead: 1 })
    expect(res.warnings).toEqual(['Found 1 of the 25 asked for: the keyword left out 2 of the people found. Fewer filters find more. Load more carries on.'])
  })
})
