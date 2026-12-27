import { z } from 'zod'
import { defineTool } from '../types'
import { automationInput } from '../../automations/schema'

/**
 * Automations (server/automations/): when something happens, do things for
 * the person it happened to. Making one is free: it's saved switched off.
 * Switching it on, and running it, are what send email and spend credits, so
 * those ask first, as does changing one.
 */

/** An automation id, or its name matched the way a person would say it. */
async function resolveAutomationId(ref: string): Promise<string> {
  const { automations } = await import('../../automations')
  const all = automations.list()
  if (all.some((a) => a.id === ref)) return ref
  const q = ref.trim().toLowerCase()
  const exact = all.filter((a) => a.name.toLowerCase() === q)
  const hits = exact.length ? exact : all.filter((a) => a.name.toLowerCase().includes(q))
  if (hits.length === 1) return hits[0].id
  if (hits.length > 1) throw new Error(`More than one automation matches "${ref}": ${hits.map((a) => `"${a.name}" (${a.id})`).join(', ')}. Use the id.`)
  throw new Error(`No automation matches "${ref}". Call getAutomations for real ids.`)
}

/**
 * The editor words a problem for someone looking at it ("Choose a list"); the copilot has no screen, so a problem
 * about a missing choice says where the choices are.
 */
async function forModel<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/\b(choose|needs a list|give it a|say what|name the)\b|any more\./i.test(message)) {
      throw new Error(`${message} Look up the ids to use with getAutomationOptions and put them in the step; nothing was saved.`)
    }
    throw err
  }
}

const automationRef = z.string().describe('An automation id from getAutomations, or its name.')

const FLOW_GUIDE = `An automation is a trigger, optional conditions, and a flow of steps done top to bottom for the person it started for. Call getAutomationOptions first for real ids (lists, forms, surveys, sequences, pipelines, templates, senders, personas); never guess one.

Triggers (trigger.kind): contact_added; added_to_list {listId}; form_submitted {formId, or null for any}; survey_completed {surveyId or null}; sequence_reply {sequenceId or null}; proposal_viewed; proposal_accepted; manual (only when someone runs it); schedule {every: hour|day|weekday|week, weekday 0=Sunday (used by week), hour, minute, timeZone (IANA), listId: runs for each person on that list, or null to run once for nobody}.
Conditions (all must hold, else the run is skipped): {kind: in_list|not_in_list, listId} or {kind: field, key, op: is|is_not|contains|is_empty|is_not_empty, value}. A key is first_name, last_name, job_title, company, country, status, custom.<key>, or a step's output as steps.<stepId>.<output>.

Every step has a unique short "id" (letters and digits, e.g. s1, s2). Action steps (kind): wait {amount, unit: minutes|hours|days}; add_to_list {listId}; remove_from_list {listId}; enroll_sequence {sequenceId, or "step:<id>" of an earlier create_sequence step}; send_email {senderId or null, subject, templateId or null, body (plain text, blank lines between paragraphs)}; create_task {body, dueInDays or null}; create_deal {name, pipelineId, stageId, value or null}; move_deal {pipelineId, stageId}; update_field {key, value}; notify_team {message}; webhook {url}; find_prospects {personaId or null, titles [] , country "", keyword "", count 1-50, listId (0 when newListName is set), newListName: leave out to save into listId, or a name to make a new list each run}; create_sequence {name, personaId or null, brief, senderId or null, emails 2-5}: a draft sequence with emails written by the AI, never started by the automation.
Structure steps: branch {match: all|any, conditions [], yes: [steps], no: [steps]}; switch {on: a field key, cases: [{id, value, steps}], otherwise: [steps]}; parallel {paths: [{id, label, steps}]} (2 to 5); for_each {source: {kind: list, listId} or {kind: step, stepId} (the people a find_prospects step found), steps}.
Texts take merge tags: {{ contact.first_name | default: "there" }}, {{ contact.company }}, {{ trigger.date }} and an earlier step's output, {{ steps.<stepId>.<output> }} (find_prospects: list_name, found, saved; create_sequence: sequence; send_email: subject; create_deal: deal_name).

Limits worth knowing: on a hosted copy send_email skips people found by prospect search who haven't signed up or replied (cold email belongs in a sequence: create_sequence then enroll_sequence); find_prospects spends prospect credits each run, so schedule it no more often than daily; a create_sequence step needs a persona, or a brief saying what is offered.

Example: {"name":"Welcome","trigger":{"kind":"contact_added"},"conditions":[],"flow":[{"id":"s1","kind":"send_email","senderId":null,"templateId":null,"subject":"Welcome","body":"Hi {{ contact.first_name | default: \\"there\\" }},\\n\\nThanks for joining."},{"id":"s2","kind":"wait","amount":3,"unit":"days"},{"id":"s3","kind":"add_to_list","listId":4}],"onceForEachPerson":true}`

const onceForEachPerson = z.boolean().describe('true (the default): the automation runs once for each person, however often the trigger fires. false: every time.')

/** An automation as tools return it: what it does in words, whether it's ready to switch on, and how it has gone. */
async function describeOne(id: string) {
  const { automations, automationProblem } = await import('../../automations')
  const { automationOptions } = await import('../../automations/options')
  const { describeTrigger, describeStep, describeCondition } = await import('../../../features/automations/describe')
  const { automation: a, ranFor, waiting } = automations.get(id)
  const o = await automationOptions()
  return {
    id: a.id,
    name: a.name,
    switchedOn: a.enabled,
    // What would stop it being switched on, or null.
    problem: automationProblem(a),
    when: describeTrigger(a.trigger, o),
    onlyIf: a.conditions.map((c) => describeCondition(c, a.flow, o)),
    steps: a.flow.map((s) => describeStep(s, a.flow, o)),
    onceForEachPerson: a.once_per_contact,
    trigger: a.trigger,
    conditions: a.conditions,
    flow: a.flow,
    ranFor,
    waiting,
    runs: a.runs ?? 0,
    lastRunAt: a.last_run_at ?? null,
    nextRunAt: a.next_run_at ?? null,
    recentRuns: automations.runs(id, 5).map((r) => ({
      status: r.status,
      trigger: r.trigger,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      // Where it went wrong, when it did.
      problem: r.status === 'failed' ? (r.steps.filter((s) => s.outcome === 'failed').at(-1)?.detail ?? null) : null,
    })),
  }
}

export const automationTools = [
  defineTool({
    name: 'getAutomations',
    description: 'List automations: name, whether it is switched on, its trigger, the kinds of step it has, how many runs, the last and next run, and how many runs failed in the last 30 days.',
    input: {},
    target: 'server',
    readOnly: true,
    handler: async () => {
      const { automations } = await import('../../automations')
      return automations.list()
    },
  }),

  defineTool({
    name: 'getAutomation',
    description: 'One automation in words and as data: when it starts, its conditions and steps, anything that stops it being switched on, who it has run for, and its last five runs (with where a failed one stopped). Use it to explain an automation or find out why one failed.',
    input: { id: automationRef },
    target: 'server',
    readOnly: true,
    handler: async ({ id }) => describeOne(await resolveAutomationId(id)),
  }),

  defineTool({
    name: 'getAutomationOptions',
    description: 'The lists, forms, surveys, sequences, pipelines (with stages), email templates, senders, personas and custom contact fields an automation can refer to, with their ids. Call it before createAutomation or updateAutomation.',
    input: {},
    target: 'server',
    readOnly: true,
    handler: async () => {
      const { automationOptions } = await import('../../automations/options')
      return automationOptions()
    },
  }),

  defineTool({
    name: 'createAutomation',
    description: `Make an automation: "when this happens, do these things". It is saved switched OFF so nothing runs: tell the user what it does (the result says it in words, and any problem), and switch it on with setAutomationEnabled only when they agree.\n\n${FLOW_GUIDE}`,
    input: {
      name: automationInput.shape.name,
      trigger: automationInput.shape.trigger,
      conditions: automationInput.shape.conditions.optional().describe('Conditions that must all hold. Leave out for none.'),
      flow: automationInput.shape.flow,
      onceForEachPerson: onceForEachPerson.optional(),
    },
    target: 'server',
    handler: async ({ name, trigger, conditions, flow, onceForEachPerson: once }) => {
      const { automations } = await import('../../automations')
      const a = await forModel(() => automations.create({ name, trigger, conditions: conditions ?? [], flow, once_per_contact: once ?? true }, null))
      return describeOne(a.id)
    },
  }),

  defineTool({
    name: 'updateAutomation',
    description: `Change an automation: only what you give is changed (a flow replaces the whole flow, so start from getAutomation's). Changing one that is switched on changes what it does from now on, so ask first. Waiting runs carry on with the flow they started with.\n\n${FLOW_GUIDE}`,
    input: {
      id: automationRef,
      name: automationInput.shape.name.optional(),
      trigger: automationInput.shape.trigger.optional(),
      conditions: automationInput.shape.conditions.optional(),
      flow: automationInput.shape.flow.optional(),
      onceForEachPerson: onceForEachPerson.optional(),
    },
    target: 'server',
    destructive: true,
    handler: async ({ id, name, trigger, conditions, flow, onceForEachPerson: once }) => {
      const { automations } = await import('../../automations')
      const realId = await resolveAutomationId(id)
      const { automation: a } = automations.get(realId)
      await forModel(() =>
        automations.update(realId, {
          name: name ?? a.name,
          trigger: trigger ?? a.trigger,
          conditions: conditions ?? a.conditions,
          flow: flow ?? a.flow,
          once_per_contact: once ?? a.once_per_contact,
        }),
      )
      return describeOne(realId)
    },
  }),

  defineTool({
    name: 'setAutomationEnabled',
    description:
      'Switch an automation on or off. On: it starts doing its steps whenever its trigger happens, which can send email and use prospect credits, so confirm with the user first (createAutomation saved it off). It will not switch on while it has a problem: the result says what. Off: it stops, and runs waiting for a wait step to end are stopped.',
    input: { id: automationRef, enabled: z.boolean() },
    target: 'server',
    destructive: true,
    handler: async ({ id, enabled }) => {
      const { automations } = await import('../../automations')
      const realId = await resolveAutomationId(id)
      await forModel(() => automations.setEnabled(realId, enabled))
      return describeOne(realId)
    },
  }),

  defineTool({
    name: 'runAutomation',
    description:
      'Run an automation now, switched on or not: for everyone on a list (up to 5,000), for one contact by email, or once for nobody (give neither). It can send email and use prospect credits, so confirm with the user first. It runs within a minute: getAutomation then shows how it went.',
    input: {
      id: automationRef,
      list: z.union([z.number().int(), z.string()]).optional().describe('A list id or name: run it for each person on it.'),
      email: z.string().email().optional().describe("One contact's email address."),
    },
    target: 'server',
    destructive: true,
    handler: async ({ id, list, email }) => {
      const { automations } = await import('../../automations')
      const realId = await resolveAutomationId(id)
      let listId: number | undefined
      if (list !== undefined) {
        const { resolveListId } = await import('./shared')
        listId = await resolveListId(list)
      }
      const { queued, leftOut } = automations.runNow(realId, { listId, email }, null)
      return { queued, leftOut, note: leftOut ? `${leftOut} were left out: they have already been through it (once for each person) or can't be run for.` : 'Queued: it runs within a minute.' }
    },
  }),
]
