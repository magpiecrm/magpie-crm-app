// Automations: when something happens (a trigger), check a few conditions,
// then do a list of actions for the person it happened to. Shared by the
// server (server/automations/) and the pages (routes/sales/automations/).

export const TRIGGER_KINDS = [
  'form_submitted',
  'survey_completed',
  'sequence_reply',
  'proposal_viewed',
  'proposal_accepted',
  'contact_added',
  'added_to_list',
  'manual',
  'schedule',
] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

export const SCHEDULE_EVERY = ['hour', 'day', 'weekday', 'week'] as const
export type ScheduleEvery = (typeof SCHEDULE_EVERY)[number]

export type AutomationTrigger =
  /** `formId` null: any form. */
  | { kind: 'form_submitted'; formId: string | null }
  | { kind: 'survey_completed'; surveyId: string | null }
  /** A first reply to a sequence email; one asking not to be emailed again never runs anything. */
  | { kind: 'sequence_reply'; sequenceId: string | null }
  | { kind: 'proposal_viewed' }
  | { kind: 'proposal_accepted' }
  /** A new contact, however they came: by hand, an import, a form, a survey, the API or prospect search. */
  | { kind: 'contact_added' }
  | { kind: 'added_to_list'; listId: number }
  /** Only when someone presses Run. */
  | { kind: 'manual' }
  /**
   * At a time, where `timeZone` is: every hour (at `minute`), every day, every
   * weekday, or every week on `weekday` (0 Sunday). With a list, it runs for
   * each person on it; without, once, for nobody.
   */
  | { kind: 'schedule'; every: ScheduleEvery; weekday: number; hour: number; minute: number; timeZone: string; listId: number | null }

export const CONDITION_OPS = ['is', 'is_not', 'contains', 'is_empty', 'is_not_empty'] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]

export type AutomationCondition =
  | { kind: 'in_list'; listId: number }
  | { kind: 'not_in_list'; listId: number }
  /**
   * A value: a built-in field (first_name, last_name, job_title, company,
   * country, status), `custom.<key>`, an earlier step's `steps.<id>.<output>`
   * (`steps.<id>.outcome` is done or skipped), or `trigger.what`.
   */
  | { kind: 'field'; key: string; op: ConditionOp; value: string }

export const WAIT_UNITS = ['minutes', 'hours', 'days'] as const
export type WaitUnit = (typeof WAIT_UNITS)[number]

export const ACTION_KINDS = [
  'wait',
  'add_to_list',
  'remove_from_list',
  'enroll_sequence',
  'send_email',
  'create_task',
  'create_deal',
  'move_deal',
  'update_field',
  'notify_team',
  'webhook',
  'find_prospects',
  'create_sequence',
] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

export type AutomationAction =
  | { kind: 'wait'; amount: number; unit: WaitUnit }
  | { kind: 'add_to_list'; listId: number }
  | { kind: 'remove_from_list'; listId: number }
  /** `sequenceId` is a sequence's id, or `step:<id>`: the one that earlier Create a sequence step made this run. */
  | { kind: 'enroll_sequence'; sequenceId: string }
  /** A template, or a short message written here (`body`, plain text) when there's no template. */
  | { kind: 'send_email'; senderId: number | null; subject: string; templateId: string | null; body: string }
  /** Due this many days after the run, or with no due date. */
  | { kind: 'create_task'; body: string; dueInDays: number | null }
  /** `value` in pence. Not made when they already have an open deal in that pipeline. */
  | { kind: 'create_deal'; name: string; pipelineId: string | null; stageId: string | null; value: number | null }
  /** The trigger's deal (a proposal's), else their newest open deal in the pipeline. */
  | { kind: 'move_deal'; pipelineId: string; stageId: string }
  /** A built-in name field or `custom.<key>`. */
  | { kind: 'update_field'; key: string; value: string }
  | { kind: 'notify_team'; message: string }
  /** POSTs the run as JSON to a public https address. */
  | { kind: 'webhook'; url: string }
  /**
   * A people search, from a persona's criteria or titles here, saving who it
   * finds (with a found email) to a list: what's added there can start
   * another automation. Runs one at a time across the workspace.
   */
  | {
      kind: 'find_prospects'
      personaId: string | null
      titles: string[]
      country: string
      keyword: string
      count: number
      listId: number
      /** Left out: saves to `listId`. A name, even an empty one still being typed: each run makes a new list of this name (numbered if it's taken) and saves there. */
      newListName?: string
    }
  /**
   * Makes a new sequence each run, a draft, its emails written by the AI from a persona and
   * what's being offered. People can be added to it (an Add to a sequence step can pick it),
   * but nothing sends until someone starts it.
   */
  | { kind: 'create_sequence'; name: string; personaId: string | null; brief: string; senderId: number | null; emails: number }

/** An action as a step of a flow. */
export type ActionStep = AutomationAction & { id: string }

/** Where a For each gets its people: who's on a list when it runs, or who an earlier Find prospects step saved. */
export type ForEachSource = { kind: 'list'; listId: number } | { kind: 'step'; stepId: string }

export interface SwitchCase {
  id: string
  /** Matched against the switch's value, ignoring case and spaces around it. */
  value: string
  steps: FlowStep[]
}

export interface ParallelPath {
  id: string
  label: string
  steps: FlowStep[]
}

/**
 * A flow is steps from the top down. Branches nest flows inside a step and
 * rejoin below it, so the whole is a graph with no loops back: If/else and
 * Switch take one of their paths; Parallel takes all of them and waits for
 * every one before carrying on; For each runs its steps once for each
 * person, side by side, and waits for them all.
 */
export type FlowStep =
  | ActionStep
  | { id: string; kind: 'branch'; match: 'all' | 'any'; conditions: AutomationCondition[]; yes: FlowStep[]; no: FlowStep[] }
  | { id: string; kind: 'switch'; on: string; cases: SwitchCase[]; otherwise: FlowStep[] }
  | { id: string; kind: 'parallel'; paths: ParallelPath[] }
  | { id: string; kind: 'for_each'; source: ForEachSource; steps: FlowStep[] }

export const LOGIC_KINDS = ['branch', 'switch', 'parallel', 'for_each'] as const
export type LogicKind = (typeof LOGIC_KINDS)[number]
export type StepKind = ActionKind | LogicKind
export type LogicStep = Extract<FlowStep, { kind: LogicKind }>

export const isLogic = (s: FlowStep): s is LogicStep => (LOGIC_KINDS as readonly string[]).includes(s.kind)

export interface Automation {
  id: string
  name: string
  enabled: boolean
  trigger: AutomationTrigger
  /** All must hold, checked when the run starts. */
  conditions: AutomationCondition[]
  flow: FlowStep[]
  /** Runs at most once for each person (by email), however often the trigger happens. */
  once_per_contact: boolean
  created_at: string
  updated_at: string
  /** Who made it: tasks and deals it makes are theirs while they're a user. */
  created_by: string | null
  /** A schedule's next time (ISO); null when switched off or not a schedule. */
  next_run_at?: string | null
  /** Who it has run for, for `once_per_contact`. Lower-case emails; a deleted contact is taken off. */
  ran_for?: string[]
  runs?: number
  last_run_at?: string | null
}

/** What happened, and to whom. */
export interface AutomationEvent {
  kind: TriggerKind
  /** Null for a schedule or a run with nobody, or an anonymous survey. */
  contact_email: string | null
  form_id?: string
  survey_id?: string
  sequence_id?: string
  deal_id?: string
  list_id?: number
  /** For the run log, e.g. `Submitted "Newsletter"`. */
  label: string
}

/** What a step did, for later steps: its outcome and what it made (a deal's id, a webhook's answer…). */
export type StepOutput = { outcome: StepOutcome } & Record<string, unknown>

/** Where a thread is: which list of steps (see flow.ts listKey) and which step in it. */
export interface Frame {
  list: string
  index: number
}

/**
 * One line of a run going through its flow, waiting to start or carry on.
 * A run starts as one; Parallel and For each split it into several that
 * meet again at a join. Taken off the queue before it moves, so a restart
 * never does a step twice.
 */
export interface AutomationJob {
  id: string
  automation_id: string
  run_id: string
  stack: Frame[]
  /** At this depth with its list done, the thread ends: at its join, or (0) the run's end. */
  base: number
  join_id: string | null
  /** Who this thread is for: the run's person, or one For each person. */
  contact_email: string | null
  /** Inside a For each: what its steps did for this person, apart from the rest. */
  locals?: Record<string, StepOutput> | null
  due_at: string
  /** Automations already in the chain of runs that led here, so none can set itself off again. */
  chain: string[]
  /** Prospect searches go one at a time in a lane of their own, so they never hold the rest up. */
  lane?: 'slow'
  /** Started by someone pressing Run: goes ahead even while the automation is switched off. */
  by_hand?: true
  /** Their contact was deleted while this waited: it does nothing more, only ends. */
  erased?: true
}

/** A run under way: its flow as it was when it started (editing doesn't change it), what its steps did, and its joins. */
export interface AutomationRunState {
  automation_id: string
  event: AutomationEvent
  flow: FlowStep[]
  conditions: AutomationCondition[]
  outputs: Record<string, StepOutput>
  joins: Record<string, { remaining: number; resume: Omit<AutomationJob, 'id' | 'due_at'> }>
}

export type StepOutcome = 'done' | 'skipped' | 'failed'
export type RunStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'skipped' | 'stopped'

export interface AutomationRunStep {
  /** The step's id in the flow; absent for the run's own lines (conditions, stopped). */
  step_id?: string
  action: StepKind | 'conditions' | 'wait'
  outcome: StepOutcome
  detail: string
  at: string
  /** Inside a For each, who it was for. */
  contact?: string
}

export interface AutomationRun {
  id: string
  automation_id: string
  contact_email: string | null
  trigger: string
  started_at: string
  finished_at: string | null
  status: RunStatus
  /** When a waiting run carries on. */
  resumes_at?: string | null
  steps: AutomationRunStep[]
  /** Lines left out of `steps` past MAX_RUN_STEPS. */
  more_steps?: number
}

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  form_submitted: 'A form is submitted',
  survey_completed: 'A survey is completed',
  sequence_reply: 'Someone replies to a sequence',
  proposal_viewed: 'A proposal is opened',
  proposal_accepted: 'A proposal is accepted',
  contact_added: 'A contact is added',
  added_to_list: 'Someone is added to a list',
  manual: 'Run by hand',
  schedule: 'On a schedule',
}

export const ACTION_LABELS: Record<ActionKind, string> = {
  wait: 'Wait',
  add_to_list: 'Add to a list',
  remove_from_list: 'Take off a list',
  enroll_sequence: 'Add to a sequence',
  send_email: 'Send an email',
  create_task: 'Create a task',
  create_deal: 'Create a deal',
  move_deal: 'Move their deal',
  update_field: 'Set a field',
  notify_team: 'Notify the team',
  webhook: 'Send to a webhook',
  find_prospects: 'Find prospects',
  create_sequence: 'Create a sequence',
}

/** Actions that do something to a person, and so do nothing in a run for nobody. */
export const NEEDS_CONTACT: ReadonlySet<ActionKind> = new Set(['add_to_list', 'remove_from_list', 'enroll_sequence', 'send_email', 'update_field', 'move_deal'])

export const BUILTIN_FIELDS = [
  { key: 'first_name', label: 'First name' },
  { key: 'last_name', label: 'Last name' },
  { key: 'job_title', label: 'Job title' },
  { key: 'company', label: 'Company' },
] as const
/** Read-only ones conditions can look at too. */
export const CONDITION_ONLY_FIELDS = [
  { key: 'country', label: 'Country' },
  { key: 'status', label: 'Status' },
] as const

/** The emails a Create a sequence step writes: its first, and follow-ups. */
export const NEW_SEQUENCE_EMAILS = { min: 2, max: 5 } as const
export const MAX_PROSPECTS_PER_RUN = 50
/** Steps in a whole flow, branches' included. */
export const MAX_STEPS = 100
/** Branches inside branches, at most this deep. */
export const MAX_DEPTH = 6
export const MAX_PATHS = 5
export const MAX_CASES = 10
/** People one For each goes through at most. */
export const MAX_FOR_EACH = 500
/** Lines one run keeps in its log; past this it counts them. */
export const MAX_RUN_STEPS = 500
export const MAX_CONDITIONS = 10
/** Longest wait: about three months. */
export const MAX_WAIT_MINUTES = 90 * 24 * 60

export const waitMinutes = (a: { amount: number; unit: WaitUnit }) => a.amount * (a.unit === 'days' ? 1440 : a.unit === 'hours' ? 60 : 1)

/** A new automation's trigger of a kind, with its options at their usual values. */
export function defaultTrigger(kind: TriggerKind, timeZone = 'UTC'): AutomationTrigger {
  switch (kind) {
    case 'form_submitted':
      return { kind, formId: null }
    case 'survey_completed':
      return { kind, surveyId: null }
    case 'sequence_reply':
      return { kind, sequenceId: null }
    case 'added_to_list':
      return { kind, listId: 0 }
    case 'schedule':
      return { kind, every: 'weekday', weekday: 1, hour: 9, minute: 0, timeZone, listId: null }
    default:
      return { kind } as AutomationTrigger
  }
}

export function defaultAction(kind: ActionKind): AutomationAction {
  switch (kind) {
    case 'wait':
      return { kind, amount: 1, unit: 'days' }
    case 'add_to_list':
    case 'remove_from_list':
      return { kind, listId: 0 }
    case 'enroll_sequence':
      return { kind, sequenceId: '' }
    case 'send_email':
      return { kind, senderId: null, subject: '', templateId: null, body: '' }
    case 'create_task':
      return { kind, body: '', dueInDays: 1 }
    case 'create_deal':
      return { kind, name: '{{ contact.company }}', pipelineId: null, stageId: null, value: null }
    case 'move_deal':
      return { kind, pipelineId: '', stageId: '' }
    case 'update_field':
      return { kind, key: 'job_title', value: '' }
    case 'notify_team':
      return { kind, message: '' }
    case 'webhook':
      return { kind, url: '' }
    case 'find_prospects':
      return { kind, personaId: null, titles: [], country: '', keyword: '', count: 25, listId: 0 }
    case 'create_sequence':
      return { kind, name: 'Outreach {{ trigger.date }}', personaId: null, brief: '', senderId: null, emails: 3 }
  }
}

export const LOGIC_LABELS: Record<LogicKind, string> = {
  branch: 'If / else',
  switch: 'Switch',
  parallel: 'Parallel paths',
  for_each: 'For each person',
}

export const STEP_LABELS: Record<StepKind, string> = { ...ACTION_LABELS, ...LOGIC_LABELS }

/** What each kind of step gives later steps, besides its outcome (done or skipped). */
export const STEP_OUTPUTS: Partial<Record<ActionKind, Array<{ key: string; label: string }>>> = {
  enroll_sequence: [{ key: 'sequence', label: 'Sequence name' }],
  send_email: [{ key: 'subject', label: 'Subject sent' }],
  create_task: [{ key: 'task', label: 'Task text' }],
  create_deal: [
    { key: 'deal_name', label: 'Deal name' },
    { key: 'deal_id', label: 'Deal id' },
  ],
  move_deal: [
    { key: 'deal_name', label: 'Deal name' },
    { key: 'stage', label: 'Stage' },
  ],
  update_field: [{ key: 'value', label: 'Value set' }],
  webhook: [
    { key: 'status', label: 'Answer status' },
    { key: 'body', label: 'Answer (add .name for a JSON field)' },
  ],
  create_sequence: [{ key: 'sequence', label: 'Sequence name' }],
  find_prospects: [
    { key: 'list_name', label: 'List name' },
    { key: 'found', label: 'People found' },
    { key: 'saved', label: 'People saved' },
  ],
}

/** A short id for a new step, unique within its flow. */
export const newStepId = () => Math.random().toString(36).slice(2, 8)

export function defaultStep(kind: StepKind): FlowStep {
  const id = newStepId()
  switch (kind) {
    case 'branch':
      return { id, kind, match: 'all', conditions: [{ kind: 'field', key: 'job_title', op: 'contains', value: '' }], yes: [], no: [] }
    case 'switch':
      return { id, kind, on: 'country', cases: [{ id: newStepId(), value: '', steps: [] }], otherwise: [] }
    case 'parallel':
      return {
        id,
        kind,
        paths: [
          { id: newStepId(), label: 'Path 1', steps: [] },
          { id: newStepId(), label: 'Path 2', steps: [] },
        ],
      }
    case 'for_each':
      return { id, kind, source: { kind: 'list', listId: 0 }, steps: [] }
    default:
      return { ...defaultAction(kind), id }
  }
}
