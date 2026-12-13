import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_RULES, formatSharingOn, hostCompaniesPerRound, prospectingRules, refreshHostRules } from './hostRules'

const KEYS = ['PROSPECTING_MANAGED', 'SENDING_MANAGED', 'REACHER_URL', 'REACHER_SECRET'] as const
const original = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

beforeEach(() => {
  delete (globalThis as any).__hostRules
  Object.assign(process.env, { PROSPECTING_MANAGED: 'on', REACHER_URL: 'https://services.magpie.test', REACHER_SECRET: 'vt_mc_acme' })
})
afterEach(() => {
  for (const k of KEYS) (original[k] === undefined ? delete process.env[k] : (process.env[k] = original[k]))
  delete (globalThis as any).__hostRules
})

describe('host rules', () => {
  it('use the defaults until the host answers, then its rules, kept in range', async () => {
    expect(prospectingRules()).toEqual(DEFAULT_RULES)
    expect(formatSharingOn()).toBe(false)
    const answer = await refreshHostRules(reply({ rules: { formatConfirmed: 0.9, firstBatch: 24.6, holdHours: 500, maxBounceRate: 0.01 }, formatSharing: true, eventsPending: true }))
    expect(answer).toMatchObject({ formatSharing: true, eventsPending: true })
    expect(prospectingRules()).toEqual({ formatConfirmed: 0.9, firstBatch: 25, holdHours: DEFAULT_RULES.holdHours, maxBounceRate: 0.01 })
    expect(formatSharingOn()).toBe(true)
  })

  it("keep the copy's share of the host's verification, when the host gives one", async () => {
    const { hostCheckShare } = await import('./hostRules')
    expect(hostCheckShare()).toBeNull()
    await refreshHostRules(reply({ rules: {}, checks: { perMinute: 15.7, perDay: 600 } }))
    expect(hostCheckShare()).toEqual({ perMinute: 15, perDay: 600 })
    await refreshHostRules(reply({ rules: {}, checks: { perMinute: 15, perDay: 600, perProvider: { google: 10, microsoft: 6, other: 40 } } }))
    expect(hostCheckShare()).toEqual({ perMinute: 15, perDay: 600, perProvider: { google: 10, microsoft: 6, other: 15 } })
    await refreshHostRules(reply({ rules: {}, checks: { perMinute: 0, perDay: 600 } }))
    expect(hostCheckShare()).toBeNull()
  })

  it("say whether the host has a shared database open, and whether this copy contributes", async () => {
    const { sharedDatabase } = await import('./hostRules')
    expect(sharedDatabase()).toBeNull()
    await refreshHostRules(reply({ rules: {}, pool: { available: false, contributing: false, termsVersion: '2026-10' } }))
    expect(sharedDatabase()).toBeNull()
    await refreshHostRules(reply({ rules: {}, pool: { available: true, contributing: true, termsVersion: '2026-10', termsUrl: 'https://magpie.test/legal/contributor-terms' } }))
    expect(sharedDatabase()).toEqual({ canJoin: true, search: false, contributing: true, byDefault: false, termsVersion: '2026-10', termsUrl: 'https://magpie.test/legal/contributor-terms' })
    await refreshHostRules(reply({ rules: {}, pool: { available: true, contributing: 'yes', byDefault: true, termsVersion: '2026-10', termsUrl: 'javascript:alert(1)' } }))
    expect(sharedDatabase()).toEqual({ canJoin: true, search: false, contributing: false, byDefault: true, termsVersion: '2026-10', termsUrl: null })
    // Searching can be on for everyone before, or without, joining being open.
    await refreshHostRules(reply({ rules: {}, pool: { available: false, search: true, contributing: false, termsVersion: '2026-10' } }))
    expect(sharedDatabase()).toMatchObject({ canJoin: false, search: true })
    delete process.env.PROSPECTING_MANAGED
    expect(sharedDatabase()).toBeNull()
  })

  it('say whether inbox warmup is on the plan, or what adding it would cost', async () => {
    process.env.SENDING_MANAGED = 'on'
    const { hostInboxWarmup, hostWarmupPurchase } = await import('./hostRules')
    await refreshHostRules(reply({ rules: {}, inboxWarmup: { available: true, maxSenders: 1, signal: 'healthy' } }))
    expect(hostInboxWarmup()).toEqual({ maxSenders: 1, signal: 'healthy' })
    expect(hostWarmupPurchase()).toBeNull()
    // Not on the plan but for sale: still no warmup, as a copy from before it was sold sees it.
    await refreshHostRules(reply({ rules: {}, inboxWarmup: { available: false, purchasable: { price: ' $7 ', perDay: 20 } } }))
    expect(hostInboxWarmup()).toBeNull()
    expect(hostWarmupPurchase()).toEqual({ price: '$7', perDay: 20 })
    for (const purchasable of [{ price: '', perDay: 20 }, { price: 5, perDay: 20 }, { price: 'x'.repeat(17), perDay: 20 }, { price: '£5', perDay: 0 }, { price: '£5', perDay: 2.5 }, { price: '£5' }, null]) {
      await refreshHostRules(reply({ rules: {}, inboxWarmup: { available: false, purchasable } }))
      expect(hostWarmupPurchase()).toBeNull()
    }
    await refreshHostRules(reply({ rules: {} }))
    expect([hostInboxWarmup(), hostWarmupPurchase()]).toEqual([null, null])
    // Only where the host's mail server sends.
    await refreshHostRules(reply({ rules: {}, inboxWarmup: { available: false, purchasable: { price: '£5', perDay: 20 } } }))
    delete process.env.SENDING_MANAGED
    expect(hostWarmupPurchase()).toBeNull()
  })

  it('say how many companies a round of a search goes inside, where the host searches each once for all the titles', async () => {
    expect(hostCompaniesPerRound()).toBeNull()
    await refreshHostRules(reply({ rules: {} }))
    expect(hostCompaniesPerRound()).toBeNull()
    await refreshHostRules(reply({ rules: {}, companiesPerRound: 25 }))
    expect(hostCompaniesPerRound()).toBe(25)
    // Never more than a request takes, and nothing that isn't a count.
    await refreshHostRules(reply({ rules: {}, companiesPerRound: 400 }))
    expect(hostCompaniesPerRound()).toBe(25)
    for (const odd of ['25', 0, -3, null, Number.NaN]) {
      await refreshHostRules(reply({ rules: {}, companiesPerRound: odd }))
      expect(hostCompaniesPerRound()).toBeNull()
    }
    await refreshHostRules(reply({ rules: {}, companiesPerRound: 12.8 }))
    expect(hostCompaniesPerRound()).toBe(12)
    delete process.env.PROSPECTING_MANAGED
    expect(hostCompaniesPerRound()).toBeNull()
  })

  it('keep the last answer when the host fails, and are never asked outside a hosted copy', async () => {
    await refreshHostRules(reply({ rules: { firstBatch: 30 }, formatSharing: true }))
    expect(await refreshHostRules(reply({}, 500))).toBeNull()
    expect(prospectingRules().firstBatch).toBe(30)
    delete process.env.PROSPECTING_MANAGED
    let asked = false
    expect(await refreshHostRules((async () => ((asked = true), new Response('{}'))) as unknown as typeof fetch)).toBeNull()
    expect(asked).toBe(false)
    expect(formatSharingOn()).toBe(false)
  })
})
