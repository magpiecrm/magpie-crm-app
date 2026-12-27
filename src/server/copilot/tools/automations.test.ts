import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { z } from 'zod'

// The copilot's automation tools, run the way the copilot and outside AI apps
// run them (executeTool), on a scratch database. Nothing is sent.

const scratchDir = mkdtempSync(join(tmpdir(), 'automation-tools-test-'))
process.env.DATABASE_PATH = join(scratchDir, 'local_db.json')
vi.mock('../../nodemailer', () => ({ sendMail: vi.fn(async () => ({ messageId: 'x' })) }))

const { db } = await import('../../db')
const { executeTool, PUBLIC_TOOLS } = await import('../mcp')
const { getTool } = await import('.')
const { needsApproval } = await import('../permissions')

afterAll(() => {
  delete process.env.DATABASE_PATH
  rmSync(scratchDir, { recursive: true, force: true })
})

const ctx = { sessionId: 't', getClientState: () => ({}), emitClientAction: () => {} }
async function call(name: string, args: Record<string, unknown>) {
  const out = await executeTool(getTool(name)!, args, ctx, null)
  const text = out.content.find((c) => c.type === 'text')?.text ?? ''
  if (out.isError) throw new Error(text)
  return JSON.parse(text)
}

db.mutate((d) => {
  d.senders.push({ id: 7, name: 'Jo', email: 'jo@acme.test' })
  d.lists.push({ id: 900, name: 'Agencies', created_at: '' } as any, { id: 901, name: 'Welcomed', created_at: '' } as any)
  for (const email of ['ava@larkspur.test', 'ben@larkspur.test']) {
    d.contacts.push({ email, first_name: email.split('@')[0], last_name: 'Stone', job_title: '', company: 'Larkspur', status: 'subscribed', created_at: new Date().toISOString() } as any)
    d.list_contacts.push({ list_id: 900, contact_email: email })
  }
})

const welcome = {
  name: 'Welcome',
  trigger: { kind: 'added_to_list', listId: 900 },
  flow: [
    { id: 's1', kind: 'send_email', senderId: 7, templateId: null, subject: 'Welcome', body: 'Hi {{ contact.first_name | default: "there" }}' },
    { id: 's2', kind: 'wait', amount: 3, unit: 'days' },
    { id: 's3', kind: 'add_to_list', listId: 901 },
  ],
}

describe('automation tools', () => {
  it('makes an automation switched off, and says what it does in words', async () => {
    const a = await call('createAutomation', welcome)
    expect(a).toMatchObject({ name: 'Welcome', switchedOn: false, problem: null, onceForEachPerson: true, runs: 0 })
    expect(a.when).toMatch(/Agencies/)
    expect(a.steps).toHaveLength(3)
    expect(db.data.automations![0].enabled).toBe(false)

    const all = await call('getAutomations', {})
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ name: 'Welcome', enabled: false, steps: ['send_email', 'wait', 'add_to_list'] })
  })

  it('refuses one that points at something that is not there, saying what', async () => {
    await expect(call('createAutomation', { ...welcome, name: 'Bad', trigger: { kind: 'added_to_list', listId: 4242 } })).rejects.toThrow(/Choose the list that starts it/)
    await expect(call('createAutomation', { ...welcome, name: 'Worse', flow: [{ id: 's1', kind: 'wait', amount: 0, unit: 'days' }] })).rejects.toThrow()
    expect(db.data.automations).toHaveLength(1)
  })

  it('finds one by name, changes only what it is given, and keeps the rest', async () => {
    const a = await call('updateAutomation', { id: 'welcome', name: 'Welcome new agencies', onceForEachPerson: false })
    expect(a).toMatchObject({ name: 'Welcome new agencies', onceForEachPerson: false })
    expect(a.flow).toHaveLength(3)
    expect(a.trigger).toEqual({ kind: 'added_to_list', listId: 900 })
  })

  it('switches it on and off, and will not switch on one that has a problem', async () => {
    expect((await call('setAutomationEnabled', { id: 'welcome new agencies', enabled: true })).switchedOn).toBe(true)
    expect((await call('setAutomationEnabled', { id: 'welcome new agencies', enabled: false })).switchedOn).toBe(false)

    // The list it adds to is deleted afterwards.
    db.mutate((d) => {
      d.lists = d.lists.filter((l) => Number(l.id) !== 901)
    })
    const a = await call('getAutomation', { id: 'welcome new agencies' })
    expect(a.problem).toBeTruthy()
    await expect(call('setAutomationEnabled', { id: 'welcome new agencies', enabled: true })).rejects.toThrow()
    expect(db.data.automations![0].enabled).toBe(false)
  })

  it('runs one for a list, by name, even while it is switched off', async () => {
    const made = await call('createAutomation', { name: 'Tell me', trigger: { kind: 'manual' }, flow: [{ id: 's1', kind: 'notify_team', message: 'Hello {{ contact.email }}' }] })
    const out = await call('runAutomation', { id: made.id, list: 'agencies' })
    expect(out).toMatchObject({ queued: 2, leftOut: 0 })
    expect(db.data.automation_jobs).toHaveLength(2)
    await expect(call('runAutomation', { id: made.id, email: 'nobody@nowhere.test' })).rejects.toThrow(/isn't a contact/)
  })

  it('tells outside apps and the copilot which tools change things, and which only look', () => {
    const asks = (name: string) => needsApproval(name, 'auto-safe')
    for (const name of ['getAutomations', 'getAutomation', 'getAutomationOptions']) expect(asks(name)).toBe(false)
    // Making one is free (it is off); changing it, switching it on and running it are not.
    expect(asks('createAutomation')).toBe(false)
    for (const name of ['updateAutomation', 'setAutomationEnabled', 'runAutomation']) expect(asks(name)).toBe(true)
    for (const name of ['getAutomations', 'getAutomation', 'getAutomationOptions', 'createAutomation', 'updateAutomation', 'setAutomationEnabled', 'runAutomation']) {
      expect(PUBLIC_TOOLS.map((t) => t.name)).toContain(name)
    }
  })

  it('gives the model a schema it can read, with every kind of step in it', () => {
    const json = JSON.stringify(z.toJSONSchema(z.object(getTool('createAutomation')!.input), { unrepresentable: 'any', io: 'input' }))
    for (const kind of ['send_email', 'find_prospects', 'create_sequence', 'branch', 'switch', 'parallel', 'for_each', 'schedule']) expect(json).toContain(kind)
  })
})
