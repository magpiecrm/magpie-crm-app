// Automations: making, changing and running them, for the server functions.
// What sets them off is in events.ts, what runs them in engine.ts.

import { randomUUID } from 'crypto'
import { db } from '../db'
import { aiAvailable } from '../copilot/availability'
import { queueAutomationFor, triggerMatches } from './events'
import { nextScheduledRun } from './schedule'
import { webhookUrlProblem } from './webhook'
import { isTimeZone } from '../sequences/schedule'
import { allSteps, flowProblem, numbering, stepName, walk } from '../../features/automations/flow'
import {
  BUILTIN_FIELDS,
  CONDITION_ONLY_FIELDS,
  MAX_PROSPECTS_PER_RUN,
  MAX_WAIT_MINUTES,
  NEW_SEQUENCE_EMAILS,
  TRIGGER_LABELS,
  waitMinutes,
  type Automation,
  type AutomationCondition,
  type FlowStep,
  type AutomationRun,
  type AutomationTrigger,
} from '../../features/automations/types'

export { triggerMatches }

export interface AutomationInput {
  name: string
  trigger: AutomationTrigger
  conditions: AutomationCondition[]
  flow: FlowStep[]
  once_per_contact: boolean
}

export interface AutomationSummary {
  id: string
  name: string
  enabled: boolean
  trigger: AutomationTrigger
  /** Every step's kind, top down, branches' included. */
  steps: FlowStep['kind'][]
  runs: number
  last_run_at: string | null
  next_run_at: string | null
  /** Runs in the last 30 days that stopped on a failure. */
  failed: number
  waiting: number
}

const now = () => new Date()
const listExists = (id: number) => db.data.lists.some((l) => Number(l.id) === Number(id))

/** What's wrong with an automation as given (a list, form or sequence that isn't there, an action missing what it needs), or null. */
export function automationProblem(input: AutomationInput): string | null {
  if (!input.name.trim()) return 'Give the automation a name.'
  const t = input.trigger
  if (t.kind === 'added_to_list' && !listExists(t.listId)) return 'Choose the list that starts it.'
  if (t.kind === 'form_submitted' && t.formId && !db.getForm(t.formId)) return "That form doesn't exist any more."
  if (t.kind === 'survey_completed' && t.surveyId && !db.getSurvey(t.surveyId)) return "That survey doesn't exist any more."
  if (t.kind === 'sequence_reply' && t.sequenceId && !(db.data.sequences ?? []).some((s) => s.id === t.sequenceId)) return "That sequence doesn't exist any more."
  if (t.kind === 'schedule') {
    if (!isTimeZone(t.timeZone)) return `${t.timeZone} isn't a time zone.`
    if (t.listId !== null && !listExists(t.listId)) return 'Choose the list it runs for, or nobody.'
  }
  const conditionsProblem = conditionProblem(input.conditions)
  if (conditionsProblem) return conditionsProblem
  const shape = flowProblem(input.flow)
  if (shape) return shape
  const n = numbering(input.flow)
  let found: string | null = null
  walk(input.flow, (a) => {
    if (!found) found = stepProblem(a, stepName(a, n.get(a.id)))
  })
  return found
}

/** Whether a condition's or switch's value is one there is: a field, the trigger's, or an earlier step's (flowProblem checks those). */
function knownKey(key: string): boolean {
  return (
    [...BUILTIN_FIELDS, ...CONDITION_ONLY_FIELDS].some((f) => f.key === key) ||
    (key.startsWith('custom.') && db.getContactFields().some((f) => `custom.${f.key}` === key)) ||
    /^steps\.[a-z0-9]+\.[a-z0-9_.]+$/i.test(key) ||
    key === 'trigger.what' ||
    key === 'trigger.date'
  )
}

function conditionProblem(conditions: AutomationCondition[], where = 'A condition'): string | null {
  for (const c of conditions) {
    if ((c.kind === 'in_list' || c.kind === 'not_in_list') && !listExists(c.listId)) return `${where} needs a list.`
    if (c.kind === 'field' && !knownKey(c.key)) return `${where} looks at a field that no longer exists.`
  }
  return null
}

/** What's wrong with one step: a list, sequence or field that isn't there, or something it needs left out. */
function stepProblem(a: FlowStep, which: string): string | null {
    switch (a.kind) {
      case 'branch':
        return conditionProblem(a.conditions, which)
      case 'switch':
        if (!knownKey(a.on)) return `${which}: choose what it goes by.`
        break
      case 'for_each':
        if (a.source.kind === 'list' && !listExists(a.source.listId)) return `${which}: choose a list to go through.`
        break
      case 'parallel':
        break
      case 'wait':
        if (a.amount < 1 || waitMinutes(a) > MAX_WAIT_MINUTES) return `${which}: wait between 1 minute and 90 days.`
        break
      case 'add_to_list':
      case 'remove_from_list':
        if (!listExists(a.listId)) return `${which}: choose a list.`
        break
      case 'enroll_sequence':
        if (a.sequenceId.startsWith('step:')) break
        if (!(db.data.sequences ?? []).some((s) => s.id === a.sequenceId && s.status !== 'archived')) return `${which}: choose a sequence.`
        break
      case 'send_email':
        if (!a.subject.trim()) return `${which}: give it a subject.`
        if (a.templateId ? !db.getEmailTemplate(a.templateId) : !a.body.trim()) return `${which}: choose a template or write the email.`
        if (a.senderId !== null && !db.data.senders.some((s) => s.id === a.senderId)) return `${which}: choose who it's from.`
        break
      case 'create_task':
        if (!a.body.trim()) return `${which}: say what the task is.`
        break
      case 'create_deal':
        if (a.pipelineId && !(db.data.pipelines ?? []).some((p) => p.id === a.pipelineId)) return `${which}: choose a pipeline.`
        break
      case 'move_deal': {
        const p = (db.data.pipelines ?? []).find((x) => x.id === a.pipelineId)
        if (!p || !p.stages.some((s) => s.id === a.stageId)) return `${which}: choose the stage to move it to.`
        break
      }
      case 'update_field':
        if (!BUILTIN_FIELDS.some((f) => f.key === a.key) && !(a.key.startsWith('custom.') && db.getContactFields().some((f) => `custom.${f.key}` === a.key)))
          return `${which}: choose a field.`
        break
      case 'webhook': {
        const problem = webhookUrlProblem(a.url)
        if (problem) return `${which}: ${problem}.`
        break
      }
      case 'create_sequence': {
        if (!a.name.trim()) return `${which}: give the new sequence a name.`
        if (a.personaId ? !db.getPersona(a.personaId) : !a.brief.trim()) return `${which}: choose a persona, or say what you offer.`
        if (a.senderId !== null && !db.data.senders.some((s) => s.id === a.senderId)) return `${which}: choose who it's from.`
        if (a.emails < NEW_SEQUENCE_EMAILS.min || a.emails > NEW_SEQUENCE_EMAILS.max) return `${which}: write between ${NEW_SEQUENCE_EMAILS.min} and ${NEW_SEQUENCE_EMAILS.max} emails.`
        const ai = aiAvailable()
        if (!ai.ok) return `${which}: writing a sequence needs AI. ${ai.reason}`
        break
      }
      case 'find_prospects':
        if (a.newListName !== undefined ? !a.newListName.trim() : !listExists(a.listId)) return `${which}: ${a.newListName !== undefined ? 'name the new list' : 'choose the list to save them to'}.`
        if (a.personaId ? !db.getPersona(a.personaId) : !a.titles.some((x) => x.trim()) && !a.keyword.trim()) return `${which}: choose a persona, or give job titles.`
        if (a.count < 1 || a.count > MAX_PROSPECTS_PER_RUN) return `${which}: find between 1 and ${MAX_PROSPECTS_PER_RUN} people a run.`
        break
    }
  return null
}

function nextRun(a: Pick<Automation, 'enabled' | 'trigger'>): string | null {
  return a.enabled && a.trigger.kind === 'schedule' ? nextScheduledRun(a.trigger, now()).toISOString() : null
}

function find(id: string): Automation {
  const a = (db.data.automations ?? []).find((x) => x.id === id)
  if (!a) throw new Error('Automation not found')
  return a
}

/** Runs still to start or carry on: stopped, with a line in their log saying why. */
function stopWaiting(id: string, why: string) {
  const at = now().toISOString()
  const jobs = db.data.automation_jobs ?? []
  const stopping = new Set(jobs.filter((j) => j.automation_id === id).map((j) => j.run_id))
  db.data.automation_jobs = jobs.filter((j) => j.automation_id !== id)
  for (const runId of stopping) delete db.data.automation_states?.[runId]
  for (const r of db.data.automation_runs ?? []) {
    if (!stopping.has(r.id) || r.finished_at) continue
    r.steps.push({ action: 'conditions', outcome: 'skipped', detail: why, at })
    r.status = 'stopped'
    r.finished_at = at
    r.resumes_at = null
  }
}

export const automations = {
  list(): AutomationSummary[] {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const runs = db.data.automation_runs ?? []
    const jobs = db.data.automation_jobs ?? []
    return (db.data.automations ?? [])
      .map((a) => ({
        id: a.id,
        name: a.name,
        enabled: a.enabled,
        trigger: a.trigger,
        steps: allSteps(a.flow).map((x) => x.kind),
        runs: a.runs ?? 0,
        last_run_at: a.last_run_at ?? null,
        next_run_at: a.next_run_at ?? null,
        failed: runs.filter((r) => r.automation_id === a.id && r.status === 'failed' && r.started_at >= since).length,
        waiting: new Set(jobs.filter((j) => j.automation_id === a.id).map((j) => j.run_id)).size,
      }))
      .sort((x, y) => Number(y.enabled) - Number(x.enabled) || x.name.localeCompare(y.name))
  },

  get(id: string): { automation: Omit<Automation, 'ran_for'>; ranFor: number; waiting: number } {
    const { ran_for, ...a } = find(id)
    return { automation: a, ranFor: ran_for?.length ?? 0, waiting: new Set((db.data.automation_jobs ?? []).filter((j) => j.automation_id === id).map((j) => j.run_id)).size }
  },

  runs(id: string, limit = 100): AutomationRun[] {
    return (db.data.automation_runs ?? []).filter((r) => r.automation_id === id).slice(-limit).reverse()
  },

  create(input: AutomationInput, actor: string | null): Automation {
    const problem = automationProblem(input)
    if (problem) throw new Error(problem)
    const at = now().toISOString()
    // Off to begin with: it's switched on once it's been looked over.
    const a: Automation = { id: randomUUID(), name: input.name.trim(), enabled: false, trigger: input.trigger, conditions: input.conditions, flow: input.flow, once_per_contact: input.once_per_contact, created_at: at, updated_at: at, created_by: actor, next_run_at: null, ran_for: [], runs: 0, last_run_at: null }
    db.mutate((data) => (data.automations ??= []).push(a))
    return a
  },

  update(id: string, input: AutomationInput): Automation {
    const problem = automationProblem(input)
    if (problem) throw new Error(problem)
    const a = find(id)
    return db.mutate(() => {
      // A new trigger is a new start: who it ran for before doesn't hold it back.
      if (JSON.stringify(a.trigger) !== JSON.stringify(input.trigger)) a.ran_for = []
      Object.assign(a, { name: input.name.trim(), trigger: input.trigger, conditions: input.conditions, flow: input.flow, once_per_contact: input.once_per_contact, updated_at: now().toISOString() })
      a.next_run_at = nextRun(a)
      return a
    })
  },

  setEnabled(id: string, enabled: boolean): Automation {
    const a = find(id)
    if (enabled) {
      const problem = automationProblem(a)
      if (problem) throw new Error(problem)
    }
    return db.mutate(() => {
      a.enabled = enabled
      a.updated_at = now().toISOString()
      a.next_run_at = nextRun(a)
      if (!enabled) stopWaiting(id, 'Stopped: the automation was switched off.')
      return a
    })
  },

  remove(id: string) {
    find(id)
    db.mutate((data) => {
      data.automations = (data.automations ?? []).filter((a) => a.id !== id)
      data.automation_jobs = (data.automation_jobs ?? []).filter((j) => j.automation_id !== id)
      for (const [runId, st] of Object.entries(data.automation_states ?? {})) if (st.automation_id === id) delete data.automation_states![runId]
      data.automation_runs = (data.automation_runs ?? []).filter((r) => r.automation_id !== id)
    })
  },

  duplicate(id: string, actor: string | null): Automation {
    const a = find(id)
    return automations.create({ name: `${a.name} (copy)`, trigger: structuredClone(a.trigger), conditions: structuredClone(a.conditions), flow: structuredClone(a.flow), once_per_contact: a.once_per_contact }, actor)
  },

  /**
   * Runs it now, whatever its trigger and whether or not it's switched on:
   * for everyone on a list, one contact, or once for nobody.
   */
  runNow(id: string, who: { listId?: number; email?: string }, actor: string | null): { queued: number; leftOut: number } {
    const a = find(id)
    const problem = automationProblem(a)
    if (problem) throw new Error(problem)
    let emails: Array<string | null>
    if (who.listId !== undefined) {
      if (!listExists(who.listId)) throw new Error("That list doesn't exist.")
      emails = db.data.list_contacts.filter((lc) => Number(lc.list_id) === Number(who.listId)).map((lc) => lc.contact_email)
      if (!emails.length) throw new Error('Nobody is on that list.')
      if (emails.length > 5000) throw new Error('Run it on at most 5,000 people at a time.')
    } else if (who.email) {
      const email = who.email.toLowerCase().trim()
      if (!db.getContact(email)) throw new Error(`${email} isn't a contact.`)
      emails = [email]
    } else emails = [null]
    const queued = queueAutomationFor(a, emails, `Run by ${actor ?? 'hand'}`, new Date(), { byHand: true })
    return { queued, leftOut: emails.length - queued }
  },
}

export { TRIGGER_LABELS }
