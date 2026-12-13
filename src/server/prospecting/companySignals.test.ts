import { describe, expect, it } from 'vitest'
import { companySignals } from './companySignals'
import type { Signal } from './types'
import type { WebResult } from './webSearch'

// A self-hosted copy's own lookups (companySignals.ts), with a fake web search and an in-memory cache.

function fakeDb() {
  const kept = new Map<string, { signal: Signal | null; at: string }>()
  return {
    kept,
    getCompanySignal: (key: string, kind: string) => kept.get(`${key}|${kind}`) ?? null,
    setCompanySignal: (key: string, kind: string, signal: Signal | null, now = new Date()) => void kept.set(`${key}|${kind}`, { signal, at: now.toISOString() }),
  } as any
}

const hiringPage = (company: string, domain: string): WebResult[] => [{ url: `https://${domain}/careers`, title: `Careers | ${company}`, description: `${company} is hiring! We are looking for an Account Executive.` }]

describe('companySignals, with its own web search', () => {
  it('searches each company once a kind, keeps the answer, and answers from it next time', async () => {
    const db = fakeDb()
    const asked: string[] = []
    const search = async (query: string) => {
      asked.push(query)
      return query.includes('careers') && query.includes('Larkspur') ? hiringPage('Larkspur Labs', 'larkspurlabs.com') : []
    }
    const companies = [
      { name: 'Larkspur Labs', domain: 'larkspurlabs.com' },
      { name: 'Quillmark Studio', domain: null },
    ]
    const first = await companySignals(companies, { db, search, now: new Date('2026-10-16T12:00:00Z') })
    expect(first.signals['larkspurlabs.com']?.map((s) => s.kind)).toEqual(['hiring'])
    expect(first.signals['name:quillmark studio']).toBeUndefined()
    expect(first.pending).toEqual([])
    expect(asked).toEqual(['"Larkspur Labs" careers jobs', '"Larkspur Labs" funding round', '"Quillmark Studio" careers jobs', '"Quillmark Studio" funding round'])

    // From the cache: no more searches, the same answer.
    const again = await companySignals(companies, { db, search, now: new Date('2026-10-17T12:00:00Z') })
    expect(again.signals['larkspurlabs.com']?.[0].kind).toBe('hiring')
    expect(asked).toHaveLength(4)
    // Nothing found is kept a week for hiring: after that it's asked again.
    await companySignals(companies, { db, search, now: new Date('2026-10-25T12:00:00Z') })
    expect(asked.filter((q) => q.includes('Quillmark') && q.includes('careers'))).toHaveLength(2)
  })

  it('searches only the first few companies live, and says the rest are pending', async () => {
    const db = fakeDb()
    const search = async () => [] as WebResult[]
    const companies = Array.from({ length: 6 }, (_, i) => ({ name: `Company Number ${i}`, domain: `company${i}.example` }))
    const answer = await companySignals(companies, { db, search, liveMax: 2, kinds: ['hiring'] })
    expect(answer.pending).toEqual(['company2.example', 'company3.example', 'company4.example', 'company5.example'])
  })

  it('keeps nothing when a search fails, so it’s tried again', async () => {
    const db = fakeDb()
    const search = async () => {
      throw new Error('down')
    }
    const answer = await companySignals([{ name: 'Larkspur Labs', domain: 'larkspurlabs.com' }], { db, search, kinds: ['hiring'] })
    expect(answer.pending).toEqual(['larkspurlabs.com'])
    expect(db.kept.size).toBe(0)
  })
})

describe('fundedCompaniesAhead, from a hosted copy’s host', () => {
  const raised = { kind: 'funding', label: 'Raised $5M Seed · Dec 2026', at: '2026-12-03', source: 'web' }
  const hosted = (signals: boolean) => {
    Object.assign(process.env, { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme' })
    ;(globalThis as any).__hostRules = { rules: {}, signals }
    return () => {
      for (const k of ['PROSPECTING_MANAGED', 'REACHER_URL', 'REACHER_SECRET']) delete process.env[k]
      delete (globalThis as any).__hostRules
    }
  }

  it('asks once for a country, keeps the answer a few minutes, and takes only companies that come with a funding signal', async () => {
    const { forgetCompaniesAhead, fundedCompaniesAhead } = await import('./companySignals')
    forgetCompaniesAhead()
    const undo = hosted(true)
    try {
      const asked: any[] = []
      const fetchImpl = (async (url: string, init: RequestInit) => {
        asked.push({ url, body: JSON.parse(String(init.body)), secret: (init.headers as Record<string, string>)['x-reacher-secret'] })
        return Response.json({ companies: [{ name: 'Larkspur Labs', domain: null, signals: [raised] }, { name: 'Larkspur Labs Ltd', signals: [raised] }, { name: 'No Signal Co', signals: [] }, { name: '', signals: [raised] }] })
      }) as unknown as typeof fetch
      const first = await fundedCompaniesAhead({ country: 'United Kingdom', fetchImpl, now: 0 })
      expect(first).toEqual([{ name: 'Larkspur Labs', domain: null, signals: [raised] }])
      expect(asked).toEqual([{ url: 'https://services.magpie.test/v1/signal-companies', body: { kinds: ['funding'], country: 'United Kingdom', limit: 100 }, secret: 'vt_mc_acme' }])
      await fundedCompaniesAhead({ country: 'united kingdom', fetchImpl, now: 60_000 })
      expect(asked).toHaveLength(1)
      await fundedCompaniesAhead({ country: 'United Kingdom', fetchImpl, now: 11 * 60_000 })
      await fundedCompaniesAhead({ fetchImpl, now: 11 * 60_000 })
      expect(asked.map((a) => a.body.country)).toEqual(['United Kingdom', 'United Kingdom', null])
    } finally {
      undo()
    }
  })

  it('gives none where the host has none to give: an older host, one that’s down, no signals there, or a copy that isn’t hosted', async () => {
    const { forgetCompaniesAhead, fundedCompaniesAhead } = await import('./companySignals')
    forgetCompaniesAhead()
    let calls = 0
    const notFound = (async () => (calls++, new Response('', { status: 404 }))) as unknown as typeof fetch
    const down = (async () => { throw new Error('down') }) as unknown as typeof fetch
    expect(await fundedCompaniesAhead({ fetchImpl: notFound })).toEqual([])
    expect(calls).toBe(0)
    let undo = hosted(false)
    expect(await fundedCompaniesAhead({ fetchImpl: notFound })).toEqual([])
    expect(calls).toBe(0)
    undo()
    undo = hosted(true)
    try {
      expect(await fundedCompaniesAhead({ fetchImpl: notFound })).toEqual([])
      expect(await fundedCompaniesAhead({ fetchImpl: down })).toEqual([])
      // Not kept: asked again next time.
      expect(await fundedCompaniesAhead({ fetchImpl: notFound })).toEqual([])
      expect(calls).toBe(2)
    } finally {
      undo()
    }
  })
})

describe('companySignals, asked of a hosted copy’s host', () => {
  it('sends each company’s LinkedIn page name where the search gave one, never LinkedIn’s number for it', async () => {
    const { pageNameOf } = await import('./signals')
    expect([pageNameOf('larkspur-labs'), pageNameOf('1234567'), pageNameOf(''), pageNameOf(null), pageNameOf('not a page name')]).toEqual(['larkspur-labs', null, null, null, null])
    Object.assign(process.env, { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme' })
    ;(globalThis as any).__hostRules = { rules: {}, signals: true }
    try {
      let sent: any = null
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body))
        return Response.json({ signals: {}, pending: [] })
      }) as unknown as typeof fetch
      await companySignals(
        [
          { name: 'Larkspur Labs', domain: 'larkspurlabs.com', slug: 'larkspur-labs' },
          { name: 'Quillmark Studio', domain: null, slug: '1234567' },
          { name: 'Fernhill Bio', domain: 'fernhill.example' },
        ],
        { kinds: ['hiring'], fetchImpl },
      )
      expect(sent.companies.map((c: any) => [c.name, c.slug])).toEqual([['Larkspur Labs', 'larkspur-labs'], ['Quillmark Studio', null], ['Fernhill Bio', null]])
    } finally {
      for (const k of ['PROSPECTING_MANAGED', 'REACHER_URL', 'REACHER_SECRET']) delete process.env[k]
      delete (globalThis as any).__hostRules
    }
  })
})
