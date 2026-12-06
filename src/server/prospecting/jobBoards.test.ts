import { describe, expect, it } from 'vitest'
import { BOARDS, boardIsTheirs, boardSignal, boardsIn, careersLinks, confirmByBoard, guessedSlugs, jobBoardHiring, listDate, openRoles, type BoardList, askBoard, boardBy, boardOf } from './jobBoards'
import type { PageAnswer } from './publicPage'

// Made-up companies; the lists are shaped like the real systems' answers (checked 2026-12-02).
const now = new Date('2026-12-02T12:00:00Z')
const system = (id: string) => BOARDS.find((b) => b.id === id)!
const larkspur = { name: 'Larkspur Labs Ltd', domain: 'larkspurlabs.co.uk' }

describe('reading the lists', () => {
  it('reads Greenhouse, with its name for the company and when each job was first posted', () => {
    const list = system('greenhouse').read(JSON.stringify({ jobs: [{ title: 'Data Engineer', company_name: 'Larkspur Labs', first_published: '2026-11-20T05:57:00-05:00', absolute_url: 'https://job-boards.eu.greenhouse.io/larkspurlabs/jobs/1' }], meta: { total: 1 } }))
    expect(list?.company).toBe('Larkspur Labs')
    expect(list?.jobs[0].postedAt?.toISOString().slice(0, 10)).toBe('2026-11-20')
  })

  it('reads Lever, Ashby (listed jobs only), Workable, Recruitee (published only) and Breezy', () => {
    expect(system('lever').read(JSON.stringify([{ text: 'Designer', createdAt: 1786469891368, hostedUrl: 'https://jobs.lever.co/larkspurlabs/1', descriptionPlain: 'At Larkspur Labs…' }]))?.jobs).toHaveLength(1)
    expect(system('ashby').read(JSON.stringify({ jobs: [{ title: 'A', isListed: true }, { title: 'B', isListed: false }] }))?.jobs.map((j) => j.title)).toEqual(['A'])
    expect(system('workable').read(JSON.stringify({ name: 'Larkspur Labs', jobs: [{ title: 'A', published_on: '2026-11-26' }] }))?.company).toBe('Larkspur Labs')
    const recruitee = system('recruitee').read(JSON.stringify({ offers: [{ title: 'A', status: 'published', published_at: '2026-11-27 15:40:24 UTC', company_name: 'Larkspur' }, { title: 'B', status: 'closed' }] }))
    expect(recruitee?.jobs.map((j) => j.title)).toEqual(['A'])
    expect(recruitee?.jobs[0].postedAt?.toISOString()).toBe('2026-11-27T15:40:24.000Z')
    expect(system('breezy').read(JSON.stringify([{ name: 'A', published_date: '2024-02-15T14:37:22.684Z', company: { name: 'Larkspur Labs' } }]))?.company).toBe('Larkspur Labs')
  })

  it('reads Teamtailor’s feed and Personio’s XML', () => {
    const rss = '<?xml version="1.0"?><rss><channel><title>Larkspur Labs</title><link>https://x</link><item><title>Product Manager</title><pubDate>Mon, 23 Nov 2026 16:28:48 +0000</pubDate><link>https://larkspurlabs.teamtailor.com/jobs/1</link><description><![CDATA[<p>Join Larkspur Labs</p>]]></description></item></channel></rss>'
    const tt = system('teamtailor').read(rss)
    expect(tt?.company).toBe('Larkspur Labs')
    expect(tt?.jobs[0]).toMatchObject({ title: 'Product Manager', text: 'Join Larkspur Labs' })
    expect(tt?.jobs[0].postedAt?.toISOString().slice(0, 10)).toBe('2026-11-23')
    const xml = '<?xml version="1.0"?><workzag-jobs><position><id>1</id><subcompany>Larkspur Labs GmbH</subcompany><name>Engineer</name><createdAt>2026-11-24T13:43:10+00:00</createdAt></position></workzag-jobs>'
    expect(system('personio').read(xml)).toMatchObject({ company: 'Larkspur Labs GmbH', jobs: [{ title: 'Engineer' }] })
  })

  it('isn’t fooled by an answer that isn’t a list', () => {
    expect(system('greenhouse').read('{"status":404,"error":"Job board not found"}')).toBeNull()
    expect(system('teamtailor').read('<!DOCTYPE html><html></html>')).toBeNull()
    // SmartRecruiters answers a company it doesn't know as one with no jobs.
    expect(system('smartrecruiters').read('{"offset":0,"limit":100,"totalFound":0,"content":[]}')).toBeNull()
  })

  it('reads the dates the lists use', () => {
    expect(listDate(1786469891368)?.getUTCFullYear()).toBe(2026)
    expect(listDate('2026-11-27 15:40:24 UTC')?.toISOString()).toBe('2026-11-27T15:40:24.000Z')
    expect(listDate('Mon, 23 Nov 2026 16:28:48 +0000')?.toISOString()).toBe('2026-11-23T16:28:48.000Z')
    expect(listDate('soon')).toBeNull()
  })
})

describe('finding a board in a page', () => {
  it('finds links, embeds and scripts, by system and name', () => {
    const html = `
      <a href="https://boards.greenhouse.io/larkspurlabs">Jobs</a>
      <script src="https://boards.greenhouse.io/embed/job_board/js?for=larkspurlabs"></script>
      <iframe src="//jobs.ashbyhq.com/larkspur/embed"></iframe>
      <script>{"url":"https:\\/\\/larkspur.teamtailor.com\\/jobs"}</script>
      <a href="https://apply.workable.com/larkspur-labs/j/ABC123/">A job</a>`
    expect(boardsIn(html).map((b) => `${b.system.id}:${b.slug}`).sort()).toEqual(['ashby:larkspur', 'greenhouse:larkspurlabs', 'teamtailor:larkspur', 'workable:larkspur-labs'])
  })

  it('leaves out the systems’ own pages', () => {
    expect(boardsIn('<a href="https://www.teamtailor.com/">Teamtailor</a><a href="https://www.greenhouse.io/">GH</a><a href="https://apply.workable.com/api/v1/x">x</a>')).toEqual([])
  })

  it('finds the same site’s careers page, the address first', () => {
    const html = '<a href="/about">About</a><a href="/join-us">Join us</a><a href="https://careers.larkspurlabs.co.uk/">Work here</a><a href="/team">We\'re hiring</a><a href="https://elsewhere.com/careers">Other</a>'
    const same = (host: string) => host.endsWith('larkspurlabs.co.uk')
    expect(careersLinks(html, 'https://www.larkspurlabs.co.uk/', same)).toEqual(['https://www.larkspurlabs.co.uk/join-us', 'https://careers.larkspurlabs.co.uk/', 'https://www.larkspurlabs.co.uk/team'])
  })
})

describe('whose board', () => {
  const list = (over: Partial<BoardList>): BoardList => ({ jobs: [], company: null, ...over })
  const job = (over: Partial<BoardList['jobs'][number]> = {}) => ({ title: 'Engineer', postedAt: null, url: null, text: '', ...over })

  it('guesses names from the domain, as parseHiring takes them', () => {
    expect(guessedSlugs(larkspur)).toEqual(['larkspurlabs'])
    expect(guessedSlugs({ name: 'Acme Widgets', domain: 'acme-widgets.com' })).toEqual(['acme-widgets', 'acmewidgets'])
    expect(guessedSlugs({ name: 'Bramble', domain: 'getbramble.io' })).toEqual(['getbramble', 'bramble'])
    expect(guessedSlugs({ name: 'Bramble', domain: 'hellobramble.com' })).toEqual(['hellobramble'])
  })

  it('takes a board that points to their site or names their domain', () => {
    expect(boardIsTheirs(larkspur, list({ jobs: [job({ url: 'https://www.larkspurlabs.co.uk/careers?gh_jid=1' })] }), 'larkspurlabs')).toBe(true)
    expect(boardIsTheirs(larkspur, list({ jobs: [job({ text: 'Apply at larkspurlabs.co.uk today' })] }), 'larkspurlabs')).toBe(true)
  })

  it('takes the board’s own name for them only when it’s the same, and a shared name never', () => {
    expect(boardIsTheirs(larkspur, list({ company: 'Larkspur Labs', jobs: [job()] }), 'larkspurlabs')).toBe(true)
    expect(boardIsTheirs(larkspur, list({ company: 'Larkspur Health', jobs: [job()] }), 'larkspurlabs')).toBe(false)
    expect(boardIsTheirs({ name: 'Bramble', domain: 'bramble.co.uk' }, list({ company: 'Bramble', jobs: [job()] }), 'bramble')).toBe(false)
  })

  it('takes a one-word name’s board at a .com, where the boards’ namesake usually is', () => {
    expect(boardIsTheirs({ name: 'Brambleworks', domain: 'brambleworks.com' }, list({ company: 'Brambleworks', jobs: [job()] }), 'brambleworks')).toBe(true)
    expect(boardIsTheirs({ name: 'Brambleworks', domain: 'brambleworks.co.uk' }, list({ company: 'Brambleworks', jobs: [job()] }), 'brambleworks')).toBe(false)
  })

  it('takes their name in a job’s words where the board gives no name', () => {
    expect(boardIsTheirs(larkspur, list({ jobs: [job({ text: 'At Larkspur Labs we build…' })] }), 'larkspurlabs')).toBe(true)
    expect(boardIsTheirs(larkspur, list({ jobs: [job({ text: 'We build things.' })] }), 'larkspurlabs')).toBe(false)
  })

  it('takes a board named after the company rather than its domain only by its site or domain', () => {
    const paradigm = { name: 'Paradigm', domain: 'neparadigm.com' }
    expect(boardIsTheirs(paradigm, list({ jobs: [job({ text: 'Paradigm is an investment firm' })] }), 'paradigm')).toBe(false)
    expect(boardIsTheirs({ name: 'Larkspur Labs', domain: 'getlarkspurlabs.com' }, list({ company: 'Larkspur Labs', jobs: [job()] }), 'larkspurlabs')).toBe(false)
    expect(boardIsTheirs(paradigm, list({ jobs: [job({ url: 'https://neparadigm.com/jobs/1' })] }), 'paradigm')).toBe(true)
  })

  it('doesn’t take a one-word name from a job’s words', () => {
    expect(boardIsTheirs({ name: 'Brambleworks', domain: 'brambleworks.com' }, list({ jobs: [job({ text: 'You will use Brambleworks daily' })] }), 'brambleworks')).toBe(false)
  })
})

describe('the signal', () => {
  const board = { system: system('ashby'), slug: 'larkspurlabs' }
  const posted = (iso: string) => ({ title: 'Engineer', postedAt: new Date(iso), url: null, text: '' })

  it('counts open roles, leaving out standing ads, and says when the latest was posted', () => {
    const list: BoardList = { company: null, jobs: [posted('2026-10-01T00:00:00Z'), posted('2026-11-20T00:00:00Z'), { ...posted('2026-11-25T00:00:00Z'), title: 'General Application' }] }
    expect(openRoles(list)).toBe(2)
    expect(boardSignal(board, list, now)).toEqual({
      kind: 'hiring',
      label: 'Hiring · 2 open roles',
      detail: 'Listed on their Ashby job board, the latest posted 20 Nov 2026.',
      at: '2026-11-20',
      url: 'https://jobs.ashbyhq.com/larkspurlabs',
      source: 'web',
    })
  })

  it('is nothing when only standing ads are open', () => {
    expect(boardSignal(board, { company: null, jobs: [{ ...posted('2026-11-25T00:00:00Z'), title: 'Talent pool' }] }, now)).toBeNull()
  })

  it('counts the jobs a list says it has beyond those it gave', () => {
    expect(openRoles({ company: null, total: 140, jobs: Array.from({ length: 100 }, () => posted('2026-11-01T00:00:00Z')) })).toBe(140)
  })
})

describe('confirmByBoard', () => {
  const found = { kind: 'hiring' as const, label: 'Hiring · 6 open roles', at: '2026-12-02', url: 'https://jobs.ashbyhq.com/larkspurlabs', source: 'web' as const }
  const answering = (body: unknown, status = 200) => async () => ({ status, body: JSON.stringify(body) })

  it('gives the board’s count and date now', async () => {
    const s = await confirmByBoard(found, { fetchList: answering({ jobs: [{ title: 'Engineer', publishedAt: '2026-11-30T00:00:00Z' }] }), now })
    expect(s).toMatchObject({ label: 'Hiring · 1 open role', at: '2026-11-30' })
  })

  it('drops it when the board has nothing open any more', async () => {
    expect(await confirmByBoard(found, { fetchList: answering({ jobs: [] }), now })).toBeNull()
  })

  it('leaves it be when the list can’t be asked, or it wasn’t a board’s page', async () => {
    expect(await confirmByBoard(found, { fetchList: answering({}, 503), now })).toBe(found)
    const careers = { ...found, url: 'https://www.larkspurlabs.co.uk/careers' }
    expect(await confirmByBoard(careers, { fetchList: answering({ jobs: [] }), now })).toBe(careers)
    expect(await confirmByBoard(null, { fetchList: answering({ jobs: [] }), now })).toBeNull()
  })
})

describe('jobBoardHiring', () => {
  const page = (html: string, url = 'https://www.larkspurlabs.co.uk/'): PageAnswer => ({ page: { url, html } })
  const lists = (answers: Record<string, unknown>) => {
    const asked: string[] = []
    return {
      asked,
      fetchList: async (url: string) => {
        asked.push(url)
        const body = answers[url]
        return body === undefined ? { status: 404, body: '' } : { status: 200, body: typeof body === 'string' ? body : JSON.stringify(body) }
      },
    }
  }

  it('takes the board their home page links to, and asks nothing else', async () => {
    const l = lists({ 'https://api.ashbyhq.com/posting-api/job-board/larkspur': { jobs: [{ title: 'Engineer', publishedAt: '2026-11-20T00:00:00Z' }] } })
    const read = async () => page('<a href="https://jobs.ashbyhq.com/larkspur">Careers</a>')
    const a = await jobBoardHiring(larkspur, { readPage: read, fetchList: l.fetchList, now })
    expect(a).toMatchObject({ found: true, how: 'site', system: 'ashby', signal: { label: 'Hiring · 1 open role' } })
    expect(l.asked).toEqual(['https://api.ashbyhq.com/posting-api/job-board/larkspur'])
  })

  it('follows the home page to its careers page, and takes a board with nothing open as the answer', async () => {
    const l = lists({ 'https://boards-api.greenhouse.io/v1/boards/larkspur/jobs': { jobs: [] } })
    const pages: string[] = []
    const read = async (url: string) => {
      pages.push(url)
      return url.endsWith('/join-us') ? page('<script src="https://boards.greenhouse.io/embed/job_board/js?for=larkspur"></script>', url) : page('<a href="/join-us">Join us</a>')
    }
    const a = await jobBoardHiring(larkspur, { readPage: read, fetchList: l.fetchList, now })
    expect(a).toMatchObject({ found: true, how: 'site', signal: null })
    expect(pages).toEqual(['https://larkspurlabs.co.uk/', 'https://www.larkspurlabs.co.uk/join-us'])
  })

  it('takes a careers page that sends you to a board', async () => {
    const l = lists({ 'https://api.lever.co/v0/postings/larkspur?mode=json': [{ text: 'Engineer', createdAt: Date.parse('2026-11-01') }] })
    const read = async (url: string): Promise<PageAnswer> => (url.endsWith('/careers') ? { page: null, offSite: 'https://jobs.lever.co/larkspur' } : page('<p>Nothing linked</p>'))
    expect(await jobBoardHiring(larkspur, { readPage: read, fetchList: l.fetchList, now })).toMatchObject({ found: true, how: 'site', system: 'lever' })
  })

  it('with nothing on their site, asks boards named after the domain, taking only one that ties itself to them', async () => {
    const l = lists({
      'https://boards-api.greenhouse.io/v1/boards/larkspurlabs/jobs': { jobs: [{ title: 'Engineer', company_name: 'Larkspur Health' }] },
      'https://apply.workable.com/api/v1/widget/accounts/larkspurlabs': { name: 'Larkspur Labs', jobs: [{ title: 'Engineer' }, { title: 'Designer' }] },
    })
    const a = await jobBoardHiring(larkspur, { readPage: async () => ({ page: null }), fetchList: l.fetchList, now })
    expect(a).toMatchObject({ found: true, how: 'guess', system: 'workable', signal: { label: 'Hiring · 2 open roles' } })
    expect(l.asked.length).toBe(BOARDS.length)
  })

  it('doesn’t take an empty board found by its name: an old account left behind', async () => {
    const l = lists({ 'https://apply.workable.com/api/v1/widget/accounts/larkspurlabs': { name: 'Larkspur Labs', jobs: [] } })
    expect(await jobBoardHiring(larkspur, { readPage: async () => ({ page: null }), fetchList: l.fetchList, now })).toMatchObject({ found: false })
  })

  it('says nothing was found when no board of theirs answered, so the web is searched', async () => {
    const l = lists({ 'https://boards-api.greenhouse.io/v1/boards/larkspurlabs/jobs': { jobs: [{ title: 'Engineer', company_name: 'Someone Else' }] } })
    expect(await jobBoardHiring(larkspur, { readPage: async () => ({ page: null }), fetchList: l.fetchList, now })).toMatchObject({ found: false, signal: null })
  })

  it('does nothing without a domain', async () => {
    const l = lists({})
    expect(await jobBoardHiring({ name: 'Larkspur Labs' }, { readPage: async () => ({ page: null }), fetchList: l.fetchList, now })).toMatchObject({ found: false, pagesRead: 0, listsAsked: 0 })
  })
})

describe('a board asked for a caller that keeps it', () => {
  const greenhouse = boardBy('greenhouse', 'acme')!
  const body = JSON.stringify({
    jobs: [{ title: 'Backend Engineer', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1', first_published: '2026-11-20T10:00:00Z', company_name: 'Acme', content: '&lt;p&gt;We use Go &amp;amp; Postgres.&lt;/p&gt;', departments: [{ name: 'Engineering' }] }],
  })

  it('asks for the jobs’ words where the system has them, and falls back to the plain list', async () => {
    const asked: string[] = []
    const list = await askBoard(greenhouse, {
      words: true,
      fetchList: async (url) => {
        asked.push(url)
        return url.includes('content=true') ? { status: 200, body } : { status: 500, body: '' }
      },
    })
    expect(asked).toEqual(['https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true'])
    expect(list?.jobs[0]).toMatchObject({ title: 'Backend Engineer', team: 'Engineering' })
    expect(list?.jobs[0].text).toContain('We use Go')

    const plain = await askBoard(greenhouse, { words: true, fetchList: async (url) => (url.includes('content=true') ? { status: 200, body: '' } : { status: 200, body: '{"jobs":[]}' }) })
    expect(plain).toEqual({ company: null, jobs: [] })
    expect(await askBoard(greenhouse, { fetchList: async () => ({ status: 404, body: '' }) })).toBeNull()
  })

  it('knows a kept board by its system and name, and an address’s board', () => {
    expect(boardBy('nosuch', 'acme')).toBeNull()
    expect(boardBy('lever', '../x')).toBeNull()
    expect(boardOf(new URL('https://jobs.ashbyhq.com/linear/abc'))).toMatchObject({ slug: 'linear' })
    expect(boardOf(new URL('https://example.com/jobs'))).toBeNull()
  })
})
