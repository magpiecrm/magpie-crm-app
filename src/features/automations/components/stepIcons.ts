import { Bell, Clock, Columns2, GitBranch, Handshake, ListChecks, ListMinus, ListPlus, Mail, MoveRight, PencilLine, Repeat2, Route, Search, Split, Webhook, type LucideIcon } from 'lucide-react'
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
  branch: GitBranch,
  switch: Split,
  parallel: Columns2,
  for_each: Repeat2,
}

/** What each step does, in the picker. */
export const STEP_HINTS: Record<StepKind, string> = {
  branch: 'Go one way or another on a condition',
  switch: 'A path for each value, and one for the rest',
  parallel: 'Do several things at once, then carry on',
  for_each: 'Do steps for each person on a list or found',
  wait: 'Carry on after minutes, hours or days',
  add_to_list: 'Put them on a list',
  remove_from_list: 'Remove them from one of your lists',
  enroll_sequence: 'Start them on a sequence',
  send_email: 'From a template or written here',
  create_task: 'A to-do for your team',
  create_deal: 'Open a deal in a pipeline',
  move_deal: 'Move their deal to a stage',
  update_field: 'Set one of their fields',
  notify_team: 'In the bell and on phones',
  webhook: 'Send the run to Zapier, Make or your systems',
  find_prospects: 'Search for people and save them to a list',
}

/** The colour a kind of step wears (icon tile), by what it is: flow control, messages, lists and data, deals and tasks, outside systems. */
const FLOW = 'bg-violet-500/12 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300'
const MESSAGE = 'bg-sky-500/12 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300'
const DATA = 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
const WORK = 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300'
const OUTSIDE = 'bg-slate-500/12 text-slate-700 dark:bg-slate-400/15 dark:text-slate-300'

export const STEP_TINTS: Record<StepKind, string> = {
  branch: FLOW,
  switch: FLOW,
  parallel: FLOW,
  for_each: FLOW,
  wait: FLOW,
  send_email: MESSAGE,
  notify_team: MESSAGE,
  enroll_sequence: MESSAGE,
  add_to_list: DATA,
  remove_from_list: DATA,
  update_field: DATA,
  find_prospects: DATA,
  create_task: WORK,
  create_deal: WORK,
  move_deal: WORK,
  webhook: OUTSIDE,
}
