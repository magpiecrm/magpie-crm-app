import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// Automations end to end on a real (scratch) database: triggers queue runs,
// the engine does their actions, with sending and notifications replaced.

const scratchDir = mkdtempSync(join(tmpdir(), 'automations-test-'))
process.env.DATABASE_PATH = join(scratchDir, 'local_db.json')
process.env.PUBLIC_URL = 'https://app.example.test'

type Sent = { to: string; subject: string; html: string; from?: string; unsubscribeUrl?: string }
const sent: Sent[] = []
vi.mock('../nodemailer', () => ({
  sendMail: vi.fn(async (msg: Sent) => {
    sent.push(msg)
    inflightDuringSend.push((db.data.automation_inflight ?? []).length)
    return { messageId: 'provider-id' }
  }),
}))
const inflightDuringSend: number[] = []
const notices: string[] = []
vi.mock('../notify', () => ({ notify: (type: string, message: string) => notices.push(`${type}: ${message}`) }))

const { db } = await import('../db')
const { automations } = await import('.')
const { emitAutomationEvent, listenForContactChanges, MAX_CHAIN, queueAutomationFor, trimRuns } = await import('./events')
const { personasUsedBy } = await import('./usage')
const { deleteList } = await import('../emailService')
const { runAutomationJobs, runDueSchedules, recoverCutOffRuns } = await import('./engine')
const { nextScheduledRun, zonedTime } = await import('./schedule')
const { postWebhook } = await import('./webhook')
const { createList, createContact, deleteContacts } = await import('../emailService')
type Input = Parameters<typeof automations.create>[0]
type AutomationAction = import('../../features/automations/types').AutomationAction
type FlowStep = import('../../features/automations/types').FlowStep

afterAll(() => {
  delete process.env.DATABASE_PATH
  rmSync(scratchDir, { recursive: true, force: true })
})

listenForContactChanges()

const DAY = 86_400_000

function reset() {
  db.mutate((d) => {
    d.automations = []
    d.automation_jobs = []
    d.automation_runs = []
    d.automation_states = {}
    d.automation_inflight = []
    d.contacts = []
    d.list_contacts = []
    d.lists = []
    d.activities = []
    d.deals = []
    d.senders = [{ id: 1, name: 'Ann', email: 'ann@ourco.example' }]
  })
  sent.length = 0
  notices.length = 0
  inflightDuringSend.length = 0
}

let ids = 0
/** A step with an id. */
const step = <T extends object>(s: T): T & { id: string } => ({ ...s, id: `s${++ids}` })
type Make = Partial<Omit<Input, 'flow'>> & Pick<Input, 'trigger'> & ({ actions: AutomationAction[] } | { flow: FlowStep[] })

/** An automation from a flow, or from actions one after another. */
function make(input: Make, on = true) {
  const { actions: _actions, flow: _flow, ...rest } = input as Make & { actions?: unknown; flow?: unknown }
  const flow = 'flow' in input ? input.flow : input.actions.map((a) => step(a) as FlowStep)
  const a = automations.create({ name: 'Test', conditions: [], once_per_contact: true, ...rest, flow }, null)
  if (on) automations.setEnabled(a.id, true)
  return a
}

const runsOf = (id: string) => automations.runs(id)

beforeEach(reset)

describe('triggers', () => {
  it('a new contact starts an automation, which adds them to a list and makes a task', async () => {
    const { id: listId } = await createList('Welcome')
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'add_to_list', listId }, { kind: 'create_task', body: 'Call {{ contact.first_name }}', dueInDays: 1 }] })
    await createContact({ email: 'Bo@Example.com', attributes: { FIRSTNAME: 'Bo' } })
    expect(db.data.automation_jobs).toHaveLength(1)
    await runAutomationJobs()
    expect(db.data.list_contacts).toContainEqual({ list_id: listId, contact_email: 'bo@example.com' })
    const task = db.data.activities!.find((x) => x.kind === 'task')
    expect(task?.body).toBe('Call Bo')
    expect(task?.contact_email).toBe('bo@example.com')
    const [run] = runsOf(a.id)
    expect(run.status).toBe('done')
    expect(run.steps.map((s) => s.outcome)).toEqual(['done', 'done'])
  })

  it('runs once for each person when told to, however often the trigger happens', async () => {
    const a = make({ trigger: { kind: 'form_submitted', formId: null }, actions: [{ kind: 'notify_team', message: 'hi' }] })
    const event = { kind: 'form_submitted' as const, contact_email: 'x@example.com', form_id: 'f1', label: 'Submitted' }
    expect(emitAutomationEvent(event)).toBe(1)
    expect(emitAutomationEvent(event)).toBe(0)
    automations.update(a.id, { name: 'Test', trigger: { kind: 'form_submitted', formId: null }, conditions: [], flow: [step({ kind: 'notify_team' as const, message: 'hi' })], once_per_contact: false })
    expect(emitAutomationEvent(event)).toBe(1)
  })

  it('a trigger for one list ignores the others', async () => {
    const { id: one } = await createList('One')
    const { id: two } = await createList('Two')
    make({ trigger: { kind: 'added_to_list', listId: one }, actions: [{ kind: 'notify_team', message: 'hi' }] })
    expect(emitAutomationEvent({ kind: 'added_to_list', contact_email: 'a@example.com', list_id: two, label: '' })).toBe(0)
    expect(emitAutomationEvent({ kind: 'added_to_list', contact_email: 'a@example.com', list_id: one, label: '' })).toBe(1)
  })

  it('a switched-off automation starts nothing', () => {
    make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'notify_team', message: 'hi' }] }, false)
    expect(emitAutomationEvent({ kind: 'contact_added', contact_email: 'a@example.com', label: '' })).toBe(0)
  })
})

describe('conditions', () => {
  it('a run whose conditions miss is skipped, saying why', async () => {
    const { id: vip } = await createList('VIP')
    const a = make({ trigger: { kind: 'contact_added' }, conditions: [{ kind: 'in_list', listId: vip }], actions: [{ kind: 'notify_team', message: 'hi' }] })
    await createContact({ email: 'c@example.com' })
    await runAutomationJobs()
    const [run] = runsOf(a.id)
    expect(run.status).toBe('skipped')
    expect(run.steps[0].detail).toBe('Not on "VIP"')
    expect(notices.filter((n) => n.startsWith('automation:'))).toEqual([])
  })

  it('field conditions compare without minding case', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, conditions: [{ kind: 'field', key: 'job_title', op: 'contains', value: 'founder' }], actions: [{ kind: 'notify_team', message: 'hi' }] })
    db.upsertContact('d@example.com', { builtin: { job_title: 'Co-Founder' } }, { create: true })
    await runAutomationJobs()
    expect(runsOf(a.id)[0].status).toBe('done')
  })
})

describe('chains', () => {
  it("two automations that set each other off don't go round for ever", async () => {
    const { id: one } = await createList('One')
    const { id: two } = await createList('Two')
    const { id: three } = await createList('Three')
    const a = make({ trigger: { kind: 'added_to_list', listId: one }, actions: [{ kind: 'remove_from_list', listId: one }, { kind: 'add_to_list', listId: two }], once_per_contact: false })
    const b = make({ trigger: { kind: 'added_to_list', listId: two }, actions: [{ kind: 'add_to_list', listId: one }, { kind: 'add_to_list', listId: three }], once_per_contact: false })
    db.upsertContact('e@example.com', {}, { create: true })
    db.addContactToList(one, 'e@example.com')
    for (let i = 0; i < 5; i++) await runAutomationJobs()
    // A ran, B ran from it, and B putting them back on One didn't start A again.
    expect(runsOf(a.id)).toHaveLength(1)
    expect(runsOf(b.id)).toHaveLength(1)
    expect(db.data.list_contacts.filter((lc) => lc.contact_email === 'e@example.com').map((lc) => lc.list_id).sort()).toEqual([one, two, three].sort())
    expect(db.data.automation_jobs).toEqual([])
    expect(MAX_CHAIN).toBeGreaterThan(1)
  })
})

describe('waits', () => {
  it('a wait puts the rest of the run off, and switching off stops it', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'wait', amount: 2, unit: 'days' }, { kind: 'notify_team', message: 'Later for {{ contact.email }}' }] })
    db.upsertContact('f@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(runsOf(a.id)[0].status).toBe('waiting')
    expect(db.data.automation_jobs).toHaveLength(1)
    // Not yet due.
    await runAutomationJobs(() => new Date(Date.now() + DAY))
    expect(notices).toEqual([])
    await runAutomationJobs(() => new Date(Date.now() + 2 * DAY + 60_000))
    expect(notices).toEqual(['automation: Later for f@example.com'])
    expect(runsOf(a.id)[0].status).toBe('done')

    db.upsertContact('g@example.com', {}, { create: true })
    await runAutomationJobs()
    automations.setEnabled(a.id, false)
    expect(db.data.automation_jobs).toEqual([])
    expect(runsOf(a.id)[0].status).toBe('stopped')
  })
})

describe('send an email', () => {
  const action = { kind: 'send_email' as const, senderId: 1, subject: 'Hi {{ contact.first_name }}', templateId: null, body: 'Hello {{ contact.first_name }},\n\nWelcome.' }

  it('sends with merge tags filled and an unsubscribe link', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [action] })
    db.upsertContact('h@example.com', { builtin: { first_name: 'Hal' } }, { create: true })
    await runAutomationJobs()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: 'h@example.com', subject: 'Hi Hal', from: '"Ann" <ann@ourco.example>' })
    expect(sent[0].html).toContain('Hello Hal,')
    expect(sent[0].html).toContain('/api/unsubscribe?t=')
    expect(runsOf(a.id)[0].steps[0].detail).toBe('Sent "Hi Hal"')
  })

  it("skips someone who's unsubscribed, and the run carries on", async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [action, { kind: 'notify_team', message: 'next' }] })
    db.upsertContact('i@example.com', {}, { create: true, status: 'unsubscribed' })
    await runAutomationJobs()
    expect(sent).toEqual([])
    const [run] = runsOf(a.id)
    expect(run.steps.map((s) => s.outcome)).toEqual(['skipped', 'done'])
    expect(run.status).toBe('done')
  })

  it("fails on a merge tag it can't fill, stops the run, and tells the team", async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ ...action, subject: 'Hi {{ contact.nickname }}' }, { kind: 'notify_team', message: 'next' }] })
    db.upsertContact('j@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(sent).toEqual([])
    const [run] = runsOf(a.id)
    expect(run.status).toBe('failed')
    expect(run.steps).toHaveLength(1)
    expect(notices[0]).toMatch(/^automation: "Test" stopped: 1\. Send an email: Not sent/)
  })
})

describe('deals', () => {
  it("makes a deal for them once, and doesn't make a second while it's open", async () => {
    const a = make({ trigger: { kind: 'manual' }, actions: [{ kind: 'create_deal', name: '{{ contact.company }}', pipelineId: null, stageId: null, value: 50000 }], once_per_contact: false })
    db.upsertContact('k@example.com', { builtin: { company: 'Kite Ltd' } }, { create: true })
    automations.runNow(a.id, { email: 'k@example.com' }, null)
    await runAutomationJobs()
    automations.runNow(a.id, { email: 'k@example.com' }, null)
    await runAutomationJobs()
    expect(db.data.deals!.map((d) => [d.name, d.value, d.contact_emails])).toEqual([['Kite Ltd', 50000, ['k@example.com']]])
    expect(runsOf(a.id).map((r) => r.steps[0].outcome)).toEqual(['skipped', 'done'])
  })
})

describe('a restart part-way', () => {
  it('notes the thread it is working on, and clears it when the thread is done', async () => {
    make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'send_email', subject: 'Hi', body: 'Hello', templateId: null, senderId: 1 }] })
    db.upsertContact('r@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(sent).toHaveLength(1)
    expect(inflightDuringSend).toEqual([1])
    expect(db.data.automation_inflight).toEqual([])
  })

  it('ends a run the server was in the middle of when it stopped, and tells the team', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'wait', amount: 1, unit: 'days' }, { kind: 'notify_team', message: 'Later' }] })
    db.upsertContact('c@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(runsOf(a.id)[0].status).toBe('waiting')
    // The thread was taken off the queue, and the server stopped before it finished.
    const [job] = db.data.automation_jobs!.splice(0, 1)
    db.mutate((d) => {
      d.automation_inflight = [{ job_id: job.id, run_id: job.run_id, automation_id: job.automation_id }]
    })

    expect(await recoverCutOffRuns()).toBe(1)
    const run = runsOf(a.id)[0]
    expect(run.status).toBe('failed')
    expect(run.finished_at).not.toBeNull()
    expect(run.steps.at(-1)?.detail).toMatch(/restarted while this run was working/)
    expect(db.data.automation_inflight).toEqual([])
    expect(db.data.automation_states?.[run.id]).toBeUndefined()
    expect(notices.some((n) => n.startsWith('automation: "Test" stopped'))).toBe(true)
    // Nothing is done twice: once recovered, there is nothing more to recover.
    expect(await recoverCutOffRuns()).toBe(0)
  })

  it('leaves alone a run that had already finished', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'notify_team', message: 'Now' }] })
    db.upsertContact('d@example.com', {}, { create: true })
    await runAutomationJobs()
    const run = runsOf(a.id)[0]
    expect(run.status).toBe('done')
    db.mutate((d) => {
      d.automation_inflight = [{ job_id: 'old', run_id: run.id, automation_id: a.id }]
    })
    expect(await recoverCutOffRuns()).toBe(0)
    expect(runsOf(a.id)[0].status).toBe('done')
  })
})

describe('run by hand', () => {
  it('runs for a list while switched off, leaving out who it ran for', async () => {
    const { id: listId } = await createList('Leads')
    const a = make({ trigger: { kind: 'manual' }, actions: [{ kind: 'notify_team', message: '{{ contact.email }}' }] }, false)
    for (const e of ['l1@example.com', 'l2@example.com']) {
      db.upsertContact(e, {}, { create: true })
      db.addContactToList(listId, e)
    }
    expect(automations.runNow(a.id, { listId }, 'me@ourco.example')).toEqual({ queued: 2, leftOut: 0 })
    await runAutomationJobs()
    expect(notices.sort()).toEqual(['automation: l1@example.com', 'automation: l2@example.com'])
    expect(automations.runNow(a.id, { listId }, null)).toEqual({ queued: 0, leftOut: 2 })
  })
})

describe('deleting a contact', () => {
  it('leaves no trace of them in automations', async () => {
    const a = make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'wait', amount: 1, unit: 'days' }, { kind: 'notify_team', message: 'x' }] })
    db.upsertContact('m@example.com', {}, { create: true })
    await runAutomationJobs()
    await deleteContacts(['m@example.com'])
    expect(db.data.automations!.find((x) => x.id === a.id)!.ran_for).toEqual([])
    expect(db.data.automation_jobs).toEqual([])
    expect(runsOf(a.id)).toEqual([])
  })
})

describe('flows', () => {
  const notify = (message: string) => step({ kind: 'notify_team' as const, message })

  it('If / else sends each person down one path, and both carry on below it', async () => {
    const a = make({
      trigger: { kind: 'contact_added' },
      once_per_contact: false,
      flow: [
        step({
          kind: 'branch' as const,
          match: 'any' as const,
          conditions: [{ kind: 'field' as const, key: 'job_title', op: 'contains' as const, value: 'founder' }],
          yes: [notify('yes {{ contact.email }}')],
          no: [notify('no {{ contact.email }}')],
        }),
        notify('after {{ contact.email }}'),
      ],
    })
    db.upsertContact('f1@example.com', { builtin: { job_title: 'Founder' } }, { create: true })
    db.upsertContact('o1@example.com', { builtin: { job_title: 'Engineer' } }, { create: true })
    await runAutomationJobs()
    expect(notices.sort()).toEqual(['automation: after f1@example.com', 'automation: after o1@example.com', 'automation: no o1@example.com', 'automation: yes f1@example.com'])
    expect(runsOf(a.id).map((r) => r.status)).toEqual(['done', 'done'])
    expect(db.data.automation_states).toEqual({})
  })

  it('Switch takes the path for the value, or Otherwise', async () => {
    make({
      trigger: { kind: 'contact_added' },
      flow: [
        step({
          kind: 'switch' as const,
          on: 'company',
          cases: [
            { id: 'cuk', value: 'Kite Ltd', steps: [notify('kite {{ contact.email }}')] },
            { id: 'cus', value: 'Acme', steps: [notify('acme {{ contact.email }}')] },
          ],
          otherwise: [notify('other {{ contact.email }}')],
        }),
      ],
    })
    db.upsertContact('k@example.com', { builtin: { company: 'kite ltd' } }, { create: true })
    db.upsertContact('z@example.com', { builtin: { company: 'Zeta' } }, { create: true })
    await runAutomationJobs()
    expect(notices.sort()).toEqual(['automation: kite k@example.com', 'automation: other z@example.com'])
  })

  it('Parallel runs every path, and what follows waits for the slowest', async () => {
    const a = make({
      trigger: { kind: 'contact_added' },
      flow: [
        step({
          kind: 'parallel' as const,
          paths: [
            { id: 'pa', label: 'Slow', steps: [step({ kind: 'wait' as const, amount: 1, unit: 'days' as const }), notify('slow')] },
            { id: 'pb', label: 'Fast', steps: [notify('fast')] },
          ],
        }),
        notify('joined'),
      ],
    })
    db.upsertContact('p@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(notices).toEqual(['automation: fast'])
    expect(runsOf(a.id)[0].status).toBe('waiting')
    await runAutomationJobs(() => new Date(Date.now() + DAY + 60_000))
    expect(notices).toEqual(['automation: fast', 'automation: slow', 'automation: joined'])
    expect(runsOf(a.id)[0].status).toBe('done')
    expect(db.data.automation_jobs).toEqual([])
  })

  it('For each does its steps for everyone on a list, then carries on once', async () => {
    const { id: from } = await createList('From')
    const { id: to } = await createList('To')
    const people = ['q1@example.com', 'q2@example.com', 'q3@example.com']
    for (const e of people) {
      db.upsertContact(e, {}, { create: true })
      db.addContactToList(from, e)
    }
    const loop = step({ kind: 'for_each' as const, source: { kind: 'list' as const, listId: from }, steps: [step({ kind: 'add_to_list' as const, listId: to })] })
    const a = make({ trigger: { kind: 'manual' }, flow: [loop, notify(`went through {{ steps.${loop.id}.count }}`)] })
    automations.runNow(a.id, {}, null)
    await runAutomationJobs()
    expect(db.data.list_contacts.filter((lc) => lc.list_id === to).map((lc) => lc.contact_email).sort()).toEqual(people)
    expect(notices).toEqual(['automation: went through 3'])
    const [run] = runsOf(a.id)
    expect(run.status).toBe('done')
    expect(run.steps.filter((x) => x.action === 'add_to_list').map((x) => x.contact).sort()).toEqual(people)
  })

  it('later steps use what earlier ones made, and can branch on whether they did', async () => {
    const deal = step({ kind: 'create_deal' as const, name: 'Deal for {{ contact.company }}', pipelineId: null, stageId: null, value: null })
    const a = make({
      trigger: { kind: 'manual' },
      once_per_contact: false,
      flow: [
        deal,
        step({
          kind: 'branch' as const,
          match: 'all' as const,
          conditions: [{ kind: 'field' as const, key: `steps.${deal.id}.outcome`, op: 'is' as const, value: 'done' }],
          yes: [notify(`Made {{ steps.${deal.id}.deal_name }}`)],
          no: [notify('They had one already')],
        }),
      ],
    })
    db.upsertContact('r@example.com', { builtin: { company: 'Kite' } }, { create: true })
    automations.runNow(a.id, { email: 'r@example.com' }, null)
    await runAutomationJobs()
    automations.runNow(a.id, { email: 'r@example.com' }, null)
    await runAutomationJobs()
    expect(notices).toEqual(['automation: Made Deal for Kite', 'automation: They had one already'])
  })

  it('a step failing on one path ends the whole run, waits on other paths included', async () => {
    const a = make({
      trigger: { kind: 'contact_added' },
      flow: [
        step({
          kind: 'parallel' as const,
          paths: [
            { id: 'pa', label: 'Later', steps: [step({ kind: 'wait' as const, amount: 1, unit: 'hours' as const }), notify('later')] },
            { id: 'pb', label: 'Broken', steps: [step({ kind: 'send_email' as const, senderId: 1, subject: 'Hi {{ contact.nickname }}', templateId: null, body: 'x' })] },
          ],
        }),
      ],
    })
    db.upsertContact('s@example.com', {}, { create: true })
    await runAutomationJobs()
    expect(runsOf(a.id)[0].status).toBe('failed')
    expect(db.data.automation_jobs).toEqual([])
    await runAutomationJobs(() => new Date(Date.now() + DAY))
    expect(notices.filter((x) => x === 'automation: later')).toEqual([])
  })

  it('someone deleted part-way through a For each ends only their part', async () => {
    const { id: from } = await createList('Loop')
    for (const e of ['t1@example.com', 't2@example.com']) {
      db.upsertContact(e, {}, { create: true })
      db.addContactToList(from, e)
    }
    const a = make({
      trigger: { kind: 'manual' },
      flow: [
        step({ kind: 'for_each' as const, source: { kind: 'list' as const, listId: from }, steps: [step({ kind: 'wait' as const, amount: 1, unit: 'hours' as const }), notify('{{ contact.email }}')] }),
        notify('all done'),
      ],
    })
    automations.runNow(a.id, {}, null)
    await runAutomationJobs()
    await deleteContacts(['t1@example.com'])
    await runAutomationJobs(() => new Date(Date.now() + DAY))
    expect(notices).toEqual(['automation: t2@example.com', 'automation: all done'])
    expect(JSON.stringify(runsOf(a.id))).not.toContain('t1@example.com')
  })

  it("refuses a step that uses one that doesn't come before it", () => {
    const deal = step({ kind: 'create_deal' as const, name: 'x', pipelineId: null, stageId: null, value: null })
    expect(() => make({ trigger: { kind: 'contact_added' }, flow: [notify(`{{ steps.${deal.id}.deal_name }}`), deal] })).toThrow("uses a step that doesn't come before it")
    const other = step({ kind: 'notify_team' as const, message: 'x' })
    expect(() =>
      make({ trigger: { kind: 'contact_added' }, flow: [other, step({ kind: 'for_each' as const, source: { kind: 'step' as const, stepId: other.id }, steps: [notify('y')] })] }),
    ).toThrow('only a Find prospects step gives people')
    const inside = step({ kind: 'create_task' as const, body: 'x', dueInDays: null })
    expect(() =>
      make({
        trigger: { kind: 'contact_added' },
        flow: [
          step({
            kind: 'parallel' as const,
            paths: [
              { id: 'p1', label: 'A', steps: [inside] },
              { id: 'p2', label: 'B', steps: [notify(`{{ steps.${inside.id}.task }}`)] },
            ],
          }),
        ],
      }),
    ).toThrow("doesn't come before it")
  })
})

describe('checks when saving', () => {
  it("refuses what can't run", async () => {
    expect(() => make({ trigger: { kind: 'contact_added' }, actions: [] })).toThrow('Add at least one step.')
    expect(() => make({ trigger: { kind: 'added_to_list', listId: 99 }, actions: [{ kind: 'notify_team', message: '' }] })).toThrow('Choose the list that starts it.')
    expect(() => make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'webhook', url: 'http://example.com/hook' }] })).toThrow('must start https://')
    expect(() => make({ trigger: { kind: 'contact_added' }, actions: [{ kind: 'wait', amount: 1, unit: 'days' }] })).toThrow('Add a step that does something.')
  })

  it('saves new automations switched off', () => {
    const a = automations.create({ name: 'Off', trigger: { kind: 'contact_added' }, conditions: [], flow: [step({ kind: 'notify_team' as const, message: '' })], once_per_contact: true }, null)
    expect(a.enabled).toBe(false)
  })
})

describe('schedules', () => {
  it('finds the next weekday at a local time, across a clock change', () => {
    const s = { kind: 'schedule' as const, every: 'weekday' as const, weekday: 1, hour: 9, minute: 0, timeZone: 'Europe/London', listId: null }
    // Friday 27 March 2026, 10:00 UTC: past 9:00 there, so Monday 30 March, which is in summer time (08:00 UTC).
    expect(nextScheduledRun(s, new Date('2026-03-27T10:00:00Z')).toISOString()).toBe('2026-03-30T08:00:00.000Z')
    expect(nextScheduledRun({ ...s, every: 'week', weekday: 3 }, new Date('2026-03-27T10:00:00Z')).toISOString()).toBe('2026-04-01T08:00:00.000Z')
    expect(nextScheduledRun({ ...s, every: 'hour', minute: 15 }, new Date('2026-03-27T10:20:00Z')).toISOString()).toBe('2026-03-27T11:15:00.000Z')
    expect(zonedTime('2026-07-01', 9, 30, 'America/New_York').toISOString()).toBe('2026-07-01T13:30:00.000Z')
  })

  it('runs for everyone on its list when its time comes, and sets the next time', async () => {
    const { id: listId } = await createList('Weekly')
    db.upsertContact('n@example.com', {}, { create: true })
    db.addContactToList(listId, 'n@example.com')
    const a = make({ trigger: { kind: 'schedule', every: 'day', weekday: 1, hour: 9, minute: 0, timeZone: 'UTC', listId }, actions: [{ kind: 'notify_team', message: 'daily' }], once_per_contact: false })
    const next = db.data.automations!.find((x) => x.id === a.id)!.next_run_at!
    expect(runDueSchedules(new Date(Date.parse(next) - 60_000))).toBe(0)
    expect(runDueSchedules(new Date(next))).toBe(1)
    expect(db.data.automations!.find((x) => x.id === a.id)!.next_run_at).toBe(new Date(Date.parse(next) + DAY).toISOString())
  })
})

describe('webhooks', () => {
  const resolvePublic = async () => ['93.184.216.34']
  it('refuses addresses that are not public https', async () => {
    expect(await postWebhook('http://hooks.example.com/x', {})).toEqual({ ok: false, problem: 'The address must start https://' })
    expect(await postWebhook('https://intranet.example.com/x', {}, { resolve: async () => ['10.0.0.5'] })).toEqual({ ok: false, problem: "intranet.example.com isn't a public address" })
  })
  it('posts the JSON, and treats a redirect as a failure', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const ok = await postWebhook('https://hooks.example.com/x', { a: 1 }, { resolve: resolvePublic, fetchImpl: (async (url: string, init: RequestInit) => (calls.push({ url, body: String(init.body) }), new Response('ok', { status: 200 }))) as any })
    expect(ok).toEqual({ ok: true, status: 200, body: 'ok' })
    expect(calls).toEqual([{ url: 'https://hooks.example.com/x', body: '{"a":1}' }])
    const moved = await postWebhook('https://hooks.example.com/x', {}, { resolve: resolvePublic, fetchImpl: (async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } })) as any })
    expect(moved.ok).toBe(false)
  })
})

describe('a big queue', () => {
  const emails = (n: number) => Array.from({ length: n }, (_, i) => `p${i}@example.com`)

  it("keeps every run that hasn't finished, however many, so its conditions are still checked", async () => {
    const { id: listId } = await createList('Nobody')
    const a = make({ trigger: { kind: 'manual' }, conditions: [{ kind: 'in_list', listId }], actions: [{ kind: 'notify_team', message: 'hello' }] })
    const queued = queueAutomationFor(db.data.automations!.find((x) => x.id === a.id)!, emails(2150), 'By hand', new Date(), { byHand: true })
    expect(queued).toBe(2150)
    expect(db.data.automation_runs!.filter((r) => r.automation_id === a.id)).toHaveLength(2150)
    // Let only the oldest few run: they were the ones that used to be trimmed away and made again as already started.
    const due = db.data.automation_jobs!.map((j) => j.id)
    const first = new Set(due.slice(0, 5))
    const later = new Date(Date.now() + 3_600_000).toISOString()
    for (const j of db.data.automation_jobs!) if (!first.has(j.id)) j.due_at = later
    await runAutomationJobs()
    const done = db.data.automation_runs!.filter((r) => r.finished_at)
    expect(done).toHaveLength(5)
    expect(done.every((r) => r.status === 'skipped')).toBe(true)
    expect(notices).toHaveLength(0)
    expect(db.data.automations!.find((x) => x.id === a.id)!.runs).toBe(5)
  }, 60_000)

  it('trims finished runs to the newest, never one still going', () => {
    const run = (n: number, finished: boolean) => ({ id: `r${n}`, automation_id: 'a', contact_email: null, trigger: '', started_at: new Date(Date.now() - (5000 - n) * 1000).toISOString(), finished_at: finished ? new Date().toISOString() : null, status: finished ? 'done' : 'queued', steps: [] }) as any
    const runs = [...Array.from({ length: 2500 }, (_, i) => run(i, i % 5 !== 0)), ...Array.from({ length: 100 }, (_, i) => run(3000 + i, true))]
    const kept = trimRuns(runs)
    expect(kept.filter((r) => !r.finished_at)).toHaveLength(500)
    expect(kept.filter((r) => r.finished_at)).toHaveLength(2000)
    // The newest finished ones are the ones kept.
    expect(kept.some((r) => r.id === 'r3099')).toBe(true)
    expect(kept.some((r) => r.id === 'r1')).toBe(false)
  })

  it("lets the server's other work in between threads", async () => {
    make({ trigger: { kind: 'manual' }, actions: [{ kind: 'notify_team', message: 'hello' }] })
    queueAutomationFor(db.data.automations![0], emails(40), 'By hand', new Date(), { byHand: true })
    let doneWhenOtherWorkRan = -1
    setTimeout(() => {
      doneWhenOtherWorkRan = db.data.automation_runs!.filter((r) => r.finished_at).length
    }, 0)
    await runAutomationJobs()
    expect(db.data.automation_runs!.filter((r) => r.finished_at)).toHaveLength(40)
    expect(doneWhenOtherWorkRan).toBeGreaterThanOrEqual(0)
    expect(doneWhenOtherWorkRan).toBeLessThan(10)
  }, 60_000)
})

describe('lists and personas an automation uses', () => {
  it("refuses to delete a list an automation uses, and never hands its number to a new list", async () => {
    await createList('Everyone')
    const { id: used } = await createList('Used')
    const { id: spare } = await createList('Spare')
    make({ name: 'Uses it', trigger: { kind: 'added_to_list', listId: used }, actions: [{ kind: 'notify_team', message: 'hi' }] })
    await expect(deleteList(used)).rejects.toThrow('automation "Uses it"')
    await deleteList(spare)
    const { id: next } = await createList('New')
    expect(next).toBeGreaterThan(spare)
    expect(db.data.lists.some((l) => l.id === spare)).toBe(false)
  })

  it('finds the personas its steps use, inside branches too', () => {
    const flow = [
      { id: 'a', kind: 'branch', match: 'all', conditions: [], yes: [{ id: 'b', kind: 'find_prospects', personaId: 'p1', titles: [], country: '', keyword: '', count: 5, listId: 0, newListName: 'x' }], no: [] },
      { id: 'c', kind: 'create_sequence', name: 'S', personaId: null, brief: 'b', senderId: null, emails: 3 },
    ] as any
    expect(personasUsedBy({ flow })).toEqual(['p1'])
  })
})
