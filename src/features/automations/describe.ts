// Automations in words, for the list, the run log and the editor's summary.

import type { automationOptions } from '../../server/automations/options'
import { ACTION_LABELS, STEP_LABELS, TRIGGER_LABELS, type AutomationAction, type AutomationCondition, type AutomationTrigger, type FlowStep, type RunStatus } from './types'
import { valueOptions } from './flow'

export type AutomationOptions = Awaited<ReturnType<typeof automationOptions>>

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')

export function describeTrigger(t: AutomationTrigger, o?: AutomationOptions): string {
  const name = <T extends { id: string | number; name: string }>(items: T[] | undefined, id: string | number | null) => items?.find((x) => String(x.id) === String(id))?.name
  switch (t.kind) {
    case 'form_submitted':
      return t.formId ? `“${name(o?.forms, t.formId) ?? 'A form'}” is submitted` : 'Any form is submitted'
    case 'survey_completed':
      return t.surveyId ? `“${name(o?.surveys, t.surveyId) ?? 'A survey'}” is completed` : 'Any survey is completed'
    case 'sequence_reply':
      return t.sequenceId ? `Someone replies to “${name(o?.sequences, t.sequenceId) ?? 'a sequence'}”` : 'Someone replies to any sequence'
    case 'added_to_list':
      return `Someone is added to “${name(o?.lists, t.listId) ?? 'a list'}”`
    case 'schedule': {
      const time = `${pad(t.hour)}:${pad(t.minute)}`
      const when =
        t.every === 'hour' ? `Every hour at :${pad(t.minute)}` : t.every === 'day' ? `Every day at ${time}` : t.every === 'weekday' ? `Weekdays at ${time}` : `${WEEKDAYS[t.weekday]}s at ${time}`
      return t.listId === null ? when : `${when}, for everyone on “${name(o?.lists, t.listId) ?? 'a list'}”`
    }
    default:
      return TRIGGER_LABELS[t.kind]
  }
}

export function describeAction(a: AutomationAction, o?: AutomationOptions): string {
  const list = (id: number) => o?.lists.find((l) => l.id === id)?.name ?? 'a list'
  switch (a.kind) {
    case 'wait':
      return `Wait ${a.amount} ${a.amount === 1 ? a.unit.replace(/s$/, '') : a.unit}`
    case 'add_to_list':
      return `Add to “${list(a.listId)}”`
    case 'remove_from_list':
      return `Take off “${list(a.listId)}”`
    case 'enroll_sequence':
      return a.sequenceId.startsWith('step:') ? 'Add to the sequence made above' : `Add to “${o?.sequences.find((s) => s.id === a.sequenceId)?.name ?? 'a sequence'}”`
    case 'send_email':
      return a.subject ? `Email “${a.subject}”` : 'Send an email'
    case 'create_task':
      return a.body ? `Task: ${a.body}` : 'Create a task'
    case 'create_deal':
      return `Deal in ${o?.pipelines.find((p) => p.id === a.pipelineId)?.name ?? 'the first pipeline'}`
    case 'move_deal': {
      const p = o?.pipelines.find((x) => x.id === a.pipelineId)
      return `Move deal to ${p?.stages.find((s) => s.id === a.stageId)?.name ?? 'a stage'}`
    }
    case 'update_field':
      return `Set ${a.key.replace(/^custom\./, '').replace(/_/g, ' ')}`
    case 'notify_team':
      return a.message ? `“${a.message}”` : 'Notify the team'
    case 'webhook': {
      try {
        return `Webhook to ${new URL(a.url).hostname}`
      } catch {
        return 'Send to a webhook'
      }
    }
    case 'find_prospects':
      return a.newListName !== undefined ? `Find ${a.count} prospects into a new list` : `Find ${a.count} prospects into “${list(a.listId)}”`
    case 'create_sequence':
      return a.personaId ? `A new sequence for ${o?.personas.find((x) => x.id === a.personaId)?.name ?? 'a persona'}, written by AI` : 'A new sequence, written by AI'
    default:
      return ACTION_LABELS[(a as AutomationAction).kind]
  }
}

export const RUN_STATUS: Record<RunStatus, { label: string; variant: 'default' | 'success' | 'warning' | 'error' | 'info' }> = {
  queued: { label: 'Queued', variant: 'default' },
  running: { label: 'Running', variant: 'info' },
  waiting: { label: 'Waiting', variant: 'info' },
  done: { label: 'Done', variant: 'success' },
  failed: { label: 'Failed', variant: 'error' },
  skipped: { label: 'Skipped', variant: 'default' },
  stopped: { label: 'Stopped', variant: 'warning' },
}

/** "5 Mar, 14:02". */
export const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const OPS: Record<string, string> = { is: 'is', is_not: "isn't", contains: 'contains', is_empty: 'is empty', is_not_empty: "isn't empty" }

/** A value's name for a sentence: "job title", "Step 2's deal name". */
export function valueLabel(key: string, flow: FlowStep[], o?: AutomationOptions): string {
  const opt = valueOptions(flow, null, o?.fields ?? []).find((v) => v.key === key)
  if (!opt) return key.replace(/^custom\./, '').replace(/_/g, ' ')
  return opt.group === 'Their details' || opt.group === 'The trigger' ? opt.label.toLowerCase() : `${opt.group.replace(/ \(.*\)$/, '')}: ${opt.label.toLowerCase()}`
}

export function describeCondition(c: AutomationCondition, flow: FlowStep[], o?: AutomationOptions): string {
  const list = (id: number) => o?.lists.find((l) => l.id === id)?.name ?? 'a list'
  if (c.kind === 'in_list') return `on “${list(c.listId)}”`
  if (c.kind === 'not_in_list') return `not on “${list(c.listId)}”`
  const v = c.op === 'is_empty' || c.op === 'is_not_empty' ? '' : ` “${c.value}”`
  return `${valueLabel(c.key, flow, o)} ${OPS[c.op]}${v}`
}

/** One line for a step's card. */
export function describeStep(step: FlowStep, flow: FlowStep[], o?: AutomationOptions): string {
  switch (step.kind) {
    case 'branch': {
      const [first, ...rest] = step.conditions
      if (!first) return 'If…'
      return `If ${describeCondition(first, flow, o)}${rest.length ? ` ${step.match === 'all' ? 'and' : 'or'} ${rest.length} more` : ''}`
    }
    case 'switch':
      return `By ${valueLabel(step.on, flow, o)}`
    case 'parallel':
      return `${step.paths.length} paths at the same time, then carry on`
    case 'for_each':
      return step.source.kind === 'list'
        ? `Each person on “${o?.lists.find((l) => l.id === (step.source as { listId: number }).listId)?.name ?? 'a list'}”`
        : 'Each person an earlier step saved'
    default:
      return readable(describeAction(step, o), flow, o)
  }
}

/** Tokens in a card's text as their names: `{{ contact.first_name }}` → [First name], `{{ steps.ab12.deal_name }}` → [Step 2: deal name]. */
export function readable(text: string, flow: FlowStep[], o?: AutomationOptions): string {
  const options = valueOptions(flow, null, o?.fields ?? [])
  return text
    .replace(/\{\{\s*contact\.([a-z0-9_.]+)\s*(?:\|[^{}]*)?\}\}/gi, (_all, key: string) => `[${options.find((v) => v.key === key)?.label ?? key.replace(/^custom\./, '')}]`)
    .replace(/\{\{\s*((?:steps\.[a-z0-9]+|trigger)\.[a-z0-9_.]+)\s*\}\}/gi, (_all, key: string) => {
      const v = options.find((x) => x.key === key)
      return v ? `[${v.group.replace(/ \(.*\)$/, '')}: ${v.label.toLowerCase()}]` : '[an earlier step]'
    })
}

export const stepLabel = (kind: FlowStep['kind'] | 'conditions' | 'wait') => (kind === 'conditions' ? 'Conditions' : STEP_LABELS[kind])
