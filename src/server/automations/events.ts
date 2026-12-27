// Something happened: which automations it starts. Each match becomes a run
// waiting in `automation_jobs`, which the engine (engine.ts) works through a
// moment later, so the request that set it off never waits on it and a
// restart loses nothing. Saved with the change that caused it.

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'crypto'
import { db } from '../db'
import { onContactChange, type ContactChange } from './hooks'
import type { Automation, AutomationEvent, AutomationJob, AutomationRun, AutomationTrigger } from '../../features/automations/types'
import { ROOT } from '../../features/automations/flow'

/**
 * The automations whose actions are running now, in the order they set each
 * other off. What an action does (adding someone to a list, say) can start
 * other automations, but never one already in the chain, and never past
 * MAX_CHAIN, so two automations can't keep setting each other off.
 */
export const chainStore = new AsyncLocalStorage<string[]>()
export const MAX_CHAIN = 4

const RUNS_KEPT = 2000
const RUN_DAYS = 90

export function triggerMatches(t: AutomationTrigger, e: AutomationEvent): boolean {
  if (t.kind !== e.kind) return false
  switch (t.kind) {
    case 'form_submitted':
      return !t.formId || t.formId === e.form_id
    case 'survey_completed':
      return !t.surveyId || t.surveyId === e.survey_id
    case 'sequence_reply':
      return !t.sequenceId || t.sequenceId === e.sequence_id
    case 'added_to_list':
      return t.listId === e.list_id
    default:
      return true
  }
}

/**
 * Keeps the run log to the newest RUNS_KEPT finished runs, none older than RUN_DAYS. A run still going is
 * never dropped, however many there are: it's the engine's only record of whether its conditions were
 * checked, and a big run's people are all queued before the first finishes.
 */
export function trimRuns(runs: AutomationRun[], now = new Date()): AutomationRun[] {
  const since = new Date(now.getTime() - RUN_DAYS * 86_400_000).toISOString()
  const kept = runs.filter((r) => r.finished_at === null || r.started_at >= since)
  let over = kept.filter((r) => r.finished_at !== null).length - RUNS_KEPT
  if (over <= 0) return kept
  return kept.filter((r) => r.finished_at === null || over-- <= 0)
}

/** How long the log was after the last trim, so a queue of runs still going isn't gone through again for each new one. */
let lengthAfterTrim = 0

let kickTimer: ReturnType<typeof setTimeout> | null = null
/** Runs the queue soon: a moment after the last thing that added to it, so a burst is one pass. */
export function kickAutomations(delayMs = 1500) {
  if (kickTimer) return
  kickTimer = setTimeout(() => {
    kickTimer = null
    import('./engine')
      .then(({ runAutomationJobs }) => runAutomationJobs())
      .catch((err) => console.error('[Automations] Run failed:', err))
  }, delayMs)
  kickTimer.unref?.()
}

/**
 * Puts a run of one automation in the queue for this event, unless it has
 * already run for this person and only runs once for each. Doesn't save.
 */
function queueRun(a: Automation, event: AutomationEvent, chain: string[], now: Date, byHand = false): boolean {
  const email = event.contact_email?.toLowerCase().trim() || null
  if (a.once_per_contact && email) {
    if (a.ran_for?.includes(email)) return false
    ;(a.ran_for ??= []).push(email)
  }
  const at = now.toISOString()
  const run: AutomationRun = { id: randomUUID(), automation_id: a.id, contact_email: email, trigger: event.label, started_at: at, finished_at: null, status: 'queued', steps: [] }
  // The flow as it is now: editing the automation later doesn't change this run.
  ;(db.data.automation_states ??= {})[run.id] = {
    automation_id: a.id,
    event: { ...event, contact_email: email },
    flow: structuredClone(a.flow),
    conditions: structuredClone(a.conditions),
    outputs: {},
    joins: {},
  }
  const job: AutomationJob = {
    id: randomUUID(),
    automation_id: a.id,
    run_id: run.id,
    stack: [{ list: ROOT, index: 0 }],
    base: 1,
    join_id: null,
    contact_email: email,
    due_at: at,
    chain,
    ...(byHand ? { by_hand: true as const } : {}),
  }
  const runs = (db.data.automation_runs ??= [])
  runs.push(run)
  // Trimmed now and then rather than on every run, so a big import doesn't copy the log each time.
  if (runs.length > Math.max(RUNS_KEPT, lengthAfterTrim) + 100 || runs[0].started_at < new Date(now.getTime() - RUN_DAYS * 86_400_000).toISOString()) {
    db.data.automation_runs = trimRuns(runs, now)
    lengthAfterTrim = db.data.automation_runs.length
  }
  ;(db.data.automation_jobs ??= []).push(job)
  return true
}

/** Starts every switched-on automation this event is the trigger of. Returns how many. */
export function emitAutomationEvent(event: AutomationEvent, now = new Date()): number {
  const chain = chainStore.getStore() ?? []
  if (chain.length >= MAX_CHAIN) return 0
  const matching = (db.data.automations ?? []).filter((a) => a.enabled && !chain.includes(a.id) && triggerMatches(a.trigger, event))
  if (!matching.length) return 0
  let queued = 0
  db.mutate(() => {
    for (const a of matching) if (queueRun(a, event, [...chain], now)) queued++
  })
  if (queued) kickAutomations()
  return queued
}

/**
 * Runs one automation now, for each of these people (or once for nobody),
 * whatever its trigger. Who it's already run for is left out when it runs
 * once for each. Returns how many runs were queued.
 */
export function queueAutomationFor(a: Automation, emails: Array<string | null>, label: string, now = new Date(), opts: { byHand?: boolean } = {}): number {
  let queued = 0
  db.mutate(() => {
    for (const email of emails) if (queueRun(a, { kind: a.trigger.kind, contact_email: email, label }, [], now, opts.byHand)) queued++
  })
  if (queued) kickAutomations(200)
  return queued
}

function listName(id: number) {
  return db.data.lists.find((l) => Number(l.id) === Number(id))?.name ?? `list ${id}`
}

function fromContactChange(change: ContactChange) {
  // Only worth working out a label when something listens for it.
  if (!(db.data.automations ?? []).some((a) => a.enabled && a.trigger.kind === change.kind)) return
  if (change.kind === 'contact_added') emitAutomationEvent({ kind: 'contact_added', contact_email: change.email, label: 'Added as a contact' })
  else emitAutomationEvent({ kind: 'added_to_list', contact_email: change.email, list_id: Number(change.listId), label: `Added to "${listName(change.listId)}"` })
}

/** Listens for contacts being added (db.ts tells hooks.ts). Once, when the server starts. */
export function listenForContactChanges() {
  onContactChange(fromContactChange)
}
