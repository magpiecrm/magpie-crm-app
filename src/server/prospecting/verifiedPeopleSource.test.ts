import { describe, expect, it, vi } from 'vitest'
import { createCutShortBatches, keywordFilter, verifiedPeopleSearch, warmUpHostSearch, type VerifiedFunnel } from './verifiedPeopleSource'
import { logSearch } from './searchLog'
import { recordUsage } from '../usage'
import type { PersonResult } from './types'

// The verified people search, with the host transport, allowance, usage and
// search log stubbed — so the test is just the mapping and the poll/stream loop.
vi.mock('./searchLog', () => ({ newSearchId: () => 'sid', logSearch: vi.fn() }))
vi.mock('../allowance', () => ({ remaining: () => 999, requireAllowance: vi.fn(() => { throw new Error('allowance') }) }))
vi.mock('../usage', () => ({ recordUsage: vi.fn() }))
vi.mock('./settings', async (original) => ({ ...(await original<typeof import('./settings')>()), requireSocialFetchKey: () => 'sfk_test' }))

const person = (over: Record<string, unknown> = {}) => ({
  profileUrl: 'https://uk.linkedin.com/in/jane-doe',
  name: 'Jane Doe',
  title: 'Sales Manager',
  titleVerified: true,
  country: 'GB',
  company: { name: 'Larkspur', slug: 'larkspur', url: 'https://www.linkedin.com/company/larkspur', industry: 'Software Development', sizeBand: '51-200', employees: 120, website: 'https://www.larkspur.example/about' },
  ...over,
})

/** A host transport that yields `pages` of poll responses in order, then 'done'. */
function calls(pages: Array<{ found: number; nextCursor: number | null; people: any[]; stats?: any }>) {
  let i = 0
  return {
    start: async () => ({ id: 's1' }),
    poll: async () => {
      const p = pages[i] ?? { found: pages.at(-1)?.found ?? 0, nextCursor: null, people: [] }
      i++
      return { status: i >= pages.length ? 'done' : 'running', found: p.found, nextCursor: p.nextCursor, people: p.people, ...('stats' in p ? { stats: p.stats } : {}) }
    },
  }
}

const deps = (c: ReturnType<typeof calls>) => ({ calls: c, sleep: async () => {}, now: () => 1_000 })

describe('verifiedPeopleSearch', () => {
  it('maps verified people to PersonResult and streams each batch', async () => {
    const onPeople = vi.fn()
    const page = await verifiedPeopleSearch({ titles: ['Sales Manager'], country: 'United Kingdom' }, { onPeople }, deps(calls([{ found: 2, nextCursor: 2, people: [person(), person({ profileUrl: 'https://www.linkedin.com/in/no-co', name: 'Sam Lee', title: 'Account Executive', titleVerified: false, country: null, company: null })] }])))
    expect(page.reportedTotal).toBe(2)
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({
      profileUrl: 'https://uk.linkedin.com/in/jane-doe',
      firstName: 'Jane',
      lastName: 'Doe',
      title: 'Sales Manager',
      company: 'Larkspur',
      companyRef: 'larkspur',
      companySlug: 'larkspur',
      companyDomain: 'larkspur.example',
      country: 'GB',
      source: 'web',
      titleExact: true,
      profileChecked: true,
      companySize: '51-200',
      searchId: 'sid',
    })
    // No company -> marked noCompany, no size.
    expect(page.items[1]).toMatchObject({ firstName: 'Sam', company: '', noCompany: true, titleExact: false })
    expect(onPeople).toHaveBeenCalledTimes(1)
    expect(onPeople.mock.calls[0][0].items).toHaveLength(2)
  })

  it('marks someone found on a company website, with nothing to look up when saved', async () => {
    const row = person({ profileUrl: 'https://larkspur.example/about#jane-doe', title: 'Founder', titleVerified: false, fromWebsite: true })
    const page = await verifiedPeopleSearch({ titles: ['Founder'] }, {}, deps(calls([{ found: 1, nextCursor: 1, people: [row] }])))
    expect(page.items[0]).toMatchObject({ profileUrl: 'https://larkspur.example/about#jane-doe', fromWebsite: true, profileChecked: true, titleExact: false })
  })

  describe('people found on a company website', () => {
    const site = (name: string) => person({ profileUrl: `https://larkspur.example/about#${name}`, name: `A ${name}`, titleVerified: false, fromWebsite: true })
    const profile = (name: string) => person({ profileUrl: `https://x/in/${name}`, name: `A ${name}` })

    it('only take the room left at the end of a batch, even when they came first', async () => {
      const onPeople = vi.fn()
      const c = calls([
        { found: 2, nextCursor: 2, people: [site('web1'), site('web2')] },
        { found: 3, nextCursor: 3, people: [profile('one')] },
      ])
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 2 }, { onPeople }, deps(c))
      expect(page.items.map((p) => p.lastName)).toEqual(['one', 'web1'])
      expect(onPeople.mock.calls.map(([found]) => found.items.map((p: PersonResult) => p.lastName))).toEqual([['one'], ['web1']])
    })

    it('are left out where those with a profile fill the page', async () => {
      const cancel = vi.fn(async () => {})
      const c = { ...calls([{ found: 2, nextCursor: 2, people: [site('web1'), profile('one')] }, { found: 3, nextCursor: 3, people: [profile('two')] }]), cancel }
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 2 }, {}, { ...deps(c), now: () => 1_000 })
      expect(page.items.map((p) => p.lastName)).toEqual(['one', 'two'])
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'full' }))
    })

    it('are counted apart in the search log', async () => {
      const dead: VerifiedFunnel = {
        prepare: async (people) => people.map((p) => (p.lastName === 'web2' ? { ...p, catchAll: true } : p)),
        hidden: (p: PersonResult) => Boolean(p.catchAll),
        findableFirst: (people) => people,
        plan: { places: [], placesOnly: false },
        nextRound: () => false,
        finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }),
      }
      const c = calls([{ found: 4, nextCursor: 4, people: [profile('one'), site('web1'), site('web2'), site('web3')] }])
      await verifiedPeopleSearch({ titles: ['Founder'], count: 2 }, {}, { ...deps(c), funnel: dead })
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ websiteFound: 3, websiteShown: 1, websiteHidden: 1 }) }))
    })

    it('logs what the host says the search used of its data, in all and by where it looked', async () => {
      const stats = { searches: 3, engineErrors: 0, siteIgnored: 0, candidates: 9, rejected: {}, bytes: 5_000, bySource: { linkedin: { bytes: 4_000 }, registry: { bytes: 1_000 } } }
      const c = calls([{ found: 1, nextCursor: 1, people: [profile('one')], stats }])
      await verifiedPeopleSearch({ titles: ['Founder'], count: 1 }, {}, deps(c))
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ hostBytes: 5_000, 'bytes.linkedin': 4_000, 'bytes.registry': 1_000 }) }))
    })

    it('are counted by where the host found them, a register or a web page as well', async () => {
      const from = (name: string, origin: string) => person({ profileUrl: `https://register.example/company/1#${name}`, name: `A ${name}`, titleVerified: false, origin })
      const dead: VerifiedFunnel = {
        prepare: async (people) => people.map((p) => (p.lastName === 'reg2' ? { ...p, catchAll: true } : p)),
        hidden: (p: PersonResult) => Boolean(p.catchAll),
        findableFirst: (people) => people,
        plan: { places: [], placesOnly: false },
        nextRound: () => false,
        finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }),
      }
      const c = calls([{ found: 5, nextCursor: 5, people: [profile('one'), site('web1'), from('reg1', 'registry'), from('reg2', 'registry'), from('page1', 'web')] }])
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 10 }, {}, { ...deps(c), funnel: dead })
      // Each has no profile to look up, whatever the host called its origin.
      expect(page.items.find((p) => p.lastName === 'reg1')).toMatchObject({ origin: 'registry', fromWebsite: true, profileChecked: true })
      expect(page.items.find((p) => p.lastName === 'one')?.origin).toBeUndefined()
      expect(logSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          counts: expect.objectContaining({ 'found.linkedin': 1, 'found.website': 1, 'found.registry': 2, 'found.web': 1, 'shown.linkedin': 1, 'shown.registry': 1, 'hidden.registry': 1, 'shown.web': 1 }),
        }),
      )
    })

    it("someone a register names doesn't wait behind the profiles as website people do", async () => {
      const reg = person({ profileUrl: 'https://register.example/company/1#a-reg', name: 'A reg', titleVerified: false, origin: 'registry' })
      const c = calls([{ found: 4, nextCursor: 4, people: [site('web1'), reg, profile('one'), profile('two')] }])
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 2 }, {}, deps(c))
      // A page of two: the register's person and the first profile, in the host's order; the website person had no room left.
      expect(page.items.map((p) => p.lastName)).toEqual(['reg', 'one'])
    })

    it('still come through when the search runs out of time', async () => {
      let t = 0
      const c = { start: async () => ({ id: 's1' }), poll: async () => ({ status: 'running', found: 1, nextCursor: 1, people: [site('web1')] }), cancel: async () => {} }
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: c, sleep: async () => {}, now: () => (t += 120_000) })
      expect(page.items.map((p) => p.lastName)).toEqual(['web1'])
    })
  })

  it('stops at the requested count and de-dupes across polls', async () => {
    const dup = person()
    const c = calls([
      { found: 5, nextCursor: 1, people: [dup, person({ profileUrl: 'https://x/in/a', name: 'A B' })] },
      { found: 5, nextCursor: 2, people: [dup, person({ profileUrl: 'https://x/in/c', name: 'C D' })] },
    ])
    const page = await verifiedPeopleSearch({ titles: ['Sales Manager'], count: 3 }, {}, deps(c))
    // dup counted once; a, c added -> 3 distinct, capped at count 3
    expect(page.items.map((p) => p.profileUrl)).toEqual(['https://uk.linkedin.com/in/jane-doe', 'https://x/in/a', 'https://x/in/c'])
  })

  it('returns empty with no titles, and a warning when the host can’t start', async () => {
    expect((await verifiedPeopleSearch({ titles: [] }, {}, deps(calls([])))).items).toEqual([])
    const noStart = { start: async () => null, poll: async () => null }
    const page = await verifiedPeopleSearch({ titles: ['Sales Manager'] }, {}, { calls: noStart as any, sleep: async () => {}, now: () => 0 })
    expect(page.items).toEqual([])
    expect(page.warnings[0]).toMatch(/busy/i)
  })

  it('says so when the host stops answering partway, and keeps who it had found', async () => {
    let i = 0
    const pages: any[] = [{ status: 'running', found: 1, nextCursor: 1, people: [person()] }]
    const cut = { start: async () => ({ id: 's1' }), poll: async () => pages[i++] ?? null, cancel: async () => {} }
    const page = await verifiedPeopleSearch({ titles: ['Sales Manager'], count: 5 }, {}, { calls: cut as any, sleep: async () => {}, now: () => 1_000 })
    expect(page.items).toHaveLength(1)
    expect(page.warnings).toEqual(['The search was cut off before it finished. Search again to carry on.'])
    expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'source failed' }))
    // With nobody found yet it isn't "no results".
    const none = { start: async () => ({ id: 's1' }), poll: async () => null, cancel: async () => {} }
    const empty = await verifiedPeopleSearch({ titles: ['Sales Manager'] }, {}, { calls: none as any, sleep: async () => {}, now: () => 1_000 })
    expect(empty.items).toEqual([])
    expect(empty.warnings.join(' ')).toMatch(/cut off before it finished, so this isn't everyone/)
  })

  it('builds the host body from the filters (sizes mapped to liscrape bands)', async () => {
    let sent: any = null
    const c = { start: async (b: unknown) => { sent = b; return { id: 's1' } }, poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
    await verifiedPeopleSearch({ titles: ['Sales Manager'], industries: ['Financial Services'], companySizes: ['1-10', '51-200'], country: 'GB', count: 10 }, {}, { calls: c as any, sleep: async () => {}, now: () => 0 })
    expect(sent).toEqual({ titles: ['Sales Manager'], locations: ['GB'], industries: ['Financial Services'], sizes: ['1', '2-10', '51-200'], founderSites: true, limit: 40 })
  })

  it('inside one company, names it and leaves out its industry, size, cities and websites', async () => {
    let sent: any = null
    const c = { start: async (b: unknown) => { sent = b; return { id: 's1' } }, poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
    const funnel = { plan: { places: ['Leeds'], placesOnly: false } } as any
    await verifiedPeopleSearch({ titles: ['Account Executive'], industries: ['Software Development'], companySizes: ['51-200'], country: 'GB', company: { ref: 'larkspur', name: 'Larkspur' }, count: 10 }, {}, { calls: c as any, sleep: async () => {}, now: () => 0, funnel: { ...funnel, prepare: async (p: PersonResult[]) => p, hidden: () => false, findableFirst: (p: PersonResult[]) => p, nextRound: () => false, finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }) } })
    expect(sent).toEqual({ titles: ['Account Executive'], locations: ['GB'], industries: [], sizes: [], companies: ['Larkspur'], companySlugs: ['larkspur'], limit: 40 })
    expect(logSearch).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.objectContaining({ company: 'larkspur' }) }))
  })

  it('goes inside the companies a round of the funnel names (Warm), as inside one, sending page names but never a numeric id', async () => {
    let sent: any = null
    const c = { start: async (b: unknown) => { sent = b; return { id: 's1' } }, poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
    const funnel = { plan: { places: [], placesOnly: false, companies: [{ ref: 'larkspur', name: 'Larkspur' }, { ref: '42', name: 'Barclays' }] } } as any
    await verifiedPeopleSearch({ titles: ['Founder'], industries: ['Banking'], country: 'GB', signals: ['warm'], count: 10 }, {}, { calls: c as any, sleep: async () => {}, now: () => 0, funnel: { ...funnel, prepare: async (p: PersonResult[]) => p, hidden: () => false, findableFirst: (p: PersonResult[]) => p, nextRound: () => false, finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }) } })
    expect(sent).toEqual({ titles: ['Founder'], locations: ['GB'], industries: [], sizes: [], companies: ['Larkspur', 'Barclays'], companySlugs: ['larkspur'], limit: 40 })
    expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ filters: expect.objectContaining({ signals: ['warm'] }) }))
  })

  it('asks the host for more people where a keyword, Hiring or Raised funding will leave some out here', async () => {
    const bodies: any[] = []
    const c = { start: async (b: unknown) => (bodies.push(b), { id: 's1' }), poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
    const run = (more: object) => verifiedPeopleSearch({ titles: ['Founder'], count: 10, ...more }, {}, { calls: c as any, sleep: async () => {}, now: () => 0 })
    await run({ keyword: 'software' })
    await run({ signals: ['hiring'] })
    await run({ signals: ['warm'] })
    // The keyword goes to the host too, for its own searches; signals never do.
    expect(bodies.map((b) => [b.limit, b.keyword, 'signals' in b])).toEqual([[80, 'software', false], [80, undefined, false], [40, undefined, false]])
  })

  it('keeps someone the host found the keyword on, though it is in nothing that came here', async () => {
    const c = calls([
      {
        found: 3,
        nextCursor: 3,
        people: [
          person({ profileUrl: 'https://x/in/a', name: 'A One', title: 'Founder', keywordFound: true, company: { name: 'Larkspur', slug: 'larkspur', url: null, industry: null, sizeBand: null, employees: null, website: null } }),
          person({ profileUrl: 'https://x/in/b', name: 'B Two', title: 'Founder', company: { name: 'Larkspur', slug: 'larkspur', url: null, industry: null, sizeBand: null, employees: null, website: null } }),
          person({ profileUrl: 'https://x/in/c', name: 'C Three', title: 'Founder', company: { name: 'Fintech Works', slug: 'fw', url: null, industry: null, sizeBand: null, employees: null, website: null } }),
        ],
      },
    ])
    const page = await verifiedPeopleSearch({ titles: ['Founder'], keyword: 'fintech', count: 5 }, {}, deps(c))
    expect(page.items.map((p) => p.lastName)).toEqual(['One', 'Three'])
    expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ noKeyword: 1 }) }))
  })

  it('leaves out, before the funnel, people the keyword is in nothing of, and says so when the page is short', async () => {
    const prepared: string[] = []
    const funnel: VerifiedFunnel = {
      prepare: async (people) => (prepared.push(...people.map((p) => p.lastName)), people),
      hidden: () => false,
      findableFirst: (people) => people,
      plan: { places: [], placesOnly: false },
      nextRound: () => false,
      finish: () => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }),
    }
    const at = (name: string, company: string, industry: string | null, title = 'Founder') => person({ profileUrl: `https://x/in/${name}`, name: `A ${name}`, title, company: { ...person().company, name: company, industry } })
    const c = calls([{ found: 4, nextCursor: 4, people: [at('one', 'Larkspur', 'Software Development'), at('two', 'Brightsoft', 'IT Services'), at('three', 'Harbour', 'Logistics', 'Founder, software'), at('four', 'Quill', null)] }])
    const page = await verifiedPeopleSearch({ titles: ['Founder'], keyword: 'Software', count: 5 }, {}, { ...deps(c), funnel })
    expect(page.items.map((p) => p.lastName)).toEqual(['one', 'three'])
    expect(prepared).toEqual(['one', 'three'])
    expect(page.warnings).toEqual(['Found 2 of the 5 asked for: the keyword left out 2 of the people found. Fewer filters find more.'])
    expect(page.details?.[0]).toMatch(/^2 people were left out because the keyword isn't in their job titles/)
    expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ hits: 4, shown: 2, noKeyword: 2 }), filters: expect.objectContaining({ keyword: true }) }))
  })

  describe('keywordFilter', () => {
    const who = (title: string, name: string | null, industry: string | null = null) => ({ title, company: name === null ? null : { name, industry } })
    it('takes each word of the keyword at the start of a word of the job title, employer or its industry', () => {
      const software = keywordFilter('software')!
      expect(software(who('VP Sales', 'Copperwick Analytics', 'Software Development'))).toBe(true)
      expect(software(who('VP Sales', 'Larkspur Software Ltd'))).toBe(true)
      expect(software(who('Head of Software', 'Acme'))).toBe(true)
      // Inside a word isn't a word of it.
      expect(software(who('VP Sales', 'Brightsoftware'))).toBe(false)
      expect(software(who('VP Sales', null))).toBe(false)
      // Every word, any case, accents and punctuation aside; a word's start is enough.
      expect(keywordFilter('Health  care')!(who('CTO', 'Lanternfish', 'Hospitals and Health Care'))).toBe(true)
      expect(keywordFilter('health insurance')!(who('CTO', 'Lanternfish', 'Hospitals and Health Care'))).toBe(false)
      expect(keywordFilter('logistic')!(who('Founder', 'Bramblefield', 'Transportation, Logistics, Supply Chain and Storage'))).toBe(true)
      expect(keywordFilter('cafe')!(who('Owner', 'Café Rouge'))).toBe(true)
      expect(keywordFilter('e-commerce')!(who('CEO', 'Shopwise', 'E-Commerce'))).toBe(true)
    })
    it('takes a word written as one that is two there, and the common shorthands for industries', () => {
      const lanternfish = who('VP Sales', 'Lanternfish Health', 'Hospitals and Health Care')
      expect(keywordFilter('healthcare')!(lanternfish)).toBe(true)
      expect(keywordFilter('health care')!(lanternfish)).toBe(true)
      expect(keywordFilter('ecommerce')!(who('CEO', 'Shopwise', 'E-Commerce'))).toBe(true)
      expect(keywordFilter('saas')!(who('VP Sales', 'Copperwick Analytics', 'Software Development'))).toBe(true)
      expect(keywordFilter('fintech')!(who('VP Sales', 'Ledgerly', 'Financial Services'))).toBe(true)
      expect(keywordFilter('fintech')!(who('VP Sales', 'Northbank', 'Banking'))).toBe(true)
      expect(keywordFilter('proptech')!(who('Founder', 'Keyhaus', 'Real Estate'))).toBe(true)
      // Still only what's there: the words in a row, at a word's start, and a shorthand's whole phrase.
      expect(keywordFilter('healthcare')!(who('VP Sales', 'Acme', 'Health and Fitness'))).toBe(false)
      expect(keywordFilter('carehealth')!(lanternfish)).toBe(false)
      expect(keywordFilter('ealthcare')!(lanternfish)).toBe(false)
      expect(keywordFilter('saas')!(who('VP Sales', 'Harbour Freight', 'Logistics'))).toBe(false)
      expect(keywordFilter('proptech')!(who('Founder', 'Keyhaus', 'Real Time Systems'))).toBe(false)
      // A shorthand is an industry's: never found in the job title.
      expect(keywordFilter('martech')!(who('Head of Marketing', 'Bramblefield Logistics', 'Transportation, Logistics, Supply Chain and Storage'))).toBe(false)
      expect(keywordFilter('martech')!(who('Head of Growth', 'Pixelpost', 'Marketing Services'))).toBe(true)
      expect(keywordFilter('saas')!(who('Software Engineer', 'Northbank', 'Banking'))).toBe(false)
      expect(keywordFilter('legaltech')!(who('Legal Counsel', 'Harbour Freight', 'Logistics'))).toBe(false)
      // The keyword itself still is: "marketing" keeps a Head of Marketing anywhere.
      expect(keywordFilter('marketing')!(who('Head of Marketing', 'Bramblefield Logistics', 'Logistics'))).toBe(true)
      // Words in a row are within one field: a company name's end and its industry's start don't join.
      expect(keywordFilter('healthcare')!(who('CTO', 'Acme Health', 'Care Services'))).toBe(false)
    })
    it('is no filter without a keyword', () => {
      expect(keywordFilter(undefined)).toBeNull()
      expect(keywordFilter('  ')).toBeNull()
      expect(keywordFilter('—')).toBeNull()
    })
  })

  describe('with the funnel', () => {
    /** Leaves out `gone`, and marks people at `dead` as catch-all (hidden, as the page hides them). */
    const funnel = (over: { gone?: string; dead?: string } = {}): VerifiedFunnel => ({
      prepare: async (people) => people.filter((p) => p.lastName !== over.gone).map((p) => (p.company === over.dead ? { ...p, catchAll: true } : p)),
      hidden: (p: PersonResult) => Boolean(p.catchAll),
      findableFirst: (people) => people,
      plan: { places: [], placesOnly: false },
      nextRound: () => false,
      finish: (items) => ({ counts: { hiddenUnverifiable: items.filter((p) => p.catchAll).length }, usage: { searchDeadDomain: items.filter((p) => p.catchAll).length }, details: ['left out'], resumed: true, nextCursor: null }),
    })
    const at = (name: string, company: string) => person({ profileUrl: `https://x/in/${name}`, name: `A ${name}`, company: { ...person().company, name: company } })

    /**
     * Holds people whose employers' signals aren't known yet (search.ts verifiedFunnel): `waiting`
     * at first, each shown once `known` says so, as the funnel's prepare does.
     */
    const waitingFunnel = (waiting: PersonResult[], known: () => string[]) => {
      const asked: number[] = []
      let still = [...waiting]
      const f: VerifiedFunnel = {
        ...funnel(),
        waiting: () => still.length,
        prepare: async (people) => {
          asked.push(people.length)
          const ready = still.filter((p) => known().includes(p.lastName))
          still = still.filter((p) => !known().includes(p.lastName))
          return [...ready, ...people]
        },
      }
      return { f, asked }
    }
    const heldPerson = (name: string): PersonResult => ({ firstName: 'A', lastName: name, title: 'Founder', company: 'Held', profileUrl: `https://x/in/${name}`, searchId: 'earlier' }) as PersonResult

    it('asks about people still waiting on polls that bring nobody new, and shows them, as this search', async () => {
      let pass = false
      const { f, asked } = waitingFunnel([heldPerson('late')], () => (pass ? ['late'] : []))
      const c = calls([
        { found: 1, nextCursor: 1, people: [at('one', 'Good')] },
        { found: 1, nextCursor: 1, people: [] },
        { found: 1, nextCursor: 1, people: [] },
      ])
      const poll = c.poll
      let polls = 0
      c.poll = async () => {
        // The host has his employer by the third poll.
        if (++polls === 3) pass = true
        return poll()
      }
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { ...deps(c), funnel: f })
      expect(page.items.map((p) => [p.lastName, p.searchId])).toEqual([['one', 'sid'], ['late', 'sid']])
      // At the start (held from an earlier page), with the first batch, and on each poll after with nobody new.
      expect(asked).toEqual([0, 1, 0, 0])
    })

    it('a page starts with who an earlier one left waiting, and keeps them if the host is busy', async () => {
      const { f } = waitingFunnel([heldPerson('late')], () => ['late'])
      const busy = { start: async () => null, poll: async () => null } as any
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: busy, sleep: async () => {}, now: () => 1_000, funnel: f })
      expect(page.items.map((p) => p.lastName)).toEqual(['late'])
      expect(page.warnings).toEqual(['Verified people search is busy right now — try again in a moment.'])
    })

    it('keeps hidden people on the page marked, but they neither fill it nor cost a credit', async () => {
      vi.mocked(recordUsage).mockClear()
      const onPeople = vi.fn()
      const c = calls([{ found: 3, nextCursor: 3, people: [at('one', 'Good'), at('two', 'Dead'), at('three', 'Dead')] }])
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, { onPeople }, { ...deps(c), funnel: funnel({ dead: 'Dead' }) })
      expect(page.items.map((p) => [p.lastName, Boolean(p.catchAll)])).toEqual([['one', false], ['two', true], ['three', true]])
      expect(onPeople.mock.calls[0][0].items).toHaveLength(3)
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ prospects: 1, prospectCredits: 1, searchShown: 1, searchDeadDomain: 2 }))
      expect(page.details).toEqual(['left out'])
      expect(page.resumed).toBe(true)
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ hits: 3, shown: 1, hiddenUnverifiable: 2 }) }))
    })

    it('carries on past hidden people until the page is full, then cancels the search', async () => {
      const cancel = vi.fn(async () => {})
      let i = 0
      const pages = [
        { status: 'running', found: 2, nextCursor: 2, people: [at('one', 'Dead'), at('two', 'Good')] },
        { status: 'running', found: 4, nextCursor: 4, people: [at('three', 'Good'), at('four', 'Good')] },
      ]
      const c = { start: async () => ({ id: 's1' }), poll: async () => pages[i++], cancel }
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 2 }, {}, { calls: c, sleep: async () => {}, now: () => 1_000, funnel: funnel({ dead: 'Dead' }) })
      expect(page.items.map((p) => p.lastName)).toEqual(['one', 'two', 'three'])
      expect(cancel).toHaveBeenCalledWith('s1')
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'full' }))
    })

    it('reads what is left after the host finishes, and has nothing to cancel', async () => {
      const cancel = vi.fn(async () => {})
      let i = 0
      const pages = [
        { status: 'done', found: 2, nextCursor: 1, people: [at('one', 'Good')] },
        { status: 'done', found: 2, nextCursor: null, people: [at('two', 'Good')] },
      ]
      const c = { start: async () => ({ id: 's1' }), poll: async () => pages[i++], cancel }
      const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: c, sleep: async () => {}, now: () => 1_000 })
      expect(page.items).toHaveLength(2)
      expect(cancel).not.toHaveBeenCalled()
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'done' }))
    })

    it('cancels at the time limit, and when the funnel fails', async () => {
      const cancel = vi.fn(async () => {})
      let t = 0
      const c = { start: async () => ({ id: 's1' }), poll: async () => ({ status: 'running', found: 0, nextCursor: null, people: [] }), cancel }
      await verifiedPeopleSearch({ titles: ['Founder'] }, {}, { calls: c, sleep: async () => {}, now: () => (t += 3 * 60_000) })
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'time limit' }))
      const failing = { ...funnel(), prepare: async () => { throw new Error('boom') } }
      const d = { ...c, poll: async () => ({ status: 'running', found: 1, nextCursor: 1, people: [at('one', 'Good')] }) }
      await expect(verifiedPeopleSearch({ titles: ['Founder'] }, {}, { calls: d, sleep: async () => {}, now: () => 1_000, funnel: failing })).rejects.toThrow('boom')
      expect(cancel).toHaveBeenCalledTimes(2)
    })

    it('asks the host for more than the page wants, up to its most', async () => {
      const sent: any[] = []
      const c = { start: async (b: unknown) => { sent.push(b); return { id: 's1' } }, poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
      await verifiedPeopleSearch({ titles: ['Founder'], count: 25 }, {}, { calls: c, sleep: async () => {}, now: () => 0 })
      await verifiedPeopleSearch({ titles: ['Founder'], count: 100 }, {}, { calls: c, sleep: async () => {}, now: () => 0 })
      expect(sent.map((b) => b.limit)).toEqual([100, 200])
    })

    it('sends the cities only when there are some, and carries the next cursor', async () => {
      const sent: any[] = []
      const c = { start: async (b: unknown) => { sent.push(b); return { id: 's1' } }, poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [] }) }
      const finish = vi.fn(() => ({ counts: {}, usage: {}, details: [], resumed: true, nextCursor: 'places:12' }))
      const page = await verifiedPeopleSearch({ titles: ['Founder'], cursor: 'places:6' }, {}, { calls: c, sleep: async () => {}, now: () => 0, funnel: { ...funnel(), plan: { places: ['Boston', 'Seattle'], placesOnly: true }, finish } })
      await verifiedPeopleSearch({ titles: ['Founder'] }, {}, { calls: c, sleep: async () => {}, now: () => 0 })
      expect(sent[0]).toMatchObject({ places: ['Boston', 'Seattle'], placesOnly: true })
      expect(sent[1]).not.toHaveProperty('places')
      expect(page.nextCursor).toBe('places:12')
      expect(finish).toHaveBeenCalledWith([], true, true, false)
      expect(logSearch).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.objectContaining({ page: 'more' }), counts: expect.objectContaining({ places: 2 }) }))
    })

    it('tells the funnel when the search failed, so it keeps its place', async () => {
      const finish = vi.fn(() => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null }))
      const c = { start: async () => ({ id: 's1' }), poll: async () => null }
      await verifiedPeopleSearch({ titles: ['Founder'] }, {}, { calls: c, sleep: async () => {}, now: () => 0, funnel: { ...funnel(), finish } })
      expect(finish).toHaveBeenCalledWith([], false, true, false)
    })

    describe('filling the page from the next cities', () => {
      /** A host that finds `each[n]` people on its nth search, and a funnel with `cities` batches of cities. */
      const rounds = (each: number[], cities = 5) => {
        const sent: any[] = []
        let n = 0
        const c = {
          start: async (b: unknown) => {
            sent.push(b)
            n++
            return { id: `s${n}` }
          },
          poll: async () => {
            const people = Array.from({ length: each[n - 1] ?? 0 }, (_, i) => person({ profileUrl: `https://x/in/${n}-${i}`, name: `A P${n}x${i}` }))
            return { status: 'done', found: people.length, nextCursor: null, people, stats: { searches: 10, engineErrors: 0, siteIgnored: 0, candidates: 5, rejected: { 'size mismatch': 2 } as Record<string, number> } }
          },
        }
        let at = 0
        const f: VerifiedFunnel = {
          ...funnel(),
          get plan() {
            return { places: [`City ${at}`], placesOnly: at > 0 }
          },
          nextRound: () => ++at < cities,
          finish: vi.fn(() => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: null })),
        }
        return { sent, c, f }
      }
      const run = (r: ReturnType<typeof rounds>, opts: { listening?: () => boolean }, count = 10, now: () => number = () => 0) =>
        verifiedPeopleSearch({ titles: ['Founder'], count }, opts, { calls: r.c, sleep: async () => {}, now, funnel: r.f })

      it('goes on to the next cities for what the page still wants, until it is full', async () => {
        const r = rounds([2, 8, 5])
        const onPeople = vi.fn()
        const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 10 }, { onPeople, listening: () => true }, { calls: r.c, sleep: async () => {}, now: () => 0, funnel: r.f })
        expect(page.items).toHaveLength(10)
        expect(onPeople).toHaveBeenCalledTimes(2)
        expect(r.sent.map((b) => [b.places, b.placesOnly, b.limit])).toEqual([[['City 0'], false, 40], [['City 1'], true, 32]])
        expect(r.f.finish).toHaveBeenCalledTimes(1)
      })

      it('logs one search, added up across its batches', async () => {
        await run(rounds([2, 3]), { listening: () => true })
        expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({
          stop: 'done',
          filters: expect.objectContaining({ page: 'first' }),
          counts: expect.objectContaining({ hits: 5, shown: 5, rounds: 3, places: 3, serpSearches: 30, candidates: 15, 'rejected: size mismatch': 6 }),
        }))
      })

      it('stops at three batches, and at the last city', async () => {
        const many = rounds([1, 1, 1, 1, 1])
        await run(many, { listening: () => true })
        expect(many.sent).toHaveLength(3)
        const few = rounds([1, 1, 1], 2)
        await run(few, { listening: () => true })
        expect(few.sent).toHaveLength(2)
      })

      it("doesn't go on for cities that found nobody", async () => {
        const r = rounds([1, 0, 5])
        await run(r, { listening: () => true })
        expect(r.sent).toHaveLength(2)
      })

      describe('where the host says a page is filled', () => {
        const fill = (r: ReturnType<typeof rounds>, opts: { listening?: () => boolean } = {}, now: () => number = () => 0, next: string | null = null) => {
          r.f.finish = vi.fn(() => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: next }))
          return verifiedPeopleSearch({ titles: ['Founder'], count: 10 }, opts, { calls: r.c, sleep: async () => {}, now, funnel: r.f, fillPage: () => true })
        }

        it('goes on past three batches, and past one that found nobody, with nobody watching, until the page is full', async () => {
          const r = rounds([1, 1, 0, 2, 3, 5], 9)
          const page = await fill(r, { listening: () => false })
          expect(page.items).toHaveLength(10)
          expect(r.sent).toHaveLength(6)
          expect(page.warnings).toEqual([])
          expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'full' }))
        })

        it('gives up on the rest after two batches in a row that found nobody, and says so', async () => {
          const r = rounds([3, 0, 0, 5], 9)
          const page = await fill(r, {}, () => 0, 'places:18')
          expect(r.sent).toHaveLength(3)
          expect(page.warnings).toEqual(['Found 3 of the 10 asked for: the last places searched had nobody. Load more tries the rest.'])
        })

        it("says it's everyone when there's nowhere left to search", async () => {
          const r = rounds([2, 1], 2)
          const page = await fill(r)
          expect(r.sent).toHaveLength(2)
          expect(page.warnings).toEqual(["Found 3 of the 10 asked for: that's everyone this search finds. Other job titles or fewer filters find more."])
        })

        it('starts no batch after twenty minutes, and says Load more carries on', async () => {
          const r = rounds([1, 1, 1, 1], 9)
          let t = 0
          // Each batch takes eleven minutes.
          const poll = r.c.poll
          r.c.poll = async () => {
            t += 11 * 60_000
            return poll()
          }
          const page = await fill(r, {}, () => t, 'places:12')
          expect(r.sent).toHaveLength(2)
          expect(page.warnings).toEqual(['Found 2 of the 10 asked for in the time one search runs. Load more carries on.'])
        })

        it("isn't how a page goes where the host hasn't said so", async () => {
          const r = rounds([1, 1, 1, 1, 1])
          const page = await run(r, { listening: () => true })
          expect(r.sent).toHaveLength(3)
          expect(page.warnings).toEqual([])
        })
      })

      it('only goes on for someone who is still there', async () => {
        const left = rounds([1, 1])
        await run(left, { listening: () => false })
        expect(left.sent).toHaveLength(1)
        const unasked = rounds([1, 1])
        await run(unasked, {})
        expect(unasked.sent).toHaveLength(1)
      })

      it('starts no more batches once it has taken long enough', async () => {
        let t = 0
        const r = rounds([1, 1, 1])
        await run(r, { listening: () => true }, 10, () => (t += 3 * 60_000))
        expect(r.sent).toHaveLength(1)
      })

      it('keeps who it has when a later batch fails, and tells the funnel', async () => {
        const r = rounds([2, 1])
        r.c.start = vi.fn().mockResolvedValueOnce({ id: 's1' }).mockResolvedValueOnce(null)
        let polled = false
        r.c.poll = async () => {
          polled = true
          return { status: 'done', found: 1, nextCursor: null, people: [person()], stats: { searches: 1, engineErrors: 0, siteIgnored: 0, candidates: 1, rejected: {} } }
        }
        const page = await run(r, { listening: () => true })
        expect(polled).toBe(true)
        expect(page.items).toHaveLength(1)
        expect(page.warnings).toEqual([])
        expect(r.f.finish).toHaveBeenCalledWith(page.items, false, true, false)
      })
    })

    describe('a batch the time limit cuts short', () => {
      const MIN = 60_000
      const who = (name: string) => person({ profileUrl: `https://x/in/${name}`, name: `A ${name}` })
      /** A host whose searches answer `answers[id]` in turn, then the last one again. */
      const host = (answers: Record<string, Array<{ status: string; found: number; nextCursor: number | null; people: any[] }>>) => {
        const polls: Array<[string, number]> = []
        const starts: any[] = []
        /** Starts and cancels, in the order they came. */
        const order: string[] = []
        const cancel = vi.fn(async (id: string) => void order.push(`cancel ${id}`))
        const calls = {
          start: async (b: unknown) => {
            starts.push(b)
            order.push('start')
            return { id: `s${starts.length}` }
          },
          poll: async (id: string, cursor: number) => {
            polls.push([id, cursor])
            const queue = answers[id] ?? []
            return queue.length > 1 ? queue.shift()! : queue[0] ?? { status: 'done', found: 0, nextCursor: null, people: [] }
          },
          cancel,
        }
        return { calls, polls, starts, cancel, order }
      }
      /** A funnel for a search with these filters that starts at `start`. */
      const from = (start: string | null, next: string | null = 'places:6') => ({
        ...funnel(),
        at: { start, key: (c: string | null) => `filters|${c ?? ''}` },
        finish: vi.fn((_items: PersonResult[], _ran: boolean, _cities?: boolean) => ({ counts: {}, usage: {}, details: [], resumed: false, nextCursor: next })),
      })

      it("isn't cancelled but finishes, and the next page takes who it found before searching its own cities", async () => {
        let t = 0
        const sleep = async () => {
          t += 8 * MIN
        }
        const h = host({
          s1: [{ status: 'running', found: 1, nextCursor: 1, people: [who('one')] }, { status: 'done', found: 3, nextCursor: null, people: [who('two'), who('three')] }],
          s2: [{ status: 'done', found: 1, nextCursor: null, people: [who('four')] }],
        })
        const held = createCutShortBatches(() => t)
        const first = await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: h.calls, sleep, now: () => t, funnel: from(null), cutShort: held })
        expect(first.items.map((p) => p.lastName)).toEqual(['one'])
        expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'time limit', counts: expect.objectContaining({ hits: 1, leftFinishing: 1 }) }))
        // It goes on from where the page stopped reading, and the host is left to finish.
        await vi.waitFor(() => expect(h.polls).toEqual([['s1', 0], ['s1', 1]]))
        expect(h.cancel).not.toHaveBeenCalled()

        const next = from('places:6', 'places:12')
        const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5, cursor: 'places:6' }, {}, { calls: h.calls, sleep, now: () => t, funnel: next, cutShort: held })
        expect(page.items.map((p) => p.lastName)).toEqual(['two', 'three', 'four'])
        expect(h.starts).toHaveLength(2)
        expect(h.polls.filter(([id]) => id === 's1')).toHaveLength(2)
        expect(next.finish).toHaveBeenCalledWith(page.items, true, true, false)
        expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ hits: 3, heldOver: 2, rounds: 1 }) }))
        expect(held.size()).toBe(0)
      })

      /** A first page the time limit cuts short, whose batch is still going at the host when the next page comes. */
      const stillGoing = async () => {
        let t = 0
        let sleeps = 0
        // The page's own wait passes the time limit; the batch's next one never ends.
        const sleep = () => (++sleeps === 1 ? Promise.resolve(void (t += 8 * MIN)) : new Promise<void>(() => {}))
        const h = host({
          s1: [
            { status: 'running', found: 1, nextCursor: 1, people: [who('one')] },
            { status: 'running', found: 2, nextCursor: 2, people: [who('two')] },
            { status: 'running', found: 4, nextCursor: 4, people: [who('three'), who('four')] },
          ],
          s2: [{ status: 'done', found: 1, nextCursor: null, people: [who('five')] }],
        })
        const held = createCutShortBatches(() => t)
        await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: h.calls, sleep, now: () => t, funnel: from(null), cutShort: held })
        await vi.waitFor(() => expect(h.polls).toHaveLength(2))
        const next = from('places:6')
        const page = (count: number) => verifiedPeopleSearch({ titles: ['Founder'], count, cursor: 'places:6' }, {}, { calls: h.calls, sleep, now: () => t, funnel: next, cutShort: held })
        return { h, next, page }
      }

      it("is stopped by the next page while it's still going, which takes who it has found and then searches its own cities", async () => {
        const { h, next, page } = await stillGoing()
        const res = await page(5)
        expect(res.items.map((p) => p.lastName)).toEqual(['two', 'three', 'four', 'five'])
        // The batch is read once more, from where it had got to, and stopped before the page's own cities are searched.
        expect(h.polls.filter(([id]) => id === 's1')).toEqual([['s1', 0], ['s1', 1], ['s1', 2]])
        expect(h.order).toEqual(['start', 'cancel s1', 'start'])
        expect(next.finish).toHaveBeenCalledWith(res.items, true, true, false)
        expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'done', counts: expect.objectContaining({ hits: 4, heldOver: 3, rounds: 1 }) }))
      })

      it('keeps the next page\'s own cities for later where who the batch found fills it', async () => {
        const { h, next, page } = await stillGoing()
        const res = await page(3)
        expect(res.items.map((p) => p.lastName)).toEqual(['two', 'three', 'four'])
        expect(h.cancel).toHaveBeenCalledWith('s1')
        expect(h.starts).toHaveLength(1)
        expect(next.finish).toHaveBeenCalledWith(res.items, true, false, true)
        expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ stop: 'full', counts: expect.objectContaining({ hits: 3, heldOver: 3, rounds: 0 }) }))
      })

      it('is cancelled at the host once it has had a few more minutes', async () => {
        let t = 0
        const sleep = async () => {
          t += 8 * MIN
        }
        const h = host({ s1: [{ status: 'running', found: 1, nextCursor: 1, people: [who('one')] }, { status: 'running', found: 2, nextCursor: 2, people: [who('two')] }] })
        const held = createCutShortBatches(() => t)
        await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: h.calls, sleep, now: () => t, funnel: from(null), cutShort: held })
        await vi.waitFor(() => expect(h.cancel).toHaveBeenCalledWith('s1'))
        // Who it found by then still comes first on the next page, which then searches its own cities.
        const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5, cursor: 'places:6' }, {}, { calls: h.calls, sleep, now: () => t, funnel: from('places:6'), cutShort: held })
        expect(page.items.map((p) => p.lastName)).toEqual(['two'])
        expect(h.starts).toHaveLength(2)
        expect(h.polls.filter(([id]) => id === 's1')).toHaveLength(2)
      })

      it('is held for one point of one search, and only for an hour', async () => {
        let t = 0
        const held = createCutShortBatches(() => t)
        const batch = (id: string) => ({ id, cursor: 0, rows: [], found: 0, stats: null, base: { found: 0, stats: null }, running: true, taken: false, at: t, cancel: vi.fn(async () => {}) })
        const a = batch('a')
        const b = batch('b')
        held.put('k', a)
        held.put('k', b)
        // One held in another's place is stopped at the host.
        expect(a.cancel).toHaveBeenCalled()
        expect(held.take('elsewhere')).toBeNull()
        expect(held.take('k')).toBe(b)
        expect(b.taken).toBe(true)
        expect(held.take('k')).toBeNull()
        const c = batch('c')
        held.put('j', c)
        t += 60 * MIN
        expect(held.take('j')).toBeNull()
        expect(c.cancel).toHaveBeenCalled()
      })

      it("comes after a page's own batch is busy at the host, with a warning, and keeps that page's place", async () => {
        let t = 0
        const sleep = async () => {
          t += 8 * MIN
        }
        const h = host({ s1: [{ status: 'running', found: 1, nextCursor: 1, people: [who('one')] }, { status: 'done', found: 2, nextCursor: null, people: [who('two')] }] })
        const held = createCutShortBatches(() => t)
        await verifiedPeopleSearch({ titles: ['Founder'], count: 5 }, {}, { calls: h.calls, sleep, now: () => t, funnel: from(null), cutShort: held })
        await vi.waitFor(() => expect(h.polls).toHaveLength(2))
        const busy = { ...h.calls, start: async () => null }
        const next = from('places:6')
        const page = await verifiedPeopleSearch({ titles: ['Founder'], count: 5, cursor: 'places:6' }, {}, { calls: busy, sleep, now: () => t, funnel: next, cutShort: held })
        expect(page.items.map((p) => p.lastName)).toEqual(['two'])
        expect(page.warnings[0]).toMatch(/busy/i)
        expect(next.finish).toHaveBeenCalledWith(page.items, true, false, false)
      })
    })

    it('logs what the host search did as counts', async () => {
      const stats = { searches: 3, engineErrors: 1, siteIgnored: 0, candidates: 9, rejected: { 'profile unavailable': 4 } }
      const c = { start: async () => ({ id: 's1' }), poll: async () => ({ status: 'done', found: 0, nextCursor: null, people: [], stats }) }
      await verifiedPeopleSearch({ titles: ['Founder'] }, {}, { calls: c, sleep: async () => {}, now: () => 0 })
      expect(logSearch).toHaveBeenLastCalledWith(expect.objectContaining({ counts: expect.objectContaining({ serpSearches: 3, serpErrors: 1, candidates: 9, 'rejected: profile unavailable': 4 }) }))
    })
  })
})

describe('warmUpHostSearch', () => {
  it('asks the host to warm up with the copy’s key, and nothing else', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"warming":2,"kept":0}', { status: 202 }))
    expect(await warmUpHostSearch(fetchImpl as unknown as typeof fetch)).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit]
    expect(String(url)).toBe('https://api.socialfetch.dev/v2/linkedin/people/warm')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ 'x-api-key': 'sfk_test' })
    expect(init.body).toBeUndefined()
  })

  it('is only a hint: a refusal or no answer is false, never an error', async () => {
    expect(await warmUpHostSearch((async () => new Response('', { status: 405 })) as unknown as typeof fetch)).toBe(false)
    expect(await warmUpHostSearch((async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch)).toBe(false)
  })
})
