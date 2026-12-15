import { Bell, Clock, Columns2, GitBranch, Handshake, ListChecks, ListMinus, ListPlus, Mail, MoveRight, PencilLine, Repeat, Repeat2, Search, Split, Webhook, type LucideIcon } from 'lucide-react'
import type { StepKind } from '../types'

export const STEP_ICONS: Record<StepKind, LucideIcon> = {
  wait: Clock,
  add_to_list: ListPlus,
  remove_from_list: ListMinus,
  enroll_sequence: Repeat,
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
  remove_from_list: 'Take them off a list',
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
