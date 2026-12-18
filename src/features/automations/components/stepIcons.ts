import { Bell, Clock, Columns2, GitBranch, Handshake, ListChecks, ListMinus, ListPlus, Mail, MoveRight, PencilLine, Repeat2, Route, Search, Sparkles, Split, Webhook, type LucideIcon } from 'lucide-react'
import type { StepKind } from '../types'

export const STEP_ICONS: Record<StepKind, LucideIcon> = {
  wait: Clock,
  add_to_list: ListPlus,
  remove_from_list: ListMinus,
  enroll_sequence: Route,
  send_email: Mail,
  create_task: ListChecks,
  create_deal: Handshake,
  move_deal: MoveRight,
  update_field: PencilLine,
  notify_team: Bell,
  webhook: Webhook,
  find_prospects: Search,
  create_sequence: Sparkles,
  branch: GitBranch,
  switch: Split,
  parallel: Columns2,
  for_each: Repeat2,
}

/** What each step does, in the picker. */
export const STEP_HINTS: Record<StepKind, string> = {
  branch: 'Take one path or the other',
  switch: 'A path for each value',
  parallel: 'Do several things at once',
  for_each: 'Run steps once per person',
  wait: 'Carry on after a delay',
  add_to_list: 'Put them on a list',
  remove_from_list: 'Remove them from a list',
  enroll_sequence: 'Start them on a sequence',
  send_email: 'Use a template or write one',
  create_task: 'A to-do for your team',
  create_deal: 'In a pipeline you choose',
  move_deal: 'To another stage',
  update_field: 'Set one of their fields',
  notify_team: 'In the bell and on phones',
  webhook: 'Call Zapier, Make or your API',
  find_prospects: 'Find people and save them',
  create_sequence: 'A new sequence, written by AI',
}

/** The colour a kind of step wears (icon tile), by what it is: flow control, messages, lists and data, deals and tasks, outside systems. */
const FLOW = 'bg-violet-500/12 text-violet-700 dark:bg-violet-400/25 dark:text-violet-200'
const MESSAGE = 'bg-sky-500/12 text-sky-700 dark:bg-sky-400/25 dark:text-sky-200'
const DATA = 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/25 dark:text-emerald-200'
const WORK = 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/25 dark:text-amber-200'
const OUTSIDE = 'bg-slate-500/12 text-slate-700 dark:bg-slate-400/25 dark:text-slate-200'

export const STEP_TINTS: Record<StepKind, string> = {
  branch: FLOW,
  switch: FLOW,
  parallel: FLOW,
  for_each: FLOW,
  wait: FLOW,
  send_email: MESSAGE,
  notify_team: MESSAGE,
  enroll_sequence: MESSAGE,
  create_sequence: MESSAGE,
  add_to_list: DATA,
  remove_from_list: DATA,
  update_field: DATA,
  find_prospects: DATA,
  create_task: WORK,
  create_deal: WORK,
  move_deal: WORK,
  webhook: OUTSIDE,
}
