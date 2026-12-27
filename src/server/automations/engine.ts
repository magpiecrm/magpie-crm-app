// Moves automation runs through their flows. A run is one or more threads
// (`automation_jobs`), each at a place in the flow (a stack of frames: which
// list of steps, which step). A thread does steps until it waits, splits or
// ends: If/else and Switch send it down one path, and it carries on below
// them; Parallel and For each split it into threads that meet at a join, and
// the last to arrive carries on below. What each step did is kept with the
// run (`automation_states`) for later steps, and written to its log.
//
// A thread is taken off the queue before it moves, so a restart part-way
// never does a step twice (it may leave one undone). A step that fails ends
// the whole run; one that doesn't apply to the person is skipped and the
// thread carries on. Two lanes, each one thread at a time: prospect searches
// take minutes, so a thread that reaches one carries on in the slow lane.

import { randomUUID } from 'crypto'
import { db } from '../db'
import { chainStore, kickAutomations, queueAutomationFor } from './events'
import { runAction, stepValue, type ActionContext } from './actions'
import { nextScheduledRun } from './schedule'
import { listsOf, numbering } from '../../features/automations/flow'
import { formatCustomValue } from '../../features/contacts/contactFields'
import {
  MAX_FOR_EACH,
  MAX_RUN_STEPS,
  NEEDS_CONTACT,
  STEP_LABELS,
  waitMinutes,
  type Automation,
  type AutomationCondition,
  type AutomationEvent,
  type AutomationJob,
  type AutomationRun,
  type AutomationRunState,
  type AutomationRunStep,
  type StepOutput,
} from '../../features/automations/types'

type Contact = (typeof db.data.contacts)[number]

const g = globalThis as any
/** A pass stops taking new threads after this long, so the minute's other jobs get their turn. */
const PASS_MS = 45_000
/** People a scheduled run over a list reaches at most, each time. */
export const MAX_SCHEDULED_PEOPLE = 5000

function contactField(contact: Contact | null, key: string): string {
  if (!contact) return ''
  if (key.startsWith('custom.')) return formatCustomValue(contact.custom?.[key.slice('custom.'.length)] as any) ?? ''
  const v = (contact as Record<string, unknown>)[key]
  return typeof v === 'string' ? v : ''
}

/** A condition's or switch's value: the person's field, or what the trigger or an earlier step gave. */
export function valueOf(key: string, contact: Contact | null, outputs: Record<string, StepOutput>, event: AutomationEvent): string {
  if (key.startsWith('steps.') || key.startsWith('trigger.')) return stepValue(key, { outputs, event })
  return contactField(contact, key)
}

const labelOf = (key: string) => {
  const m = /^steps\.[a-z0-9]+\.(.+)$/i.exec(key)
  const label = (m ? `Step's ${m[1]}` : key.replace(/^custom\.|^trigger\./, '')).replace(/_/g, ' ')
  return label[0].toUpperCase() + label.slice(1)
}

/** Why a condition doesn't hold, or null when it does. */
export function conditionMisses(
  c: AutomationCondition,
  contact: Contact | null,
  email: string | null,
  outputs: Record<string, StepOutput> = {},
  event: AutomationEvent = { kind: 'manual', contact_email: email, label: '' },
): string | null {
  const listName = (id: number) => db.data.lists.find((l) => Number(l.id) === Number(id))?.name ?? `list ${id}`
  const on = (id: number) => !!email && db.data.list_contacts.some((lc) => Number(lc.list_id) === Number(id) && lc.contact_email === email)
  switch (c.kind) {
    case 'in_list':
      return on(c.listId) ? null : `Not on "${listName(c.listId)}"`
    case 'not_in_list':
      return on(c.listId) ? `On "${listName(c.listId)}"` : null
    case 'field': {
      const fromRun = c.key.startsWith('steps.') || c.key.startsWith('trigger.')
      if (!contact && !fromRun) return 'Not a contact, so they have no fields'
      const value = valueOf(c.key, contact, outputs, event).trim()
      const want = c.value.trim().toLowerCase()
      const has = value.toLowerCase()
      const holds =
        c.op === 'is' ? has === want : c.op === 'is_not' ? has !== want : c.op === 'contains' ? has.includes(want) : c.op === 'is_empty' ? !value : !!value
      return holds ? null : `${labelOf(c.key)} is ${value ? `"${value.length > 80 ? `${value.slice(0, 80)}…` : value}"` : 'empty'}`
    }
  }
}

/** Whose name an automation's tasks and deals go under: who made it, while they're still a user. */
function actorFor(a: Automation): string | null {
  return a.created_by && db.data.users.some((u) => u.email === a.created_by) ? a.created_by : null
}

const runOf = (id: string) => (db.data.automation_runs ?? []).find((r) => r.id === id)
const stateOf = (id: string): AutomationRunState | undefined => db.data.automation_states?.[id]
const jobsOf = (runId: string) => (db.data.automation_jobs ?? []).filter((j) => j.run_id === runId)

/** A run that's gone from the log (trimmed while it waited) is made again, so what's left of it is still written down. */
function ensureRun(job: AutomationJob, st: AutomationRunState | undefined, now: Date): AutomationRun {
  let run = runOf(job.run_id)
  if (!run) {
    run = {
      id: job.run_id,
      automation_id: job.automation_id,
      contact_email: st?.event.contact_email ?? job.contact_email,
      trigger: st?.event.label ?? '',
      started_at: now.toISOString(),
      finished_at: null,
      status: 'running',
      steps: [],
    }
    ;(db.data.automation_runs ??= []).push(run)
  }
  return run
}

function logLine(run: AutomationRun, line: Omit<AutomationRunStep, 'at'>, at: Date) {
  if (run.steps.length >= MAX_RUN_STEPS) run.more_steps = (run.more_steps ?? 0) + 1
  else run.steps.push({ ...line, at: at.toISOString() })
}

/** Ends a run: every thread of it goes, and what it kept. Doesn't save. */
function endRun(run: AutomationRun, status: AutomationRun['status'], now: Date) {
  run.status = status
  run.finished_at = now.toISOString()
  run.resumes_at = null
  if (db.data.automation_states) delete db.data.automation_states[run.id]
  db.data.automation_jobs = (db.data.automation_jobs ?? []).filter((j) => j.run_id !== run.id)
}

/** Running while a thread is due, otherwise waiting until the first is. Doesn't save. */
function refreshStatus(run: AutomationRun, now: Date) {
  if (run.finished_at) return
  const jobs = jobsOf(run.id)
  if (!jobs.length) return
  const at = now.toISOString()
  const next = jobs.map((j) => j.due_at).sort()[0]
  run.status = next <= at ? 'running' : 'waiting'
  run.resumes_at = next <= at ? null : next
}

function enqueue(job: Omit<AutomationJob, 'id' | 'due_at'>, dueAt: string) {
  ;(db.data.automation_jobs ??= []).push({ ...structuredClone(job), id: randomUUID(), due_at: dueAt })
}

/** The part of a thread that carries over to the threads it splits into or carries on as. */
function threadOf(job: AutomationJob): Omit<AutomationJob, 'id' | 'due_at'> {
  const { id: _id, due_at: _due, ...rest } = job
  return { ...rest, lane: undefined }
}

/** A thread that reached the end of its part: at its join (the last there carries on), or the run's end. Doesn't save. */
function endThread(job: AutomationJob, st: AutomationRunState, run: AutomationRun, now: Date) {
  if (!job.join_id) {
    endRun(run, 'done', now)
    return
  }
  const join = st.joins[job.join_id]
  if (!join) return
  join.remaining--
  if (join.remaining <= 0) {
    delete st.joins[job.join_id]
    enqueue(join.resume, now.toISOString())
  }
}

const recentFailures = new Map<string, number>()
/** The team hears about an automation that stopped on a failure, at most once an hour for each. */
async function tellFailure(a: Automation, detail: string, now: Date) {
  const last = recentFailures.get(a.id) ?? 0
  if (now.getTime() - last < 60 * 60_000) return
  recentFailures.set(a.id, now.getTime())
  const { notify } = await import('../notify')
  notify('automation', `"${a.name}" stopped: ${detail}`, { url: `/sales/automations/${a.id}` })
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`

/** Moves one thread as far as it goes now: to a wait, a split, its end, or a prospect search (in the fast lane). */
export async function runJob(job: AutomationJob, lane: 'fast' | 'slow', clock: () => Date = () => new Date(), opts: { pollMs?: number } = {}) {
  const now = clock()
  const st = stateOf(job.run_id)
  const run = ensureRun(job, st, now)
  const a = (db.data.automations ?? []).find((x) => x.id === job.automation_id)
  if (!st || !a) {
    db.mutate(() => endRun(run, 'stopped', now))
    return
  }
  if (!a.enabled && !job.by_hand) {
    db.mutate(() => {
      logLine(run, { action: 'conditions', outcome: 'skipped', detail: 'The automation was switched off before this ran.' }, now)
      endRun(run, 'stopped', now)
    })
    return
  }
  if (job.erased) {
    db.mutate(() => {
      endThread(job, st, run, now)
      refreshStatus(run, now)
    })
    return
  }

  // The run's start: its conditions, checked for its person.
  if (run.status === 'queued') {
    const email = job.contact_email
    const contact = email ? db.getContact(email) : null
    const miss = st.conditions.map((c) => conditionMisses(c, contact, email, st.outputs, st.event)).find((m) => m !== null)
    db.mutate(() => {
      run.status = 'running'
      run.started_at = now.toISOString()
      a.runs = (a.runs ?? 0) + 1
      a.last_run_at = run.started_at
      if (miss) {
        logLine(run, { action: 'conditions', outcome: 'skipped', detail: miss }, now)
        endRun(run, 'skipped', now)
      }
    })
    if (miss) return
  }

  const lists = listsOf(st.flow)
  const n = numbering(st.flow)
  const who = job.contact_email !== run.contact_email && job.contact_email ? { contact: job.contact_email } : {}
  const outputs = () => ({ ...st.outputs, ...(job.locals ?? {}) })
  const record = (id: string, out: StepOutput) => {
    if (job.locals) job.locals[id] = out
    else st.outputs[id] = out
  }
  const contactNow = () => (job.contact_email ? db.getContact(job.contact_email) : null)
  const line = (stepId: string, l: Omit<AutomationRunStep, 'at' | 'step_id'>) => logLine(run, { step_id: stepId, ...who, ...l }, clock())
  /** The run was ended (by another thread failing, a switch-off or a deleted contact) while this one waited on something. */
  const gone = () => stateOf(job.run_id) !== st

  for (;;) {
    const frame = job.stack[job.stack.length - 1]
    const list = lists.get(frame.list) ?? []
    if (frame.index >= list.length) {
      if (job.stack.length <= job.base) {
        db.mutate(() => {
          endThread(job, st, run, clock())
          refreshStatus(run, clock())
        })
        if (jobsOf(run.id).some((j) => j.due_at <= clock().toISOString())) kickAutomations(0)
        return
      }
      job.stack.pop()
      job.stack[job.stack.length - 1].index++
      continue
    }
    const step = list[frame.index]
    const label = `${n.get(step.id) ?? '?'}. ${STEP_LABELS[step.kind]}`

    switch (step.kind) {
      case 'branch': {
        const contact = contactNow()
        const misses = step.conditions.map((c) => conditionMisses(c, contact, job.contact_email, outputs(), st.event))
        const yes = step.match === 'all' ? misses.every((m) => m === null) : misses.some((m) => m === null)
        db.mutate(() => {
          line(step.id, { action: 'branch', outcome: 'done', detail: yes ? 'Yes' : `No: ${misses.find((m) => m !== null)}` })
          record(step.id, { outcome: 'done', path: yes ? 'yes' : 'no' })
        })
        job.stack.push({ list: `${step.id}.${yes ? 'yes' : 'no'}`, index: 0 })
        continue
      }

      case 'switch': {
        const value = valueOf(step.on, contactNow(), outputs(), st.event).trim()
        const match = step.cases.find((c) => c.value.trim().toLowerCase() === value.toLowerCase())
        db.mutate(() => {
          line(step.id, { action: 'switch', outcome: 'done', detail: match ? `Is "${match.value.trim()}"` : `Otherwise (${value ? `"${value}"` : 'empty'})` })
          record(step.id, { outcome: 'done', value })
        })
        job.stack.push({ list: match ? `${step.id}.case.${match.id}` : `${step.id}.otherwise`, index: 0 })
        continue
      }

      case 'parallel':
      case 'for_each': {
        let people: string[] = []
        if (step.kind === 'for_each') {
          const raw =
            step.source.kind === 'list'
              ? db.data.list_contacts.filter((lc) => Number(lc.list_id) === Number((step.source as { listId: number }).listId)).map((lc) => lc.contact_email)
              : ((outputs()[step.source.stepId]?.people as string[] | undefined) ?? [])
          people = [...new Set(raw.map((e) => e.toLowerCase()))].slice(0, MAX_FOR_EACH)
          if (!people.length) {
            db.mutate(() => {
              line(step.id, { action: 'for_each', outcome: 'skipped', detail: 'Nobody to go through.' })
              record(step.id, { outcome: 'skipped', count: 0 })
            })
            frame.index++
            continue
          }
        }
        const at = clock().toISOString()
        db.mutate(() => {
          const joinId = randomUUID()
          const after = structuredClone(job.stack)
          after[after.length - 1].index++
          st.joins[joinId] = { remaining: step.kind === 'parallel' ? step.paths.length : people.length, resume: { ...threadOf(job), stack: after } }
          const base = job.stack.length + 1
          if (step.kind === 'parallel') {
            for (const p of step.paths) {
              enqueue({ ...threadOf(job), stack: [...job.stack, { list: `${step.id}.path.${p.id}`, index: 0 }], base, join_id: joinId }, at)
            }
            line(step.id, { action: 'parallel', outcome: 'done', detail: `Split into ${plural(step.paths.length, 'path')}` })
            record(step.id, { outcome: 'done' })
          } else {
            for (const email of people) {
              enqueue(
                { ...threadOf(job), stack: [...job.stack, { list: `${step.id}.body`, index: 0 }], base, join_id: joinId, contact_email: email, locals: { ...(job.locals ?? {}) } },
                at,
              )
            }
            line(step.id, { action: 'for_each', outcome: 'done', detail: `Going through ${plural(people.length, 'person', 'people')}` })
            record(step.id, { outcome: 'done', count: people.length })
          }
          refreshStatus(run, clock())
        })
        kickAutomations(0)
        return
      }

      case 'wait': {
        const due = new Date(clock().getTime() + waitMinutes(step) * 60_000).toISOString()
        db.mutate(() => {
          line(step.id, { action: 'wait', outcome: 'done', detail: `Waiting ${step.amount} ${step.amount === 1 ? step.unit.replace(/s$/, '') : step.unit}` })
          record(step.id, { outcome: 'done' })
          frame.index++
          enqueue(threadOf(job), due)
          refreshStatus(run, clock())
        })
        return
      }

      default: {
        if ((step.kind === 'find_prospects' || step.kind === 'create_sequence') && lane === 'fast') {
          db.mutate(() => enqueue({ ...threadOf(job), lane: 'slow' }, clock().toISOString()))
          kickAutomations(0)
          return
        }
        const contact = contactNow()
        let result: { outcome: AutomationRunStep['outcome']; detail: string; output?: Record<string, unknown> }
        if (NEEDS_CONTACT.has(step.kind) && !contact) {
          result = { outcome: 'skipped', detail: job.contact_email ? `${job.contact_email} isn't a contact.` : 'Nobody to do it for: this run has no contact.' }
        } else {
          const ctx: ActionContext = { automation: a, event: st.event, email: job.contact_email, contact, actor: actorFor(a), now: clock(), outputs: outputs(), pollMs: opts.pollMs }
          result = await chainStore
            .run([...job.chain, a.id], () => runAction(step, ctx))
            .catch((err: unknown) => ({ outcome: 'failed' as const, detail: (err as Error)?.message || 'Unknown error' }))
        }
        if (gone()) return
        const failed = result.outcome === 'failed'
        db.mutate(() => {
          line(step.id, { action: step.kind, outcome: result.outcome, detail: result.detail })
          record(step.id, { outcome: result.outcome, ...(result.output ?? {}) })
          if (failed) endRun(run, 'failed', clock())
        })
        if (failed) {
          await tellFailure(a, `${label}: ${result.detail}`, clock())
          return
        }
        frame.index++
      }
    }
  }
}

/**
 * Gives the server's other work a turn. A thread does its steps and saves the whole data file after each, all
 * without waiting on anything, so a long queue would otherwise hold every request off for the length of a pass.
 */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 2))

/** Takes the next due thread in a lane off the queue (saved), or null. */
function takeDue(lane: 'fast' | 'slow', now: Date): AutomationJob | null {
  const at = now.toISOString()
  const jobs = db.data.automation_jobs ?? []
  let best = -1
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i]
    if ((j.lane === 'slow') !== (lane === 'slow') || j.due_at > at) continue
    if (best < 0 || j.due_at < jobs[best].due_at) best = i
  }
  if (best < 0) return null
  const [job] = jobs.splice(best, 1)
  // Noted in the same save that takes it off the queue: a restart before it finishes leaves this line behind.
  ;(db.data.automation_inflight ??= []).push({ job_id: job.id, run_id: job.run_id, automation_id: job.automation_id })
  db.mutate(() => {})
  return job
}

const CUT_OFF = 'The server restarted while this run was working, so it stopped. The step it was on may or may not have finished: check, and run it again if you need to.'

/**
 * Ends the runs a restart cut off. A thread is taken off the queue before it moves, so one the server was
 * working on when it stopped is nowhere else: its run would show as running for good. Called once, as the
 * server starts doing automations' work again.
 */
export async function recoverCutOffRuns(clock: () => Date = () => new Date()): Promise<number> {
  const cut = db.data.automation_inflight ?? []
  if (!cut.length) return 0
  const now = clock()
  const ended = new Set<string>()
  db.mutate(() => {
    db.data.automation_inflight = []
    for (const c of cut) {
      const run = runOf(c.run_id)
      if (!run || run.finished_at) continue
      logLine(run, { action: 'conditions', outcome: 'failed', detail: CUT_OFF }, now)
      endRun(run, 'failed', now)
      ended.add(c.automation_id)
    }
  })
  for (const id of ended) {
    const a = (db.data.automations ?? []).find((x) => x.id === id)
    if (a) await tellFailure(a, 'a restart cut a run off, so it stopped. Its log says where.', now)
  }
  return ended.size
}

async function runLane(lane: 'fast' | 'slow', clock: () => Date) {
  const flag = lane === 'slow' ? '__automationSlowBusy' : '__automationFastBusy'
  if (g[flag]) return
  g[flag] = true
  try {
    const started = Date.now()
    for (;;) {
      if (lane === 'fast' && Date.now() - started > PASS_MS) break
      const job = takeDue(lane, clock())
      if (!job) break
      try {
        await runJob(job, lane, clock)
      } catch (err) {
        console.error(`[Automations] A run of ${job.automation_id} failed:`, err)
        const run = runOf(job.run_id)
        if (run && !run.finished_at) db.mutate(() => endRun(run, 'failed', clock()))
      } finally {
        db.mutate(() => {
          db.data.automation_inflight = (db.data.automation_inflight ?? []).filter((x) => x.job_id !== job.id)
        })
      }
      await breathe()
    }
  } finally {
    g[flag] = false
  }
}

/** Runs what's due in both lanes; the slow lane isn't waited for. */
export async function runAutomationJobs(clock: () => Date = () => new Date()) {
  // Before any lane takes a thread, so what's left in flight can only be from before this start.
  if (!g.__automationRecovered) {
    g.__automationRecovered = true
    await recoverCutOffRuns(clock)
  }
  if ((db.data.automation_jobs ?? []).some((j) => j.lane === 'slow')) {
    void runLane('slow', clock).catch((err) => console.error('[Automations] Prospect search lane failed:', err))
  }
  await runLane('fast', clock)
}

/** Scheduled automations whose time has come: queued for each person on their list, or once. */
export function runDueSchedules(now = new Date()): number {
  let queued = 0
  for (const a of db.data.automations ?? []) {
    if (!a.enabled || a.trigger.kind !== 'schedule' || !a.next_run_at || a.next_run_at > now.toISOString()) continue
    const t = a.trigger
    db.mutate(() => {
      a.next_run_at = nextScheduledRun(t, now).toISOString()
    })
    const label = 'On schedule'
    if (t.listId === null) {
      queued += queueAutomationFor(a, [null], label, now)
      continue
    }
    const emails = db.data.list_contacts.filter((lc) => Number(lc.list_id) === Number(t.listId)).map((lc) => lc.contact_email)
    queued += queueAutomationFor(a, emails.slice(0, MAX_SCHEDULED_PEOPLE), label, now)
  }
  return queued
}

/** Each minute, from the email scheduler. */
export async function automationsTick(now = new Date()) {
  runDueSchedules(now)
  await runAutomationJobs()
}
