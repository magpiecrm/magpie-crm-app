import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertCircle,
  BookUser,
  Building2,
  Factory,
  Globe,
  Info,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  Flame,
  Users2,
  X,
} from 'lucide-react'
import { queryKeys } from '../../../queryKeys'
import { TagInput } from '../../../components/ui/TagInput'
import { FilterAccordion } from '../../../components/ui/FilterAccordion'
import { Button } from '../../../components/ui/Button'
import { Sheet } from '../../../components/ui/Sheet'
import {
  getPersonasFn,
  resolveCompanyFn,
  revealEmailFn,
  searchCompaniesFn,
  setCompanyDomainFn,
} from '../../../server/functions'
import {
  HEADCOUNT_BUCKETS,
  PAGE_SIZES,
  pageSizeFor,
  type CompanyResult,
  type HeadcountBucket,
  type Page,
  type PersonResult,
  type Seniority,
  type SignalKind,
} from '../../../server/prospecting/types'
import { signalScore } from '../../../server/prospecting/signals'
import { useCompanySignals } from '../useCompanySignals'
import { useProspectingStatus } from '../useProspectingStatus'
import { useSearchWarmup } from '../useSearchWarmup'
import { SUPPORTED_COUNTRIES } from '../../../server/prospecting/geo'

import { INDUSTRIES } from '../constants/industries'
import { normalizePersonaCriteria, type Persona, type PersonaCriteria } from '../types'
import { CompanyPicker } from './CompanyPicker'
import { CompanySizeField, CountryField, FILTER_INPUT_CLASS, IndustryField, KeywordField, SeniorityField, TitlesField } from './PeopleFilterFields'
import { CompanyResults, DomainCell } from './CompanyResults'
import { PeopleResults, type RevealState } from './PeopleResults'
import { SaveProspectsDialog } from './SaveProspectsDialog'
import { SearchByAI } from './SearchByAI'
import { streamPeopleSearch } from '../streamPeopleSearch'
import { liveSearch, useLivePeople } from '../liveSearch'
import { Select } from '../../../components/ui/Select'

type Mode = 'companies' | 'people'

interface CompanyForm {
  keyword: string
  industry: string
  headcount: HeadcountBucket[]
  country: string
}

interface ChosenCompany {
  ref: string
  name: string
  domain: string | null
  /** Known to accept every address, so no email there can be verified. */
  catchAll?: boolean
}

interface PeopleForm {
  company: ChosenCompany | null
  titles: string[]
  seniorities: Seniority[]
  country: string
  keyword: string
  industries: string[]
  companySizes: HeadcountBucket[]
  /** Also show people who are already contacts; off, they're left out. */
  includeContacts: boolean
  /** Only people with one of these signals (server/prospecting/signals.ts). */
  signals: SignalKind[]
  /** When too few have the titles, fill the page with related roles in the same department, marked. */
  relatedRoles: boolean
  /** Results per page. Each result's profile is looked up, so this drives cost. */
  count: number
}

/** The signals a search can ask for today, with what each means. Hiring, funding and growth come with the host's company signals. */
const SEARCH_SIGNALS: Array<{ kind: SignalKind; label: string; hint: string }> = [
  { kind: 'warm', label: 'Warm accounts', hint: 'Companies where your emails, forms or proposals found interest in the last 90 days. Searched first; needs no industry or keyword.' },
  { kind: 'new_in_role', label: 'New in role', hint: 'Started their job in the last 6 months, from their profile.' },
  { kind: 'hiring', label: 'Hiring', hint: 'Jobs open on their careers page or a job board lately. Companies are found first, so this needs an industry or keyword.' },
  { kind: 'funding', label: 'Raised funding', hint: 'A funding round in the news in the last year. Companies are found first, so this needs an industry or keyword.' },
]
/**
 * The same, where a search with a job title goes to the host's verified search
 * (server/prospecting/verifiedPeopleSource.ts): it searches by job title, and
 * each person's employer is checked for the signals afterwards. It can't tell
 * when anyone started their job, so New in role isn't offered with a title.
 */
const VERIFIED_SIGNAL_HINTS: Partial<Record<SignalKind, string>> = {
  new_in_role: "Not with a job title here: this search doesn't read when people started their jobs.",
  hiring: 'Jobs open on their careers page or a job board lately. Each person’s company is checked before they’re shown or charged.',
  funding: 'A funding round in the news in the last year. Each person’s company is checked before they’re shown or charged.',
}
/** Signals about the company found on the web: they choose the companies first, which needs something to search companies by. */
const WEB_KINDS: SignalKind[] = ['hiring', 'funding']
/** `verified`: a job-title search the host's verified search answers, which checks each person's company instead. */
const signalsNeedTerm = (f: PeopleForm, verified: boolean) =>
  !verified && !f.company && f.signals.some((k) => WEB_KINDS.includes(k)) && !f.signals.includes('warm') && f.industries.length === 0 && !f.keyword.trim()


const EMPTY_COMPANY_FORM: CompanyForm = { keyword: '', industry: '', headcount: [], country: '' }
const EMPTY_PEOPLE_FORM: PeopleForm = { company: null, titles: [], seniorities: [], country: '', keyword: '', industries: [], companySizes: [], includeContacts: false, signals: [], relatedRoles: true, count: PAGE_SIZES[0] }

/** A size with no company chosen is searched companies first, which needs an industry or keyword to find them by. */
const sizeNeedsTerm = (f: PeopleForm) => !f.company && f.companySizes.length > 0 && f.industries.length === 0 && !f.keyword.trim() && !f.signals.includes('warm')

/**
 * Upper bound on one page: 3 credits for each job title's search request (up
 * to 50 results each; the titles share the page between them) plus 3 for
 * each person's profile.
 */
function creditsPerPage(form: Pick<PeopleForm, 'titles' | 'count'>) {
  const titles = Math.max(1, Math.min(form.titles.length, 5))
  const count = pageSizeFor(form.count)
  return titles * Math.ceil(Math.ceil(count / titles) / 50) * 3 + count * 3
}

interface StoredState {
  mode: Mode
  companyForm: CompanyForm
  peopleForm: PeopleForm
  companySearch: CompanyForm | null
  peopleSearch: PeopleSearch | null
  /** The persona last applied: people saved while it is are marked as found with it. */
  personaId?: string | null
}

/** A people search as run: the form, and whether to start at the top rather than carry on. */
type PeopleSearch = PeopleForm & { fromStart?: boolean }

const STORAGE_KEY = 'prospectSearch.v3'

function loadStoredState(): Partial<StoredState> | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

const inputClass = FILTER_INPUT_CLASS

// Every search page costs SocialFetch credits, so results are never refetched
// behind the user's back — only an explicit Search or Load more spends.
const noRefetch = { staleTime: Infinity, gcTime: 30 * 60_000, refetchOnWindowFocus: false, retry: false } as const

const NO_REVEALS: Map<string, RevealState> = new Map()

/** How many times a Reveal held back by verification pacing is tried again (20 seconds apart) before giving up. */
const MAX_REVEAL_WAITS = 6

export function ProspectSearch() {
  const queryClient = useQueryClient()
  // What a search or Reveal used: a plan's allowance, or the sidebar's
  // prospects this month (or SocialFetch balance) where there's no plan.
  const refreshMeters = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.settings.usage() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.prospects.status() })
  }
  const [mode, setMode] = useState<Mode>('people')
  const [companyForm, setCompanyForm] = useState(EMPTY_COMPANY_FORM)
  const [peopleForm, setPeopleForm] = useState(EMPTY_PEOPLE_FORM)
  const [signalsFirst, setSignalsFirst] = useState(false)
  const [companySearch, setCompanySearch] = useState<CompanyForm | null>(null)
  const [peopleSearch, setPeopleSearch] = useState<PeopleSearch | null>(null)
  const [personaId, setPersonaId] = useState<string | null>(null)
  const [restored, setRestored] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Map<string, PersonResult>>(new Map())
  const [isFiltersOpen, setIsFiltersOpen] = useState(false)
  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ size: true, titles: true, seniority: true })
  const toggleSection = (key: string) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))

  // Restored after mount, not during the first render: the server has no
  // sessionStorage, so reading it up front makes hydration fail.
  useEffect(() => {
    const stored = loadStoredState()
    if (stored) {
      if (stored.mode) setMode(stored.mode)
      if (stored.companyForm) setCompanyForm({ ...EMPTY_COMPANY_FORM, ...stored.companyForm })
      // Page sizes go up in 25s; one saved from before is rounded up.
      if (stored.peopleForm) setPeopleForm({ ...EMPTY_PEOPLE_FORM, ...stored.peopleForm, count: pageSizeFor(stored.peopleForm.count) })
      if (stored.personaId) setPersonaId(stored.personaId)
      // Bring back results while they're cached, or still coming: a search
      // keeps running when the user moves to another page, and lands here.
      // After a full reload that would mean re-running a paid search unasked,
      // so only the filters come back.
      const known = (key: readonly unknown[]) => {
        const state = queryClient.getQueryState(key)
        return Boolean(state && (state.data !== undefined || state.fetchStatus === 'fetching' || state.status === 'error'))
      }
      if (stored.companySearch && known(queryKeys.prospects.companies(stored.companySearch))) {
        setCompanySearch(stored.companySearch)
      }
      if (stored.peopleSearch && known(queryKeys.prospects.people(stored.peopleSearch))) {
        setPeopleSearch(stored.peopleSearch)
      }
    }
    setRestored(true)
  }, [])

  useEffect(() => {
    if (!restored) return
    try {
      const state: StoredState = { mode, companyForm, peopleForm, companySearch, peopleSearch, personaId }
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      // storage unavailable; state just won't survive navigation
    }
  }, [restored, mode, companyForm, peopleForm, companySearch, peopleSearch, personaId])

  const companies = useInfiniteQuery({
    queryKey: queryKeys.prospects.companies(companySearch),
    queryFn: ({ pageParam }) =>
      searchCompaniesFn({
        data: {
          keyword: companySearch!.keyword,
          industry: companySearch!.industry || undefined,
          headcount: companySearch!.headcount,
          country: companySearch!.country || undefined,
          cursor: pageParam,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: companySearch !== null,
    ...noRefetch,
  })

  // People found so far by the search page being fetched, shown before it
  // finishes. They're kept by search, outside this page (liveSearch.ts), and
  // the request isn't tied to it either: going to another page leaves the
  // search running, and coming back finds it with what it has found so far.
  const liveKey = peopleSearch ? JSON.stringify(peopleSearch) : null
  const live = useLivePeople(liveKey)
  const people = useInfiniteQuery({
    queryKey: queryKeys.prospects.people(peopleSearch),
    queryFn: ({ pageParam }) => {
      const key = JSON.stringify(peopleSearch)
      liveSearch.start(key)
      return streamPeopleSearch(
        {
          company: peopleSearch!.company ? { ref: peopleSearch!.company.ref, name: peopleSearch!.company.name } : null,
          titles: peopleSearch!.titles,
          seniorities: peopleSearch!.seniorities,
          country: peopleSearch!.country || undefined,
          keyword: peopleSearch!.keyword || undefined,
          industries: peopleSearch!.industries?.length ? peopleSearch!.industries : undefined,
          companySizes: peopleSearch!.company || !peopleSearch!.companySizes?.length ? undefined : peopleSearch!.companySizes,
          includeContacts: peopleSearch!.includeContacts || undefined,
          signals: peopleSearch!.signals?.length ? peopleSearch!.signals : undefined,
          relatedRoles: peopleSearch!.relatedRoles === false ? false : undefined,
          // Only the first page: Load more carries on from its own cursor.
          fromStart: (!pageParam && peopleSearch!.fromStart) || undefined,
          count: peopleSearch!.count ?? EMPTY_PEOPLE_FORM.count,
          cursor: pageParam,
        },
        (found) => liveSearch.add(key, found),
        // No abort signal: taking it would have the search dropped the moment this page is left.
        undefined,
      ).finally(refreshMeters)
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: peopleSearch !== null,
    ...noRefetch,
  })

  const { data: personas = [] } = useQuery({
    queryKey: queryKeys.prospects.personas(),
    queryFn: () => getPersonasFn(),
  })

  // A persona, or the AI's suggestion, is a set of these filters: applying
  // one starts the form again from it, so nothing from the last search (a
  // company, signals) stays.
  const applyCriteria = (criteria: PersonaCriteria) => {
    setPeopleForm((f) => ({
      ...EMPTY_PEOPLE_FORM,
      count: f.count,
      includeContacts: f.includeContacts,
      relatedRoles: f.relatedRoles,
      ...normalizePersonaCriteria(criteria),
    }))
    setMode('people')
    setFormError(null)
  }
  const applyPersona = (persona: Persona) => {
    applyCriteria(persona.criteria)
    setPersonaId(persona.id)
  }
  // The AI's search lands in the filters, opened where it filled them, for
  // the user to check and run: it never searches by itself.
  const applySuggestion = (criteria: PersonaCriteria) => {
    applyCriteria(criteria)
    setPersonaId(null)
    const filled = { titles: criteria.titles, seniority: criteria.seniorities, peopleIndustry: criteria.industries, peopleSize: criteria.companySizes, country: criteria.country, keyword: criteria.keyword }
    setExpanded((prev) => ({ ...prev, ...Object.fromEntries(Object.entries(filled).flatMap(([key, v]) => (v.length ? [[key, true]] : []))) }))
    // On a phone the filters are in a sheet: open it on them.
    if (!window.matchMedia('(min-width: 1024px)').matches) setIsFiltersOpen(true)
  }
  // One deleted since it was applied is no longer anyone's.
  const appliedPersona = (personas as Persona[]).find((p) => p.id === personaId) ?? null

  // Persona handed off from the Personas page ("Use in Prospect Search").
  useEffect(() => {
    const raw = sessionStorage.getItem('applyPersona')
    if (!raw) return
    sessionStorage.removeItem('applyPersona')
    try {
      applyPersona(JSON.parse(raw) as Persona)
    } catch {
      // ignore malformed payloads
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [catchAllPrompt, setCatchAllPrompt] = useState(false)
  // The catch-all company the user chose to search anyway.
  const [catchAllOkFor, setCatchAllOkFor] = useState<string | null>(null)
  useEffect(() => setCatchAllPrompt(false), [peopleForm.company?.ref])

  const startPeopleSearch = () => {
    setCatchAllPrompt(false)
    // A different search starts with no revealed emails. Re-running the
    // same one shows the same (cached) people, so theirs stay.
    if (JSON.stringify(peopleForm) !== JSON.stringify({ ...peopleSearch, fromStart: undefined })) {
      queryClient.setQueryData(queryKeys.prospects.reveals(), new Map())
    }
    setPeopleSearch({ ...peopleForm })
    setIsFiltersOpen(false)
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    if (mode === 'companies') {
      if (!companyForm.keyword.trim()) {
        setFormError('Enter a keyword to search companies.')
        return
      }
      setCompanySearch({ ...companyForm })
    } else {
      if (!peopleForm.company && peopleForm.titles.length === 0 && !peopleForm.keyword.trim()) {
        setFormError('Enter a job title or keyword, or pick a company.')
        return
      }
      // The verified search can't tell who's new in role: said, rather than searched without it.
      if (titleSearchVerified && peopleForm.signals.includes('new_in_role')) {
        setFormError("New in role can't be used with a job title here: this search doesn't read when people started their jobs. Untick it to search.")
        setExpanded((prev) => ({ ...prev, signals: true }))
        return
      }
      // Companies hiring or funded are found first too.
      if (signalsNeedTerm(peopleForm, titleSearchVerified)) {
        setFormError('Hiring and Raised funding need an industry or keyword, to find the companies first.')
        setExpanded((prev) => ({ ...prev, peopleIndustry: true }))
        return
      }
      // Companies of a size are found first, and finding companies needs something to search by.
      if (sizeNeedsTerm(peopleForm)) {
        setFormError('Company size needs an industry or keyword, to find companies of that size first.')
        setExpanded((prev) => ({ ...prev, peopleIndustry: true }))
        return
      }
      // A company known to accept every address can't give a verified
      // email, so ask before spending credits searching inside it.
      const company = peopleForm.company
      if (company?.catchAll && verifiedOnly && catchAllOkFor !== company.ref) {
        setCatchAllPrompt(true)
        return
      }
      startPeopleSearch()
      return
    }
    setIsFiltersOpen(false)
  }

  const handleClear = () => {
    setFormError(null)
    if (mode === 'companies') setCompanyForm(EMPTY_COMPANY_FORM)
    else {
      setPeopleForm(EMPTY_PEOPLE_FORM)
      setPersonaId(null)
    }
  }

  const findPeople = (c: Pick<CompanyResult, 'ref' | 'name' | 'domain' | 'catchAll'>) => {
    setPeopleForm((f) => ({ ...f, company: { ref: c.ref, name: c.name, domain: c.domain, catchAll: c.catchAll } }))
    setMode('people')
    setFormError(null)
    setExpanded((prev) => ({ ...prev, titles: true }))
  }

  // Keep the chosen company chip and the cached company rows in sync with a
  // domain the user entered or looked up.
  const applyDomain = (ref: string, domain: string | null, catchAll = false) => {
    setPeopleForm((f) => (f.company?.ref === ref ? { ...f, company: { ...f.company, domain, catchAll } } : f))
    setPeopleSearch((s) => (s?.company?.ref === ref ? { ...s, company: { ...s.company, domain, catchAll } } : s))
    queryClient.setQueryData<InfiniteData<Page<CompanyResult>>>(queryKeys.prospects.companies(companySearch), (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({ ...p, items: p.items.map((c) => (c.ref === ref ? { ...c, domain, catchAll } : c)) })),
      },
    )
  }

  const lookupDomain = useMutation({
    mutationFn: (ref: string) => resolveCompanyFn({ data: { ref } }),
    onSuccess: (res) => applyDomain(res.ref, res.domain, res.catchAll),
  })

  // Revealed emails are kept in memory next to the search results (the query
  // cache), so they survive moving around the app, and a reveal still running
  // when the user leaves lands anyway. A different search clears them, and
  // closing or reloading the tab loses them with the results. They're
  // personal data, so they're never written to storage, and only go into a
  // list if saved.
  const { data: reveals = NO_REVEALS } = useQuery({
    queryKey: queryKeys.prospects.reveals(),
    // Local state, not fetched: hand back whatever is already cached.
    queryFn: () => queryClient.getQueryData<Map<string, RevealState>>(queryKeys.prospects.reveals()) ?? new Map(),
    ...noRefetch,
  })
  const setReveal = (url: string, state: RevealState) =>
    queryClient.setQueryData<Map<string, RevealState>>(queryKeys.prospects.reveals(), (prev) => new Map(prev).set(url, state))
  // A Reveal that verification pacing holds back ("waiting") is tried again by
  // itself, a few times, before it says to try later.
  const reveal = async (person: PersonResult, attempt = 0) => {
    if (attempt === 0) setReveal(person.profileUrl, { status: 'loading' })
    try {
      const result = await revealEmailFn({ data: { person } })
      if (result.status === 'waiting') {
        if (attempt < MAX_REVEAL_WAITS) {
          setReveal(person.profileUrl, result)
          setTimeout(() => void reveal(person, attempt + 1), result.retryInMs)
          return
        }
        setReveal(person.profileUrl, { status: 'error', message: result.message })
      } else {
        setReveal(person.profileUrl, result)
      }
    } catch (err: any) {
      setReveal(person.profileUrl, { status: 'error', message: err?.message ?? 'Something went wrong' })
    }
    refreshMeters()
  }

  // Correct a company's email domain (its LinkedIn website was wrong or takes
  // no mail), then retry this person with it.
  const fixDomain = async (person: PersonResult, domain: string) => {
    if (!person.companyRef) return
    const res = await setCompanyDomainFn({ data: { ref: person.companyRef, name: person.company || person.companyRef, domain } })
    await reveal({ ...person, companyDomain: res.domain })
  }

  const togglePerson = (p: PersonResult) =>
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(p.profileUrl)) next.delete(p.profileUrl)
      else next.set(p.profileUrl, p)
      return next
    })

  const status = useProspectingStatus()
  // The host's search browsers get past Google's check while the filters are chosen. Not before the
  // saved tab is back: the page opens on People and may then turn out to be on Browse companies.
  useSearchWarmup(Boolean(status?.verifiedPeopleSearch) && restored && mode === 'people', peopleForm)
  // Hiring and funding, where this copy can look them up (its host, or its own web search key).
  const webSignals: Array<'hiring' | 'funding'> = status?.webSignals ?? []
  // A search with a job title goes to the host's verified search, which applies signals and the keyword person by person.
  const titleSearchVerified = Boolean(status?.verifiedPeopleSearch) && peopleForm.titles.length > 0
  const companyItems = useCompanySignals(companies.data?.pages.flatMap((p) => p.items) ?? [], webSignals.length > 0 && mode === 'companies')
  // While a page is being searched, the people it has found so far follow the pages already done.
  const searching = people.isFetching ? live : null
  const donePeople = people.data?.pages.flatMap((p) => p.items) ?? []
  const doneUrls = new Set(donePeople.map((p) => p.profileUrl))
  const allPeople = searching ? [...donePeople, ...searching.items.filter((p) => !doneUrls.has(p.profileUrl))] : donePeople

  // People at companies that accept every address can't get a verified
  // email, so while verified-only is on they're hidden (with a count and a
  // way to show them). Shares the sidebar's status query.
  // Run by the host: credits are the host's business, and verification outcomes stay short.
  const hosted = Boolean(status?.managed)
  // A demo copy: who search finds is masked on the server, and can't be saved (server/prospecting/demoMask.ts).
  const demo = Boolean(status?.demo)
  const verifiedOnly = status?.verification?.verifiedOnly ?? true
  // Settings → Prospect search: people whose email can't be verified are
  // hidden (the default), or listed and marked Unverifiable.
  const hideUnverifiable = verifiedOnly && (status?.verification?.hideUnverifiable ?? true)
  const [showHidden, setShowHidden] = useState(false)
  useEffect(() => setShowHidden(false), [peopleSearch])
  // A reveal can discover a catch-all company: mark everyone there now, and
  // later searches hide them (the finder cached it).
  const catchAllCompanies = new Set(
    allPeople.flatMap((p) => {
      const r = reveals.get(p.profileUrl)
      const found = (r?.status === 'unconfirmed' && r.catchAll) || (r?.status === 'found' && r.emailStatus === 'catch_all_likely')
      return found ? [p.companyRef ?? p.companyDomain ?? ''].filter(Boolean) : []
    }),
  )
  const isCatchAll = (p: PersonResult) =>
    Boolean(p.catchAll) || catchAllCompanies.has(p.companyRef ?? '') || catchAllCompanies.has(p.companyDomain ?? '')
  // Hidden as unverifiable: at a company known to accept every address
  // (including one a reveal here just found out about) or to take no email,
  // or with an employer that has no company page to find a website from.
  // Someone the user has revealed stays in view with the outcome on their
  // row, however it ended, rather than vanishing on the click; later
  // searches leave them out (unverifiable.ts).
  const cantVerify = (p: PersonResult) => !reveals.has(p.profileUrl) && Boolean(isCatchAll(p) || p.noMail || p.noAnswer || p.noCompany)
  const hiddenCount = hideUnverifiable ? allPeople.filter(cantVerify).length : 0
  const hiding = hiddenCount > 0 && !showHidden
  // Why, in a few words: so a thin page says what to change (a company's domain, the filters).
  const hiddenWhy = (() => {
    if (!hiddenCount) return ''
    const hidden = allPeople.filter(cantVerify)
    const reasons: Array<[number, string]> = [
      [hidden.filter((p) => p.noCompany).length, 'no website to find an email on'],
      [hidden.filter((p) => !p.noCompany && isCatchAll(p)).length, 'their company accepts every address'],
      [hidden.filter((p) => !p.noCompany && !isCatchAll(p) && p.noMail).length, 'their company takes no email'],
      [hidden.filter((p) => !p.noCompany && !isCatchAll(p) && !p.noMail && p.noAnswer).length, "their company's mail server didn't answer"],
    ]
    return reasons
      .filter(([n]) => n > 0)
      .map(([n, why]) => `${n}: ${why}`)
      .join('; ')
  })()
  // Hiring and funding badges, fetched for the companies on screen once they're showing.
  const withWebSignals = useCompanySignals(hiding ? allPeople.filter((p) => !cantVerify(p)) : allPeople, webSignals.length > 0 && !searching)
  const unsorted = withWebSignals
  // People with stronger signals first, when chosen; otherwise in the order they were found.
  const peopleItems = signalsFirst ? [...unsorted].sort((a, b) => signalScore(b.signals) - signalScore(a.signals)) : unsorted
  // Titles checked against profiles, by the search itself or the button.
  // Results whose title and company came from their profile (✓ in the table).
  const refined = new Set([...(people.data?.pages.flatMap((p) => p.refined ?? []) ?? []), ...(searching?.refined ?? [])])

  const toggleAllPeople = (select: boolean) =>
    setSelected((prev) => {
      const next = new Map(prev)
      for (const p of peopleItems) {
        if (select) next.set(p.profileUrl, p)
        else next.delete(p.profileUrl)
      }
      return next
    })

  // A domain added after the search ran still applies to people found at
  // that company.
  const peopleToSave = [...selected.values()].map((p) => {
    // A revealed email is reused, so saving doesn't find and verify it again.
    const revealed = reveals.get(p.profileUrl)
    if (revealed?.status === 'found') return { ...p, email: revealed.email, emailStatus: revealed.emailStatus }
    const chosen = peopleSearch?.company
    if (p.companyDomain || !chosen?.domain) return p
    return p.companyRef === chosen.ref ? { ...p, companyDomain: chosen.domain } : p
  })

  const active = mode === 'companies' ? companies : people
  const lastPage = active.data?.pages[active.data.pages.length - 1]
  const warnings = lastPage?.warnings ?? []
  // People held while their employers are checked for hiring or funding: they matched, they just aren't known yet.
  const stillChecking = mode === 'people' ? (lastPage?.stillChecking ?? 0) : 0
  const reportedTotal = active.data?.pages[0]?.reportedTotal ?? null
  const shownCount = mode === 'companies' ? companyItems.length : peopleItems.length
  const hasSearched = mode === 'companies' ? companySearch !== null : peopleSearch !== null

  const activeFilterCount =
    mode === 'companies'
      ? [companyForm.keyword, companyForm.industry, companyForm.country].filter(Boolean).length + (companyForm.headcount.length ? 1 : 0)
      : [peopleForm.company, peopleForm.country, peopleForm.keyword].filter(Boolean).length +
        (peopleForm.titles.length ? 1 : 0) +
        (peopleForm.seniorities.length ? 1 : 0) +
        (peopleForm.industries.length ? 1 : 0) +
        (peopleForm.companySizes.length ? 1 : 0) +
        (peopleForm.signals.length ? 1 : 0) +
        (peopleForm.includeContacts ? 1 : 0)

  const companyFilters = (
    <div className="flex flex-col gap-3 py-2">
      <div>
        <label className="block text-[11px] font-semibold text-foreground mb-1">Keyword</label>
        <input
          className={inputClass}
          value={companyForm.keyword}
          placeholder="e.g. payments, logistics software, Acme"
          onChange={(e) => setCompanyForm({ ...companyForm, keyword: e.target.value })}
        />
        <p className="text-[10px] text-muted-foreground mt-1 leading-snug">Required. Matches company names and descriptions.</p>
      </div>

      <FilterAccordion label="Industry" icon={<Factory className="w-4 h-4" />} isOpen={!!expanded.industry} onToggle={() => toggleSection('industry')} badgeCount={companyForm.industry ? 1 : 0}>
        <TagInput
          label="Industry"
          max={1}
          tags={companyForm.industry ? [companyForm.industry] : []}
          placeholder="e.g. Software Development"
          suggestions={INDUSTRIES}
          onChange={(t) => setCompanyForm({ ...companyForm, industry: t[0] ?? '' })}
        />
      </FilterAccordion>

      <FilterAccordion label="Company size" icon={<Users2 className="w-4 h-4" />} isOpen={!!expanded.size} onToggle={() => toggleSection('size')} badgeCount={companyForm.headcount.length}>
        <div className="grid grid-cols-2 gap-1">
          {HEADCOUNT_BUCKETS.map((b) => (
            <label key={b} className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
               
                checked={companyForm.headcount.includes(b)}
                onChange={(e) =>
                  setCompanyForm({
                    ...companyForm,
                    headcount: e.target.checked ? [...companyForm.headcount, b] : companyForm.headcount.filter((x) => x !== b),
                  })
                }
              />
              {b}
            </label>
          ))}
        </div>
      </FilterAccordion>

      <FilterAccordion label="HQ country" icon={<Globe className="w-4 h-4" />} isOpen={!!expanded.hq} onToggle={() => toggleSection('hq')} badgeCount={companyForm.country ? 1 : 0}>
        <TagInput
          label="HQ country"
          max={1}
          tags={companyForm.country ? [companyForm.country] : []}
          placeholder="e.g. United Kingdom"
          suggestions={SUPPORTED_COUNTRIES}
          onChange={(t) => setCompanyForm({ ...companyForm, country: t[0] ?? '' })}
        />
      </FilterAccordion>

      <p className="text-[10px] text-muted-foreground leading-snug px-1">
        Industry, size and country from the lists narrow the search itself. A country not on the list is
        checked after each page comes back, so pages can be short: use Load more.
      </p>
    </div>
  )

  const peopleFilters = (
    <div className="flex flex-col gap-3 py-2">
      {(personas as Persona[]).length > 0 && (
        <div>
          <label htmlFor="apply-persona" className="block text-[11px] font-semibold text-foreground mb-1">
            Persona
          </label>
          <div className="flex items-center gap-1.5">
            <Select
              id="apply-persona"
              // Shrinks to leave the × room: a long name would hold it at full width and push it out.
              className={`${inputClass} min-w-0 flex-1`}
              title={appliedPersona?.name}
              value={appliedPersona?.id ?? ''}
              onChange={(e) => {
                const persona = (personas as Persona[]).find((p) => p.id === e.target.value)
                if (persona) applyPersona(persona)
                else setPersonaId(null)
              }}
            >
              <option value="">{appliedPersona ? 'None' : 'Choose a persona…'}</option>
              {(personas as Persona[]).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {appliedPersona && (
              <button type="button" aria-label="Stop using this persona" onClick={() => setPersonaId(null)} className="text-muted-foreground hover:text-foreground shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <p className="text-[10px] text-muted-foreground mt-1.5 leading-snug">
            {appliedPersona
              ? 'People you save are marked as found with this persona. Changing the filters below keeps it.'
              : 'Replaces the filters below with the persona\'s.'}
          </p>
        </div>
      )}
      <div>
        <label className="block text-[11px] font-semibold text-foreground mb-1">Company</label>
        {peopleForm.company ? (
          <div className="border border-border rounded-md-s p-2 bg-background space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground truncate flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                {peopleForm.company.name}
              </span>
              <button type="button" aria-label="Remove company" onClick={() => setPeopleForm({ ...peopleForm, company: null })} className="text-muted-foreground hover:text-foreground">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <DomainCell company={peopleForm.company} onDomainSet={applyDomain} />
            {peopleForm.company.catchAll && verifiedOnly && (
              <p className="text-[10px] leading-snug text-amber-700 dark:text-amber-400">
                {peopleForm.company.name} accepts every address, so emails there can't be verified.
                {!hosted && ' Searching still costs credits.'}
              </p>
            )}
            {!peopleForm.company.domain && (
              <button
                type="button"
                disabled={lookupDomain.isPending}
                onClick={() => lookupDomain.mutate(peopleForm.company!.ref)}
                className="block text-[10px] text-muted-foreground hover:text-foreground underline"
              >
                {lookupDomain.isPending ? 'Looking up…' : hosted ? 'Or look it up on the company page' : 'Or look it up on the company page (1–9 credits)'}
              </button>
            )}
            {lookupDomain.isSuccess && !lookupDomain.data.domain && lookupDomain.data.ref === peopleForm.company.ref && (
              <p className="text-[10px] text-muted-foreground">The company page lists no website. Add the domain by hand to find emails.</p>
            )}
          </div>
        ) : (
          <CompanyPicker hosted={hosted} onPick={(c) => setPeopleForm({ ...peopleForm, company: { ref: c.ref, name: c.name, domain: c.domain, catchAll: c.catchAll } })} />
        )}
      </div>

      <TitlesField
        value={peopleForm.titles}
        onChange={(titles) => setPeopleForm({ ...peopleForm, titles })}
        hosted={hosted}
        isOpen={!!expanded.titles}
        onToggle={() => toggleSection('titles')}
        extra={
          <label className="flex items-start gap-1.5 text-xs text-foreground cursor-pointer mt-3 pt-2 border-t border-border">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={peopleForm.relatedRoles}
              onChange={(e) => setPeopleForm({ ...peopleForm, relatedRoles: e.target.checked })}
            />
            <span>
              Fill with related roles when few match
              <span className="block text-[10px] text-muted-foreground leading-snug">
                Someone else in the same department, such as a Sales Executive for Sales Manager, after everyone with your titles and marked "Related role".
              </span>
            </span>
          </label>
        }
      />
      <SeniorityField value={peopleForm.seniorities} onChange={(seniorities) => setPeopleForm({ ...peopleForm, seniorities })} isOpen={!!expanded.seniority} onToggle={() => toggleSection('seniority')} />
      <IndustryField value={peopleForm.industries} onChange={(industries) => setPeopleForm({ ...peopleForm, industries })} isOpen={!!expanded.peopleIndustry} onToggle={() => toggleSection('peopleIndustry')} />
      <CompanySizeField
        value={peopleForm.companySizes}
        onChange={(companySizes) => setPeopleForm({ ...peopleForm, companySizes })}
        companyChosen={Boolean(peopleForm.company)}
        needsTerm={sizeNeedsTerm(peopleForm)}
        isOpen={!!expanded.peopleSize}
        onToggle={() => toggleSection('peopleSize')}
      />

      <FilterAccordion label="Signals" icon={<Flame className="w-4 h-4" />} isOpen={!!expanded.signals} onToggle={() => toggleSection('signals')} badgeCount={peopleForm.signals.length}>
        <div className="space-y-2">
          {SEARCH_SIGNALS.filter((s) => !WEB_KINDS.includes(s.kind) || webSignals.includes(s.kind as 'hiring' | 'funding')).map((s) => {
            const checked = peopleForm.signals.includes(s.kind)
            // New in role ticked already can still be unticked.
            const unavailable = (Boolean(peopleForm.company) && s.kind === 'warm') || (titleSearchVerified && s.kind === 'new_in_role' && !checked)
            return (
              <label key={s.kind} className={`flex items-start gap-1.5 text-xs text-foreground ${unavailable ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={checked}
                  disabled={unavailable}
                  onChange={(e) =>
                    setPeopleForm({
                      ...peopleForm,
                      signals: e.target.checked ? [...peopleForm.signals, s.kind] : peopleForm.signals.filter((x) => x !== s.kind),
                    })
                  }
                />
                <span className={unavailable ? 'opacity-60' : undefined}>
                  {s.label}
                  <span className="block text-[10px] text-muted-foreground leading-snug">{(titleSearchVerified && VERIFIED_SIGNAL_HINTS[s.kind]) || s.hint}</span>
                </span>
              </label>
            )
          })}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer mt-3 pt-2 border-t border-border">
          <input type="checkbox" checked={signalsFirst} onChange={(e) => setSignalsFirst(e.target.checked)} />
          Show people with signals first
        </label>
        <p className="text-[10px] text-muted-foreground mt-1.5 leading-snug">
          With none ticked, every result still shows its signals. Ticking one keeps only people who have at least one of those ticked.
        </p>
      </FilterAccordion>

      <CountryField value={peopleForm.country} onChange={(country) => setPeopleForm({ ...peopleForm, country })} hosted={hosted} isOpen={!!expanded.country} onToggle={() => toggleSection('country')} />
      <KeywordField
        value={peopleForm.keyword}
        onChange={(keyword) => setPeopleForm({ ...peopleForm, keyword })}
        hint={titleSearchVerified ? 'Keeps only people whose job title, employer or its industry has these words.' : undefined}
        isOpen={!!expanded.keyword}
        onToggle={() => toggleSection('keyword')}
      />

      <div className="flex items-start justify-between gap-3 py-3.5">
        <div className="min-w-0">
          <label htmlFor="include-contacts" className="flex items-center gap-2.5 text-xs font-medium text-foreground/80 cursor-pointer">
            <BookUser className="w-4 h-4 text-muted-foreground shrink-0" />
            Include existing contacts
          </label>
          <p className="text-[10px] text-muted-foreground mt-1.5 leading-snug">
            {peopleForm.includeContacts
              ? 'People already in your contacts are shown, with the details you saved.'
              : 'People already in your contacts are left out, and more are searched for to fill the page.'}
          </p>
        </div>
        <button
          id="include-contacts"
          type="button"
          role="switch"
          aria-checked={peopleForm.includeContacts}
          onClick={() => setPeopleForm({ ...peopleForm, includeContacts: !peopleForm.includeContacts })}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            peopleForm.includeContacts ? 'bg-accent' : 'bg-muted'
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
              peopleForm.includeContacts ? 'translate-x-4' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

    </div>
  )

  const filtersHeader = (
    <div className="p-4 border-b border-border flex items-center justify-between bg-card/50">
      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
        {mode === 'companies' ? 'Company filters' : 'People filters'}
      </h3>
      <button type="button" onClick={handleClear} className="text-[10px] text-accent hover:underline font-semibold">
        Clear
      </button>
    </div>
  )

  const filtersFooter = (
    <div className="p-4 border-t border-border bg-card/50 flex flex-col gap-2">
      {formError && <p className="text-[11px] text-destructive font-medium">{formError}</p>}
      {mode === 'people' && (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="people-page-size" className="text-[11px] font-semibold text-foreground">
            Results per page
          </label>
          <Select
            id="people-page-size"
            value={peopleForm.count}
            onChange={(e) => setPeopleForm({ ...peopleForm, count: Number(e.target.value) })}
            className="px-2 py-1 text-xs bg-background border border-border rounded focus:ring-1 focus:ring-accent outline-none"
          >
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </div>
      )}
      {mode === 'people' && !hosted && (
        <p className="text-[10px] text-muted-foreground leading-snug">
          About <span className="font-semibold text-foreground">{creditsPerPage(peopleForm)} credits</span> per page: 3 for the
          search plus 3 per result, since each profile is checked for their current job and company. If some results are
          left out (hidden surnames, other employers), up to 3 more searches fill the page, costing a little more.
        </p>
      )}
      {mode === 'people' && catchAllPrompt && peopleForm.company?.catchAll && (
        <div role="alert" className="border border-amber-500/40 bg-amber-500/10 p-2 space-y-1.5 text-[11px] leading-snug text-amber-800 dark:text-amber-300">
          <p>
            <span className="font-semibold">{peopleForm.company.name}</span> accepts every address, so no email you find there
            can be verified.{!hosted && ` This search would still use up to ${creditsPerPage(peopleForm)} credits.`}
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setCatchAllOkFor(peopleForm.company!.ref)
                startPeopleSearch()
              }}
              className="font-semibold underline underline-offset-2"
            >
              Search anyway
            </button>
            <button type="button" onClick={() => setCatchAllPrompt(false)} className="underline underline-offset-2">
              Cancel
            </button>
          </div>
        </div>
      )}
      <button
        type="submit"
        className="w-full bg-primary text-primary-foreground py-2 rounded-md-s text-xs font-semibold hover:bg-primary/85 active:scale-95 transition-all flex items-center justify-center gap-2"
      >
        <Search className="w-3.5 h-3.5" />
        {mode === 'companies' ? 'Search companies' : 'Search people'}
      </button>
    </div>
  )

  const filtersBody = mode === 'companies' ? companyFilters : peopleFilters

  const renderEmpty = (message: string) => (
    <div className="px-6 py-16 text-center text-muted-foreground text-xs font-medium">{message}</div>
  )

  return (
    <div className="flex w-full h-full overflow-hidden bg-background">
      <form onSubmit={handleSearch} className="hidden lg:flex w-72 shrink-0 border-r border-border bg-card flex-col h-full overflow-hidden select-none">
        {filtersHeader}
        <div className="flex-1 overflow-y-auto custom-scrollbar px-4 py-2">{filtersBody}</div>
        {filtersFooter}
      </form>

      <Sheet
        isOpen={isFiltersOpen}
        onClose={() => setIsFiltersOpen(false)}
        title={<h3 className="text-base font-bold text-foreground">{mode === 'companies' ? 'Company filters' : 'People filters'}</h3>}
        className="lg:hidden"
        footer={<form onSubmit={handleSearch}>{filtersFooter}</form>}
      >
        <div className="px-4 py-2">{filtersBody}</div>
      </Sheet>

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-border bg-card flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-foreground font-display leading-tight">Prospect Search</h1>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Find people by job title, seniority, industry, company size and country. Emails are looked up only when you save someone to a list.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <SearchByAI onApply={applySuggestion} />
            <button
              type="button"
              onClick={() => setIsFiltersOpen(true)}
              className="lg:hidden text-xs border border-border bg-card px-3 py-2 rounded-md-s font-semibold flex items-center gap-1.5 hover:bg-muted transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filters
              {activeFilterCount > 0 && <span className="bg-accent text-accent-foreground rounded-full px-1.5 text-[10px] font-bold">{activeFilterCount}</span>}
            </button>
            {selected.size > 0 && (
              <Button
                size="sm"
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => setIsSaveOpen(true)}
                disabled={demo}
                title={demo ? 'People found in this demo can’t be saved' : undefined}
              >
                Save {selected.size} to list
              </Button>
            )}
          </div>
        </div>

        <div className="px-4 sm:px-6 border-b border-border flex items-center justify-between gap-3 bg-card/10 shrink-0">
          <div role="tablist" className="flex gap-4">
            {(['people', 'companies'] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                type="button"
                onClick={() => {
                  setMode(m)
                  setFormError(null)
                }}
                className={`py-2.5 text-xs font-semibold border-b-2 transition-colors ${mode === m ? 'border-accent text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
              >
                {m === 'companies' ? 'Browse companies' : 'People'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-[10px] text-muted-foreground font-medium">
            {hasSearched && !active.isLoading && !active.error && (
              <span>
                {shownCount} shown{reportedTotal ? ` · ~${reportedTotal.toLocaleString()} reported` : ''}
              </span>
            )}
            {selected.size > 0 && (
              <button type="button" className="hover:text-foreground underline" onClick={() => setSelected(new Map())}>
                Clear {selected.size} selected
              </button>
            )}
          </div>
        </div>

        {demo && (
          <div className="px-4 sm:px-6 py-2 border-b border-border bg-accent/[0.07] dark:bg-accent/10 shrink-0 flex items-start gap-2 text-[11px] text-muted-foreground">
            <Info className="w-3.5 h-3.5 text-accent shrink-0 mt-px" />
            <span>
              <span className="font-semibold text-foreground">Demo workspace.</span> Searches are real, but names, companies and emails are hidden
              (J*** S*** at A***), and people found here can’t be saved.
            </span>
          </div>
        )}

        {mode === 'people' && hiddenCount > 0 && (
          <div className="px-6 py-2 border-b border-border bg-muted/40 shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span>
              {hiding
                ? `${hiddenCount} ${hiddenCount === 1 ? 'person is' : 'people are'} hidden because their email can't be verified`
                : `Showing ${hiddenCount} ${hiddenCount === 1 ? 'person' : 'people'} whose email can't be verified`}
              {hiddenWhy ? ` (${hiddenWhy}).` : '.'}
            </span>
            <button type="button" onClick={() => setShowHidden((v) => !v)} className="font-semibold text-accent hover:underline">
              {hiding ? 'Show them' : 'Hide them'}
            </button>
          </div>
        )}

        {mode === 'people' && people.data?.pages[0]?.resumed && (
          <div className="px-6 py-2 border-b border-border bg-muted/40 shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span>Carried on from where your last search with these filters stopped, so you don't see the same people again.</span>
            <button
              type="button"
              onClick={() => setPeopleSearch((s) => s && { ...s, fromStart: true })}
              className="font-semibold text-accent hover:underline"
            >
              Start from the top
            </button>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="px-6 py-2 border-b border-border bg-amber-500/10 shrink-0 flex flex-col gap-1">
            {warnings.map((w, i) => (
              <div key={i} className="flex items-start gap-2 text-amber-600 dark:text-amber-500">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="text-[10px] leading-snug font-medium">{w}</span>
              </div>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-auto custom-scrollbar bg-background">
          {active.error ? (
            <div className="px-6 py-16 flex flex-col items-center gap-2 text-destructive text-center">
              <AlertCircle className="w-6 h-6" />
              <span className="text-xs font-semibold max-w-md">{(active.error as Error).message}</span>
              {/Settings → Data source/.test((active.error as Error).message) && (
                <Link
                  to="/settings"
                  search={{ tab: 'source' }}
                  className="mt-2 text-xs font-semibold text-accent hover:underline"
                >
                  Open prospecting settings
                </Link>
              )}
            </div>
          ) : !hasSearched ? (
            renderEmpty(
              mode === 'companies'
                ? 'Search for companies by keyword, then open one to find people there.'
                : 'Search for people by job title, seniority or keyword. Add a company to search inside just one.',
            )
          ) : active.isLoading && !(mode === 'people' && searching?.items.length) ? (
            <div className="px-6 py-16 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : shownCount === 0 ? (
            renderEmpty(
              mode === 'people' && hiding
                ? "Everyone found so far is someone whose email can't be verified. Show them, or load more to keep looking."
                : stillChecking
                  ? 'Nobody to show yet: their employers are still being checked. Load more shows those that pass.'
                  : active.hasNextPage
                  ? 'Nothing on this page matched your filters. Load more to keep looking.'
                  : 'No results. Try a broader keyword or fewer filters.',
            )
          ) : mode === 'companies' ? (
            <CompanyResults companies={companyItems} onFindPeople={findPeople} onDomainSet={applyDomain} />
          ) : (
            <PeopleResults
              people={peopleItems}
              refined={refined}
              selected={selected}
              onToggle={togglePerson}
              onToggleAll={toggleAllPeople}
              reveals={reveals}
              onReveal={reveal}
              onFixDomain={fixDomain}
              isCatchAll={isCatchAll}
              verifiedOnly={verifiedOnly}
              brief={hosted}
            />
          )}

          {mode === 'people' && searching && searching.items.length > 0 && (
            <div className="px-6 py-3 flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                {searching.items.length} of the {peopleSearch?.count ?? EMPTY_PEOPLE_FORM.count} asked for so far. Still searching: more people will appear here as they're found.
              </span>
            </div>
          )}

          {hasSearched && active.hasNextPage && !active.error && !(mode === 'people' && searching?.items.length) && (
            <div className="p-4 flex justify-center">
              <Button variant="outline" size="sm" isLoading={active.isFetchingNextPage} onClick={() => active.fetchNextPage()}>
                Load more
              </Button>
            </div>
          )}
        </div>
      </div>

      <SaveProspectsDialog
        isOpen={isSaveOpen}
        people={peopleToSave}
        persona={appliedPersona}
        onClose={(saved) => {
          setIsSaveOpen(false)
          if (saved) setSelected(new Map())
        }}
      />
    </div>
  )
}
