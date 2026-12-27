// What a step still needs before it can run, for the editor to say so on its card.
// Only what's plain from the step itself; the server's checks (a deleted list, a
// sender that's gone) still happen when it's saved or run.

import { isLogic, type FlowStep } from './types'

/** Everything plain that's missing from a step. */
export function stepGaps(step: FlowStep): string[] {
  if (isLogic(step)) {
    if (step.kind === 'branch') return step.conditions.length ? [] : ['Needs a condition']
    if (step.kind === 'switch') return step.cases.some((c) => !c.value.trim()) ? ['Needs a value for each path'] : []
    if (step.kind === 'for_each') return step.source.kind === 'list' && !step.source.listId ? ['Choose who to go through'] : []
    return []
  }
  switch (step.kind) {
    case 'add_to_list':
    case 'remove_from_list':
      return step.listId ? [] : ['Choose a list']
    case 'enroll_sequence':
      return step.sequenceId ? [] : ['Choose a sequence']
    case 'send_email':
      return [...(step.subject.trim() ? [] : ['Needs a subject']), ...(step.templateId || step.body.trim() ? [] : ['Needs a message'])]
    case 'create_task':
      return step.body.trim() ? [] : ['Needs the task']
    case 'create_deal':
      // No pipeline is "the first pipeline", which is a choice.
      return []
    case 'move_deal':
      return step.pipelineId && step.stageId ? [] : ['Choose a stage']
    case 'update_field':
      return step.value.trim() ? [] : ['Needs a value']
    case 'notify_team':
      return step.message.trim() ? [] : ['Needs a message']
    case 'webhook':
      return step.url.trim() ? [] : ['Needs a web address']
    case 'find_prospects':
      return step.newListName !== undefined ? (step.newListName.trim() ? [] : ['Name the new list']) : step.listId ? [] : ['Choose a list to save them to']
    case 'create_sequence':
      return [...(step.name.trim() ? [] : ['Needs a name']), ...(step.personaId || step.brief.trim() ? [] : ['Say who it’s for or what you offer'])]
    default:
      return []
  }
}

/** What's missing, in a few words for a card, or null when nothing is. */
export function stepGap(step: FlowStep): string | null {
  const g = stepGaps(step)
  return g.length === 0 ? null : g.length === 1 ? g[0] : `Needs setup · ${g.length} fields`
}
