// What a step still needs before it can run, for the editor to say so on its card.
// Only what's plain from the step itself; the server's checks (a deleted list, a
// sender that's gone) still happen when it's saved or run.

import { isLogic, type FlowStep } from './types'

/** What's missing from a step, in a few words, or null when nothing plain is. */
export function stepGap(step: FlowStep): string | null {
  if (isLogic(step)) {
    if (step.kind === 'branch') return step.conditions.length ? null : 'Needs a condition'
    if (step.kind === 'switch') return step.cases.some((c) => !c.value.trim()) ? 'Needs a value for each path' : null
    if (step.kind === 'for_each') return step.source.kind === 'list' && !step.source.listId ? 'Choose who to go through' : null
    return null
  }
  switch (step.kind) {
    case 'add_to_list':
    case 'remove_from_list':
      return step.listId ? null : 'Choose a list'
    case 'enroll_sequence':
      return step.sequenceId ? null : 'Choose a sequence'
    case 'send_email':
      if (step.senderId === null) return 'Choose who it’s from'
      if (!step.subject.trim()) return 'Needs a subject'
      return step.templateId || step.body.trim() ? null : 'Needs a message'
    case 'create_task':
      return step.body.trim() ? null : 'Needs the task'
    case 'create_deal':
      return step.pipelineId ? null : 'Choose a pipeline'
    case 'move_deal':
      return step.pipelineId && step.stageId ? null : 'Choose a stage'
    case 'update_field':
      return step.value.trim() ? null : 'Needs a value'
    case 'notify_team':
      return step.message.trim() ? null : 'Needs a message'
    case 'webhook':
      return step.url.trim() ? null : 'Needs a web address'
    case 'find_prospects':
      return step.listId ? null : 'Choose a list to save them to'
    default:
      return null
  }
}
