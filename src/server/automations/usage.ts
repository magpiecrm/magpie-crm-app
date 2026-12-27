// What an automation points at, so a list or persona it uses isn't deleted
// from under it. Steps and triggers keep bare ids, so a deleted list (or one
// whose id a later list took) would leave an automation acting on the wrong
// people.

import { db } from '../db'
import { walk } from '../../features/automations/flow'
import type { Automation, AutomationCondition } from '../../features/automations/types'

const listsInConditions = (conditions: AutomationCondition[]): number[] =>
  conditions.flatMap((c) => (c.kind === 'in_list' || c.kind === 'not_in_list' ? [Number(c.listId)] : []))

/** Every list an automation's trigger, conditions and steps name. */
export function listsUsedBy(a: Pick<Automation, 'trigger' | 'conditions' | 'flow'>): number[] {
  const ids: number[] = []
  const t = a.trigger
  if (t.kind === 'added_to_list') ids.push(Number(t.listId))
  if (t.kind === 'schedule' && t.listId !== null) ids.push(Number(t.listId))
  ids.push(...listsInConditions(a.conditions))
  walk(a.flow, (s) => {
    switch (s.kind) {
      case 'branch':
        ids.push(...listsInConditions(s.conditions))
        break
      case 'for_each':
        if (s.source.kind === 'list') ids.push(Number(s.source.listId))
        break
      case 'add_to_list':
      case 'remove_from_list':
        ids.push(Number(s.listId))
        break
      case 'find_prospects':
        if (s.newListName === undefined) ids.push(Number(s.listId))
        break
    }
  })
  return ids
}

/** Every persona an automation's steps use. */
export function personasUsedBy(a: Pick<Automation, 'flow'>): string[] {
  const ids: string[] = []
  walk(a.flow, (s) => {
    if ((s.kind === 'find_prospects' || s.kind === 'create_sequence') && s.personaId) ids.push(s.personaId)
  })
  return ids
}

/** The automations (by name) that use this list. */
export function automationsUsingList(listId: number): string[] {
  return (db.data.automations ?? []).filter((a) => listsUsedBy(a).includes(Number(listId))).map((a) => a.name)
}

/** The automations (by name) that use this persona. */
export function automationsUsingPersona(personaId: string): string[] {
  return (db.data.automations ?? []).filter((a) => personasUsedBy(a).includes(personaId)).map((a) => a.name)
}
