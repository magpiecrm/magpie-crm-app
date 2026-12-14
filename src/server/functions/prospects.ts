import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { HEADCOUNT_BUCKETS, SIGNAL_KINDS, SENIORITY_LEVELS } from '../prospecting/types'
import { websiteUrlInput } from '../prospecting/personaInput'
import type { SearchSuggestion } from '../prospecting/searchSuggest'

const EMAIL_STATUSES = ['verified', 'format_confirmed', 'catch_all_likely', 'risky', 'unverified', 'not_found'] as const

// Prospect search over SocialFetch. Search results are fetched live and never
// stored; only saving (saveProspectsFn) creates contacts, and that is the only
// place email finding runs. The logic lives in `src/server/prospecting/` so
// the copilot's tools get exactly the same behaviour.

const companySearchInput = z.object({
  keyword: z.string().trim().min(1, 'Enter a keyword to search companies').max(200),
  industry: z.string().trim().max(200).optional(),
  headcount: z.array(z.enum(HEADCOUNT_BUCKETS)).max(HEADCOUNT_BUCKETS.length).optional(),
  country: z.string().trim().max(100).optional(),
  cursor: z.string().max(20_000).optional(),
})

export const searchCompaniesFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof companySearchInput>) => companySearchInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { searchCompanies } = await import('../prospecting/search')
    return searchCompanies(data)
  })

const companyRefInput = z.object({ ref: z.string().trim().min(1).max(200) })

/** Fetches the company page when its domain isn't known yet (1 credit with its page name, else 6-9; then cached). */
export const resolveCompanyFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof companyRefInput>) => companyRefInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { resolveCompany } = await import('../prospecting/search')
    return resolveCompany(data.ref)
  })

const setDomainInput = z.object({
  ref: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(300),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((d) => d.replace(/^https?:\/\//, '').replace(/^www\d?\./, '').replace(/\/.*$/, ''))
    .refine((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d), 'Enter a domain like acme.com'),
})

export const setCompanyDomainFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof setDomainInput>) => setDomainInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    const { db } = await import('../db')
    await requireAuth()
    // A demo copy's page has only a masked ref and name: kept under the real ones (demoMask.ts).
    const { demoMode, unmaskCompanyRef } = await import('../prospecting/demoMask')
    const company = demoMode() ? unmaskCompanyRef(data.ref) : { ref: data.ref, name: data.name }
    if (!company.ref) throw new Error('That company has no company page to keep its website on.')
    db.upsertProspectCompanies([{ ref: company.ref, name: company.name, domain: data.domain, domain_source: 'user' }])
    const { companyIsCatchAll } = await import('../prospecting/search')
    return { ref: data.ref, domain: data.domain, catchAll: companyIsCatchAll(data.domain, db) }
  })

/** A people search's filters, as Prospect Search sends them (here and to /api/prospects/search, which streams). */
export const peopleSearchInput = z.object({
  company: z.object({ ref: z.string().trim().min(1).max(200), name: z.string().trim().min(1).max(300) }).nullable().optional(),
  titles: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  seniorities: z.array(z.enum(SENIORITY_LEVELS)).optional(),
  country: z.string().trim().max(100).optional(),
  keyword: z.string().trim().max(200).optional(),
  industries: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  companySizes: z.array(z.enum(HEADCOUNT_BUCKETS)).max(HEADCOUNT_BUCKETS.length).optional(),
  includeContacts: z.boolean().optional(),
  // Only people with one of these signals (signals.ts).
  signals: z.array(z.enum(SIGNAL_KINDS)).max(SIGNAL_KINDS.length).optional(),
  // False: no people in related roles to fill a short page.
  relatedRoles: z.boolean().optional(),
  fromStart: z.boolean().optional(),
  // The page offers 25, 50, 75 or 100 (PAGE_SIZES).
  count: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(20_000).optional(),
})

/** Returns names, titles and companies only — never emails. */
export const searchPeopleFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof peopleSearchInput>) => peopleSearchInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { searchPeople } = await import('../prospecting/search')
    return searchPeople(data)
  })

const signalCompanyInput = z.object({
  name: z.string().trim().min(1).max(300),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
    .nullable()
    .optional(),
  country: z.string().trim().max(100).nullable().optional(),
  /** In a demo copy, the company's masked ref: its name and domain are starred (demoMask.ts). */
  ref: z.string().trim().max(200).optional(),
  /** Its LinkedIn company page's name, where the result gave one: a host reads its open jobs there. */
  slug: z.string().trim().max(100).nullable().optional(),
})

/**
 * Hiring and funding signals for the companies on screen (companySignals.ts):
 * what's known now, and which are still being looked up. Company data only.
 */
export const companySignalsFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { companies: z.input<typeof signalCompanyInput>[] }) => z.object({ companies: z.array(signalCompanyInput).max(50) }).parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { companySignals } = await import('../prospecting/companySignals')
    const { demoMode, demoCompanySignals } = await import('../prospecting/demoMask')
    const opts = { liveMax: 10, waitMs: 8_000 }
    return demoMode() ? demoCompanySignals(data.companies, (real) => companySignals(real, opts)) : companySignals(data.companies, opts)
  })

// A person to reveal or save. Their signals and job start aren't read: zod
// drops keys it doesn't name, so they never reach a contact or the host.
const personInput = z.object({
  profileUrl: z.string().trim().url().max(500),
  firstName: z.string().trim().max(200),
  lastName: z.string().trim().max(200),
  title: z.string().trim().max(500),
  seniority: z.enum(SENIORITY_LEVELS).nullable(),
  company: z.string().trim().max(300),
  companyRef: z.string().trim().max(200).nullable(),
  companySlug: z.string().trim().max(200).nullable().optional(),
  companyDomain: z.string().trim().max(253).nullable(),
  country: z.string().trim().max(100).nullable(),
  source: z.enum(['socialfetch', 'web']),
  profileChecked: z.boolean().optional(),
  fromWebsite: z.boolean().optional(),
  origin: z.enum(['website', 'registry', 'web']).optional(),
  previously: z.enum(['saved', 'revealed']).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  emailStatus: z.enum(EMAIL_STATUSES).optional(),
  shared: z.string().max(200).optional(),
  searchId: z.string().max(40).optional(),
  mailCheck: z.enum(['pattern', 'tested', 'deadEnd', 'untested']).optional(),
  companySize: z.enum(HEADCOUNT_BUCKETS).optional(),
})

/**
 * Finds and verifies one person's work email without saving them. Uses
 * the verification server (free) and, only if the company's website isn't cached yet, one
 * company-page lookup (1 credit, or 6-9 without the page name).
 */
export const revealEmailFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { person: z.input<typeof personInput> }) => z.object({ person: personInput }).parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { revealEmail } = await import('../prospecting/reveal')
    const { getSource, getFinderDeps } = await import('../prospecting/runtime')
    const { allowsFormatConfirmed, isVerifiedOnly } = await import('../prospecting/settings')
    const { db } = await import('../db')
    const { sharedEmail } = await import('../prospecting/sharedPeople')
    const { sharedDatabase } = await import('../prospecting/hostRules')
    const run = async (person: typeof data.person) =>
      revealEmail(person, {
        source: getSource(),
        finder: await getFinderDeps(),
        db,
        verifiedOnly: isVerifiedOnly(),
        allowFormatConfirmed: allowsFormatConfirmed(),
        sharedEmail,
        sharedFree: Boolean(sharedDatabase()?.contributing),
      })
    // A demo copy finds the real person's email, and shows it masked (demoMask.ts).
    const { demoMode, demoReveal } = await import('../prospecting/demoMask')
    return demoMode() ? demoReveal(data.person, run) : run(data.person)
  })

const saveInput = z.object({
  listId: z.number().int().positive(),
  people: z.array(personInput).min(1).max(500),
  /** The persona applied in the search, if any. */
  personaId: z.string().min(1).max(64).optional(),
})

export const saveProspectsFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof saveInput>) => saveInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { startSave } = await import('../prospecting/search')
    return startSave(data.listId, data.people, data.personaId)
  })

export const prospectJobFn = createServerFn({ method: 'GET' })
  .inputValidator((d: { jobId: string }) => z.object({ jobId: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { getJob } = await import('../prospecting/save')
    const job = getJob(data.jobId)
    if (!job) throw new Error('That save job has expired or never existed.')
    return job
  })

const suggestSearchInput = z.object({ websiteUrl: websiteUrlInput })
const suggestionIdInput = z.object({ id: z.uuid() })

/**
 * The search the AI is suggesting from the workspace's own website (running,
 * or finished and waiting to be applied), or null. It runs on the server
 * (prospecting/aiRuns.ts), so Prospect Search can be left and come back to.
 * Whether it can run here, and the website to start from, come from
 * personaDraftStatusFn.
 */
export const searchSuggestionFn = createServerFn({ method: 'GET' }).handler(async () => {
  const { requireAuth } = await import('../auth.server')
  await requireAuth()
  const { getAiRun } = await import('../prospecting/aiRuns')
  return getAiRun<SearchSuggestion>('search')
})

/**
 * Starts the AI suggesting people search filters from the website, and why,
 * or gives the suggestion already running. It never searches: the page fills
 * its filters with it, and the user changes them or runs the search.
 */
export const startSearchSuggestionFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof suggestSearchInput>) => suggestSearchInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { suggestSearch, requireSuggestAi } = await import('../prospecting/searchSuggest')
    const { startAiRun } = await import('../prospecting/aiRuns')
    const { notify } = await import('../notify')
    requireSuggestAi()
    return startAiRun<SearchSuggestion>('search', data, (signal) => suggestSearch(data, { signal }), {
      onUnseen: (run) => {
        // The website's host: it's the workspace's own.
        const host = new URL(run.input.websiteUrl).hostname.replace(/^www\./, '')
        notify(
          'ai_ready',
          run.status === 'done'
            ? `The AI suggested a search from ${host}. Open Prospect search by AI on Prospect Search to apply it.`
            : `Suggesting a search from ${host} didn't finish: ${run.error}`,
          { url: '/collection/prospect-search' },
        )
      },
    })
  })

/** Forgets the AI's suggested search (once it's applied, or not wanted), stopping it if it's still running. */
export const dismissSearchSuggestionFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof suggestionIdInput>) => suggestionIdInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { clearAiRun } = await import('../prospecting/aiRuns')
    clearAiRun('search', data.id)
    return { success: true }
  })

/**
 * Someone is choosing filters on a copy whose host runs the verified people
 * search: the host gets its browsers past Google's challenge meanwhile
 * (verifiedPeopleSource.ts warmUpHostSearch). Not with no prospects left to
 * find this month, when the search would be refused anyway.
 */
export const warmPeopleSearchFn = createServerFn({ method: 'POST' }).handler(async () => {
  const { requireAuth } = await import('../auth.server')
  await requireAuth()
  const { hostVerifiedPeopleSearch } = await import('../prospecting/hostRules')
  if (!hostVerifiedPeopleSearch()) return { asked: false }
  const { remaining } = await import('../allowance')
  if (remaining('prospects') < 1) return { asked: false }
  const { warmUpHostSearch } = await import('../prospecting/verifiedPeopleSource')
  return { asked: await warmUpHostSearch() }
})

/** SocialFetch balance plus verification setup and proxy health, for the sidebar. */
export const prospectingStatusFn = createServerFn({ method: 'GET' })
  .handler(async () => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { getSocialFetchBalance } = await import('../prospecting/socialfetch')
    const { allowsFormatConfirmed, getActiveVerifier, isSocialFetchConfigured, hidesUnverifiable, isVerifiedOnly, requireSocialFetchKey } = await import('../prospecting/settings')
    const { getProxyRouter } = await import('../prospecting/runtime')

    const { db } = await import('../db')
    const { env } = await import('../env')
    const configured = isSocialFetchConfigured()
    const balanceHidden = env.socialfetch.balanceHidden()
    // The balance call is free. A failure shows as "Unavailable"; the
    // settings page's test gives the reason.
    const balance = configured && !balanceHidden ? await getSocialFetchBalance(requireSocialFetchKey()).catch(() => null) : null
    const { monthOf, usageForMonth } = await import('../usage')
    const prospectsThisMonth = balanceHidden ? usageForMonth(monthOf(new Date())).prospects : null
    const verifier = getActiveVerifier()
    const health = db.getSenderHealth()
    return {
      /** PROSPECTING_MANAGED: the host runs search and verification; hide their setup. */
      managed: env.prospectingManaged(),
      /** DEMO_MODE: who search finds is masked, and they can't be saved (demoMask.ts). */
      demo: env.demoMode(),
      socialfetch: { configured, balance, balanceHidden, prospectsThisMonth },
      verification: {
        provider: verifier?.provider ?? null,
        verifiedOnly: isVerifiedOnly(),
        hideUnverifiable: hidesUnverifiable(),
        allowFormatConfirmed: allowsFormatConfirmed(),
        rules: (await import('../prospecting/hostRules')).prospectingRules(),
      },
      /** The host's shared database of business contacts, when it has one open (sharedPeople.ts). */
      sharedDatabase: (await import('../prospecting/hostRules')).sharedDatabase(),
      /** The hiring and funding signals this copy can look up (companySignals.ts): the page offers only these. */
      webSignals: (await import('../prospecting/companySignals')).webSignalKinds(),
      /**
       * A people search with a job title goes to the host's verified search (verifiedPeopleSource.ts):
       * each person's employer is checked for the signals asked for, the keyword is matched against
       * their job, employer and its industry, and New in role can't be told.
       */
      verifiedPeopleSearch: (await import('../prospecting/hostRules')).hostVerifiedPeopleSearch(),
      reacher: {
        configured: verifier?.provider === 'reacher',
        // The host's IPs aren't a managed copy's business.
        proxies: verifier?.provider === 'reacher' && !env.prospectingManaged() ? getProxyRouter().health() : [],
      },
      // Only while the verification server is verifying and the checks are on: an old report
      // shouldn't warn after switching away or turning them off.
      senderHealth:
        health && verifier?.provider === 'reacher' && env.verificationHealthChecks()
          ? {
              level: health.level,
              checkedAt: health.checked_at,
              // What the worst problem is about, for the sidebar's wording.
              problem: health.ips.some((i) => i.level === 'critical')
                ? ('ip' as const)
                : health.domain?.level === 'critical'
                  ? ('domain' as const)
                  : ('setup' as const),
            }
          : null,
    }
  })

// --- Settings → Data source / Email verification -----------------------------
// Secrets are never sent back to the browser: only whether they're set and
// the last four characters of the SocialFetch key.

/** With PROSPECTING_MANAGED=on the host runs these, so users can't see or change them. */
async function refuseIfManaged() {
  const { env } = await import('../env')
  if (env.prospectingManaged()) {
    throw new Error('Prospect data and email verification are provided with your plan, so there is nothing to set up here.')
  }
}

// --- Settings → Prospect search ------------------------------------------------
// What search shows: a preference, so hosted copies can change it too.

export const saveSearchPreferencesFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { hideUnverifiable?: boolean; allowFormatConfirmed?: boolean }) =>
    z.object({ hideUnverifiable: z.boolean().optional(), allowFormatConfirmed: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { saveSearchPreferences } = await import('../prospecting/settings')
    saveSearchPreferences(data)
    return { ok: true }
  })

/** Joins or leaves the host's shared database (sharedPeople.ts). Joining is agreeing to its Contributor Terms. */
export const setSharedDatabaseFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { contribute: boolean }) => z.object({ contribute: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    const session = await requireAuth()
    const { contributeSaved, setContributing } = await import('../prospecting/sharedPeople')
    try {
      const contributing = await setContributing(data.contribute, session.email as string)
      // Contacts saved before joining are offered straight away; the rest follow from the scheduler.
      if (contributing) {
        const { db } = await import('../db')
        void contributeSaved(db).catch((err) => console.error('[SharedPeople] Offering saved contacts failed:', err))
      }
      return { success: true as const, contributing }
    } catch (err) {
      return { success: false as const, error: err instanceof Error ? err.message : "The shared database isn't available right now." }
    }
  })

export const getProspectingSettingsFn = createServerFn({ method: 'GET' })
  .handler(async () => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    await refuseIfManaged()
    const { getMaskedProspectingSettings } = await import('../prospecting/settings')
    return getMaskedProspectingSettings()
  })

const settingsInput = z.object({
  socialfetchApiKey: z.string().trim().max(500).optional(),
  reacherUrl: z.string().trim().max(500).optional(),
  reacherSecret: z.string().trim().max(500).optional(),
  reacherFromEmail: z.string().trim().max(254).optional(),
  reacherHelloName: z.string().trim().max(253).optional(),
  proxies: z
    .array(
      z.object({
        label: z.string().trim().max(60).optional(),
        host: z.string().trim().min(1).max(253),
        port: z.number().int().min(1).max(65535),
        username: z.string().trim().max(200).optional(),
        password: z.string().max(500).optional(),
      }),
    )
    .max(50)
    .optional(),
  verificationProvider: z.enum(['reacher', 'none']).optional(),
  verifiedOnly: z.boolean().optional(),
  verificationDailyCap: z.number().int().min(50).max(100_000).optional(),
  listedDomainOverride: z.string().trim().max(253).nullable().optional(),
  clear: z.array(z.enum(['socialfetchApiKey', 'reacherSecret'])).optional(),
})

export const saveProspectingSettingsFn = createServerFn({ method: 'POST' })
  .inputValidator((d: z.input<typeof settingsInput>) => settingsInput.parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    await refuseIfManaged()
    const { saveProspectingSettings, getMaskedProspectingSettings } = await import('../prospecting/settings')
    saveProspectingSettings(data)
    // New proxies or a new FROM/HELO shouldn't wait six hours to be checked.
    const { runSenderHealthCheck } = await import('../prospecting/senderHealthMonitor')
    runSenderHealthCheck().catch((err) => console.error('[SenderHealth] Check failed:', err?.message ?? err))
    return getMaskedProspectingSettings()
  })

/** Runs a no-real-mailbox SMTP check through the verification server, directly or via each proxy. */
export const testVerificationFn = createServerFn({ method: 'POST' })
  .handler(async () => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    await refuseIfManaged()
    const { testVerification } = await import('../prospecting/verificationTest')
    return testVerification()
  })

/** Latest blocklist / reverse DNS / SPF report for the IPs and domain the verification server verifies from. */
export const senderHealthFn = createServerFn({ method: 'GET' })
  .handler(async () => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    const { db } = await import('../db')
    const { env } = await import('../env')
    return env.verificationHealthChecks() ? db.getSenderHealth() : null
  })

/** Runs the sender health check now. Null when the verification server isn't in use. */
export const checkSenderHealthFn = createServerFn({ method: 'POST' })
  .handler(async () => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    await refuseIfManaged()
    const { runSenderHealthCheck } = await import('../prospecting/senderHealthMonitor')
    return runSenderHealthCheck()
  })

/**
 * Checks a SocialFetch key against the free balance endpoint. Tests the key
 * typed into the form when given, otherwise the saved one.
 */
export const testSocialFetchKeyFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { apiKey?: string }) => z.object({ apiKey: z.string().trim().max(500).optional() }).parse(d))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('../auth.server')
    await requireAuth()
    await refuseIfManaged()
    const { getSocialFetchBalance } = await import('../prospecting/socialfetch')
    const { requireSocialFetchKey } = await import('../prospecting/settings')
    try {
      const balance = await getSocialFetchBalance(data.apiKey || requireSocialFetchKey())
      return { ok: true as const, balance }
    } catch (err: any) {
      return { ok: false as const, error: String(err?.message ?? 'Could not reach SocialFetch') }
    }
  })
