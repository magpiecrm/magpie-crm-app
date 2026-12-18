// Working with an automation's flow, the same on the server and in the
// editor: finding its lists of steps, which earlier steps a step can use the
// outputs of, and whether its shape holds together.

import {
  isLogic,
  MAX_CASES,
  MAX_DEPTH,
  MAX_PATHS,
  MAX_STEPS,
  STEP_LABELS,
  STEP_OUTPUTS,
  BUILTIN_FIELDS,
  CONDITION_ONLY_FIELDS,
  type AutomationCondition,
  type FlowStep,
  type LogicStep,
} from './types'

export const ROOT = 'root'

/** The lists of steps inside a branching step, each with its key (where a thread is) and a label. */
export function childLists(step: FlowStep): Array<{ key: string; label: string; steps: FlowStep[] }> {
  switch (step.kind) {
    case 'branch':
      return [
        { key: `${step.id}.yes`, label: 'Yes', steps: step.yes },
        { key: `${step.id}.no`, label: 'No', steps: step.no },
      ]
    case 'switch':
      return [
        ...step.cases.map((c) => ({ key: `${step.id}.case.${c.id}`, label: c.value.trim() ? `Is “${c.value.trim()}”` : 'A value', steps: c.steps })),
        { key: `${step.id}.otherwise`, label: 'Otherwise', steps: step.otherwise },
      ]
    case 'parallel':
      return step.paths.map((p) => ({ key: `${step.id}.path.${p.id}`, label: p.label || 'Path', steps: p.steps }))
    case 'for_each':
      return [{ key: `${step.id}.body`, label: 'For each person', steps: step.steps }]
    default:
      return []
  }
}

/** Every step, top down, with how deep in branches it is and whether it's inside a For each. */
export function walk(flow: FlowStep[], visit: (step: FlowStep, depth: number, inLoop: boolean) => void, depth = 0, inLoop = false) {
  for (const step of flow) {
    visit(step, depth, inLoop)
    for (const child of childLists(step)) walk(child.steps, visit, depth + 1, inLoop || step.kind === 'for_each')
  }
}

export function allSteps(flow: FlowStep[]): FlowStep[] {
  const out: FlowStep[] = []
  walk(flow, (s) => out.push(s))
  return out
}

/** Each list of steps by its key. */
export function listsOf(flow: FlowStep[]): Map<string, FlowStep[]> {
  const lists = new Map<string, FlowStep[]>([[ROOT, flow]])
  walk(flow, (s) => {
    for (const child of childLists(s)) lists.set(child.key, child.steps)
  })
  return lists
}

/** Steps numbered top down (1, 2, 3…), as the editor and the run log show them. */
export function numbering(flow: FlowStep[]): Map<string, number> {
  const n = new Map<string, number>()
  walk(flow, (s) => n.set(s.id, n.size + 1))
  return n
}

/** Steps nested inside one, all the way down. */
function inside(step: LogicStep): FlowStep[] {
  return childLists(step).flatMap((c) => allSteps(c.steps))
}

/**
 * The earlier steps a step can use what came of, in order: those before it
 * in its own list and in every list around it. A branch's steps count after
 * the branch (empty if their path wasn't taken), and parallel paths' after
 * their join; a For each's don't count after it, as they ran once for each
 * person. Null when the step isn't in the flow. `null` id: after the flow.
 */
export function availableAt(flow: FlowStep[], stepId: string | null): FlowStep[] | null {
  const visit = (list: FlowStep[], before: FlowStep[]): FlowStep[] | null => {
    let here = before
    for (const step of list) {
      if (step.id === stepId) return here
      if (isLogic(step)) {
        for (const child of childLists(step)) {
          const found = visit(child.steps, here)
          if (found) return found
        }
        here = [...here, step, ...(step.kind === 'for_each' ? [] : inside(step))]
      } else here = [...here, step]
    }
    return null
  }
  const found = visit(flow, [])
  return stepId === null ? (found ?? allSteps(flow)) : found
}

/** `{{ steps.<id>.<output> }}` in a text: the step ids it refers to. */
export const STEP_TOKEN = /\{\{\s*steps\.([a-z0-9]+)\.([a-z0-9_.]+)\s*\}\}/gi

export function stepRefsIn(text: string): string[] {
  return [...text.matchAll(STEP_TOKEN)].map((m) => m[1])
}

/** The texts a step fills tokens into. */
export function textsOf(step: FlowStep): string[] {
  switch (step.kind) {
    case 'send_email':
      return [step.subject, step.body]
    case 'create_task':
      return [step.body]
    case 'create_deal':
      return [step.name]
    case 'update_field':
      return [step.value]
    case 'notify_team':
      return [step.message]
    case 'find_prospects':
      return [step.newListName ?? '']
    case 'create_sequence':
      return [step.name, step.brief]
    default:
      return []
  }
}

/** Step ids a condition or switch value looks at (`steps.<id>.…`). */
const stepOfKey = (key: string) => /^steps\.([a-z0-9]+)\./i.exec(key)?.[1] ?? null

function conditionRefs(conditions: AutomationCondition[]): string[] {
  return conditions.flatMap((c) => (c.kind === 'field' && stepOfKey(c.key) ? [stepOfKey(c.key)!] : []))
}

/** What a step refers to of earlier steps, for checking they're there. */
function refsOf(step: FlowStep): string[] {
  const refs = textsOf(step).flatMap(stepRefsIn)
  if (step.kind === 'branch') refs.push(...conditionRefs(step.conditions))
  if (step.kind === 'switch' && stepOfKey(step.on)) refs.push(stepOfKey(step.on)!)
  if (step.kind === 'for_each' && step.source.kind === 'step') refs.push(step.source.stepId)
  if (step.kind === 'enroll_sequence' && step.sequenceId.startsWith('step:')) refs.push(step.sequenceId.slice('step:'.length))
  return refs
}

export const stepName = (step: FlowStep, n?: number) => `${n ? `Step ${n}` : 'A step'} (${STEP_LABELS[step.kind].toLowerCase()})`

/** What's wrong with the flow's shape (not whether its lists and sequences exist: the server checks those), or null. */
export function flowProblem(flow: FlowStep[]): string | null {
  const steps = allSteps(flow)
  if (!steps.length) return 'Add at least one step.'
  if (steps.length > MAX_STEPS) return `A flow can have at most ${MAX_STEPS} steps.`
  if (!steps.some((s) => !isLogic(s) && s.kind !== 'wait')) return 'Add a step that does something.'
  const ids = new Set<string>()
  for (const s of steps) {
    if (!/^[a-z0-9]{1,20}$/i.test(s.id) || ids.has(s.id)) return 'Two steps have the same id: reload the page and try again.'
    ids.add(s.id)
  }
  const n = numbering(flow)
  let problem: string | null = null
  walk(flow, (s, depth) => {
    if (problem) return
    const name = stepName(s, n.get(s.id))
    if (depth >= MAX_DEPTH) problem = `${name}: branches go at most ${MAX_DEPTH} deep.`
    else if (s.kind === 'branch' && !s.conditions.length) problem = `${name}: give it a condition.`
    else if (s.kind === 'switch' && (!s.cases.length || s.cases.length > MAX_CASES)) problem = `${name}: give it between 1 and ${MAX_CASES} cases.`
    else if (s.kind === 'switch' && s.cases.some((c) => !c.value.trim())) problem = `${name}: give each case a value.`
    else if (s.kind === 'parallel' && (s.paths.length < 2 || s.paths.length > MAX_PATHS)) problem = `${name}: give it between 2 and ${MAX_PATHS} paths.`
    if (problem) return
    const available = new Map((availableAt(flow, s.id) ?? []).map((x) => [x.id, x]))
    for (const ref of refsOf(s)) {
      const target = available.get(ref)
      if (!target) {
        problem = `${name} uses a step that doesn't come before it${ids.has(ref) ? ' on its path' : ' any more'}.`
        return
      }
      if (s.kind === 'for_each' && s.source.kind === 'step' && ref === s.source.stepId && target.kind !== 'find_prospects') {
        problem = `${name}: only a Find prospects step gives people to go through.`
        return
      }
      if (s.kind === 'enroll_sequence' && s.sequenceId === `step:${ref}` && target.kind !== 'create_sequence') {
        problem = `${name}: only a Create a sequence step makes a sequence to add them to.`
        return
      }
    }
  })
  return problem
}

export interface ValueOption {
  /** What's written in a text (`{{ steps.ab12.deal_name }}`), or a condition's key (`steps.ab12.deal_name`). */
  key: string
  label: string
  group: string
}

/**
 * What a step's conditions and texts can use: the person's fields, what set
 * the run off, and what earlier steps made. `customFields`: the workspace's
 * own (`custom.<key>`).
 */
export function valueOptions(flow: FlowStep[], stepId: string | null, customFields: Array<{ key: string; label: string }> = []): ValueOption[] {
  const n = numbering(flow)
  const person = [...BUILTIN_FIELDS, ...CONDITION_ONLY_FIELDS, ...customFields].map((f) => ({ key: f.key, label: f.label, group: 'Their details' }))
  const trigger = [
    { key: 'trigger.what', label: 'What happened', group: 'The trigger' },
    { key: 'trigger.date', label: 'Today’s date', group: 'The trigger' },
  ]
  const earlier = (availableAt(flow, stepId) ?? []).flatMap((s) => {
    const group = `${stepName(s, n.get(s.id))}`
    const outputs = isLogic(s) ? [] : (STEP_OUTPUTS[s.kind] ?? [])
    return [{ key: `steps.${s.id}.outcome`, label: 'Done or skipped', group }, ...outputs.map((o) => ({ key: `steps.${s.id}.${o.key}`, label: o.label, group }))]
  })
  return [...person, ...trigger, ...earlier]
}

/** A value as a token for a text: contact fields as merge tags, the rest as `{{ steps… }}`. */
export function tokenFor(key: string): string {
  if (key.startsWith('steps.') || key.startsWith('trigger.')) return `{{ ${key} }}`
  return `{{ contact.${key} }}`
}

/** A flow with every list of steps passed through `fn` (to insert, move or remove a step). */
export function mapLists(flow: FlowStep[], key: string, fn: (steps: FlowStep[]) => FlowStep[]): FlowStep[] {
  const mapStep = (s: FlowStep): FlowStep => {
    switch (s.kind) {
      case 'branch':
        return { ...s, yes: mapList(`${s.id}.yes`, s.yes), no: mapList(`${s.id}.no`, s.no) }
      case 'switch':
        return { ...s, cases: s.cases.map((c) => ({ ...c, steps: mapList(`${s.id}.case.${c.id}`, c.steps) })), otherwise: mapList(`${s.id}.otherwise`, s.otherwise) }
      case 'parallel':
        return { ...s, paths: s.paths.map((p) => ({ ...p, steps: mapList(`${s.id}.path.${p.id}`, p.steps) })) }
      case 'for_each':
        return { ...s, steps: mapList(`${s.id}.body`, s.steps) }
      default:
        return s
    }
  }
  const mapList = (k: string, steps: FlowStep[]): FlowStep[] => (k === key ? fn(steps) : steps).map(mapStep)
  return mapList(ROOT, flow)
}

/** The flow with one step replaced (found anywhere in it). */
export function replaceStep(flow: FlowStep[], next: FlowStep): FlowStep[] {
  const mapList = (steps: FlowStep[]): FlowStep[] =>
    steps.map((s) => {
      if (s.id === next.id) return next
      switch (s.kind) {
        case 'branch':
          return { ...s, yes: mapList(s.yes), no: mapList(s.no) }
        case 'switch':
          return { ...s, cases: s.cases.map((c) => ({ ...c, steps: mapList(c.steps) })), otherwise: mapList(s.otherwise) }
        case 'parallel':
          return { ...s, paths: s.paths.map((p) => ({ ...p, steps: mapList(p.steps) })) }
        case 'for_each':
          return { ...s, steps: mapList(s.steps) }
        default:
          return s
      }
    })
  return mapList(flow)
}

export function findStep(flow: FlowStep[], id: string): FlowStep | null {
  return allSteps(flow).find((s) => s.id === id) ?? null
}

/** Which list a step is in, and where. */
export function locate(flow: FlowStep[], id: string): { list: string; index: number } | null {
  for (const [list, steps] of listsOf(flow)) {
    const index = steps.findIndex((s) => s.id === id)
    if (index >= 0) return { list, index }
  }
  return null
}

/** Steps that act on a person but would run with nobody: outside any For each, in a run that has no person. */
export function personalStepsOutsideLoops(flow: FlowStep[], needsContact: (s: FlowStep) => boolean): FlowStep[] {
  const out: FlowStep[] = []
  walk(flow, (s, _depth, inLoop) => {
    if (!inLoop && needsContact(s)) out.push(s)
  })
  return out
}
