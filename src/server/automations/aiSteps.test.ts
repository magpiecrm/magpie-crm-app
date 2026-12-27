import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// The steps that make things: Find prospects into a new list, Create a
// sequence (its emails written by the AI, mocked here), and Add to a sequence
// picking the one made above. The search, the save and the AI are replaced.

const scratchDir = mkdtempSync(join(tmpdir(), 'automations-ai-test-'))
process.env.DATABASE_PATH = join(scratchDir, 'local_db.json')
process.env.PUBLIC_URL = 'https://app.example.test'

const found: string[] = []
const jobs = new Map<string, unknown>()
vi.mock('../prospecting/search', () => ({
  searchPeople: vi.fn(async () => ({ items: found.map((email) => ({ email })) })),
  startSave: vi.fn(async (listId: number, people: Array<{ email: string }>) => {
    const { db } = await import('../db')
    for (const p of people) {
      db.upsertContact(p.email, {}, { create: true })
      db.addContactToList(listId, p.email)
    }
    const job = { id: `job${jobs.size + 1}`, status: 'done', outcomes: people.map((p) => ({ status: 'saved', email: p.email })) }
    jobs.set(job.id, job)
    return job
  }),
}))
vi.mock('../prospecting/save', () => ({ getJob: (id: string) => jobs.get(id) ?? null }))
const asked: Array<{ brief: string; emails: number; persona: string | null }> = []
vi.mock('../sequences/aiDraft', () => ({
  writeSequenceEmails: vi.fn(async (input: { brief: string; emails: number; persona: { name: string } | null }) => {
    asked.push({ brief: input.brief, emails: input.emails, persona: input.persona?.name ?? null })
    return [
      { delay_days: 0, subject: 'A quick idea', body: 'Hi {{ contact.first_name | default: "there" }}, an idea for your team.' },
      { delay_days: 3, subject: null, body: 'One more thought for your team.' },
    ]
  }),
}))
vi.mock('../copilot/availability', () => ({ aiAvailable: () => ({ ok: true, web: false }) }))
vi.mock('../nodemailer', () => ({ sendMail: vi.fn(async () => ({ messageId: 'id' })) }))
const notices: string[] = []
vi.mock('../notify', () => ({ notify: (type: string, message: string) => notices.push(`${type}: ${message}`) }))

const { db } = await import('../db')
const { automations } = await import('.')
const { runAutomationJobs } = await import('./engine')
type Input = Parameters<typeof automations.create>[0]
type FlowStep = import('../../features/automations/types').FlowStep

afterAll(() => {
  delete process.env.DATABASE_PATH
  rmSync(scratchDir, { recursive: true, force: true })
})

let ids = 0
const step = <T extends object>(s: T): T & { id: string } => ({ ...s, id: `a${++ids}` })

function reset() {
  db.mutate((d) => {
    d.automations = []
    d.automation_jobs = []
    d.automation_runs = []
    d.automation_states = {}
    d.contacts = []
    d.list_contacts = []
    d.lists = []
    d.personas = []
    d.sequences = []
    d.sequence_enrollments = []
    d.senders = [{ id: 1, name: 'Ann', email: 'ann@ourco.example' }]
  })
  found.length = 0
  asked.length = 0
  notices.length = 0
}

const persona = () =>
  db.addPersona({
    name: 'Ops leaders at UK hauliers',
    description: 'Heads of operations at UK hauliers.',
    criteria: { titles: ['Head of Operations'], seniorities: [], industries: [], companySizes: [], country: 'United Kingdom', keyword: '' },
    painPoints: 'Planning routes by hand.',
    valueProp: 'Fewer empty miles.',
  })

const find = (extra: Record<string, unknown> = {}) =>
  step({ kind: 'find_prospects' as const, personaId: persona(), titles: [], country: '', keyword: '', count: 25, listId: 0, newListName: 'Hauliers {{ trigger.date }}', ...extra })

async function run(flow: FlowStep[]) {
  const a = automations.create({ name: 'Find', trigger: { kind: 'manual' }, conditions: [], flow, once_per_contact: false } as Input, null)
  automations.runNow(a.id, {}, null)
  await settle()
  return a
}

/** Runs until nothing is left to do: Find prospects and Create a sequence go to the slow lane, which carries on in the background. */
async function settle() {
  for (let i = 0; i < 200; i++) {
    await runAutomationJobs()
    if (!(db.data.automation_jobs ?? []).length && (db.data.automation_runs ?? []).every((r) => r.finished_at)) return
    await new Promise((r) => setTimeout(r, 15))
  }
}

beforeEach(reset)

describe('Find prospects into a new list', () => {
  it('makes a list named with the date, saves there, and says which', async () => {
    found.push('p1@example.com', 'p2@example.com')
    const f = find()
    const a = await run([f, step({ kind: 'notify_team' as const, message: '{{ steps.' + f.id + '.list_name }}: {{ steps.' + f.id + '.saved }}' })])
    expect(db.data.lists).toHaveLength(1)
    expect(db.data.lists[0].name).toMatch(/^Hauliers \d{1,2} [A-Z][a-z]{2} \d{4}$/)
    expect(db.data.list_contacts.filter((lc) => lc.list_id === db.data.lists[0].id).map((lc) => lc.contact_email).sort()).toEqual(found.sort())
    expect(notices).toEqual([`automation: ${db.data.lists[0].name}: 2`])
    expect(automations.runs(a.id)[0].status).toBe('done')
  })

  it('numbers the name when a run finds a list of that name already, so each run has its own', async () => {
    found.push('p1@example.com')
    const flow = [find()]
    await run(flow)
    await run(flow)
    const names = db.data.lists.map((l) => l.name).sort()
    expect(names).toHaveLength(2)
    expect(names[1]).toBe(`${names[0]} 2`)
  })

  it("makes no list when the search finds nobody", async () => {
    const a = await run([find()])
    expect(db.data.lists).toHaveLength(0)
    expect(automations.runs(a.id)[0].steps.at(-1)?.detail).toMatch(/found nobody new/)
  })

  it('refuses a new list with no name when saving', () => {
    expect(() => automations.create({ name: 'x', trigger: { kind: 'manual' }, conditions: [], flow: [find({ newListName: '  ' })], once_per_contact: false } as Input, null)).toThrow('name the new list')
  })
})

describe('Create a sequence', () => {
  const create = (extra: Record<string, unknown> = {}) =>
    step({ kind: 'create_sequence' as const, name: 'Outreach {{ trigger.date }}', personaId: persona(), brief: 'We plan routes.', senderId: null, emails: 3, ...extra })

  it('makes a draft with the AI’s emails, given the persona and the brief, and Add to a sequence can pick it', async () => {
    found.push('p1@example.com', 'p2@example.com')
    const f = find()
    const c = create()
    await run([
      f,
      c,
      step({ kind: 'for_each' as const, source: { kind: 'step' as const, stepId: f.id }, steps: [step({ kind: 'enroll_sequence' as const, sequenceId: `step:${c.id}` })] }),
    ])
    expect(asked).toEqual([{ brief: 'We plan routes.', emails: 3, persona: 'Ops leaders at UK hauliers' }])
    const [seq] = db.data.sequences ?? []
    expect(seq.name).toMatch(/^Outreach \d{1,2} [A-Z][a-z]{2} \d{4}$/)
    expect(seq.status).toBe('draft')
    expect(seq.steps.map((s) => [s.delay_days, s.subject])).toEqual([[0, 'A quick idea'], [3, null]])
    expect((db.data.sequence_enrollments ?? []).map((e) => e.sequence_id)).toEqual([seq.id, seq.id])
  })

  it('numbers the name when a sequence of that name exists', async () => {
    const flow = [create()]
    await run(flow)
    await run(flow)
    const names = (db.data.sequences ?? []).map((s) => s.name).sort()
    expect(names[1]).toBe(`${names[0]} 2`)
  })

  it('fails the run, saying why, when the AI can\u2019t write the emails, and makes no sequence', async () => {
    const draft = await import('../sequences/aiDraft')
    vi.mocked(draft.writeSequenceEmails).mockRejectedValueOnce(new Error('The AI is not set up.'))
    const a = await run([create()])
    const [r] = automations.runs(a.id)
    expect(r.status).toBe('failed')
    expect(r.steps.at(-1)?.detail).toMatch(/AI is not set up/)
    expect(db.data.sequences ?? []).toHaveLength(0)
  })

  it('refuses, when saving, a sequence with no persona or offer, and one picked from a step that makes none', () => {
    const make = (flow: FlowStep[]) => automations.create({ name: 'x', trigger: { kind: 'manual' }, conditions: [], flow, once_per_contact: false } as Input, null)
    expect(() => make([create({ personaId: null, brief: '' })])).toThrow('choose a persona, or say what you offer')
    const task = step({ kind: 'create_task' as const, body: 'x', dueInDays: null })
    expect(() => make([task, step({ kind: 'enroll_sequence' as const, sequenceId: `step:${task.id}` })])).toThrow('only a Create a sequence step makes a sequence')
  })
})
