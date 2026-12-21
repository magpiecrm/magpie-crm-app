import { z } from 'zod'
import { CONDITION_OPS, MAX_CASES, MAX_CONDITIONS, MAX_PATHS, MAX_PROSPECTS_PER_RUN, MAX_STEPS, NEW_SEQUENCE_EMAILS, SCHEDULE_EVERY, WAIT_UNITS, type FlowStep } from '../../features/automations/types'

// What an automation may be saved as: shared by the pages' server functions and the copilot's tools.

export const id = z.string().trim().min(1).max(100)
export const listId = z.number().int().min(0)
export const text = (max: number) => z.string().max(max)

export const trigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('form_submitted'), formId: id.nullable() }),
  z.object({ kind: z.literal('survey_completed'), surveyId: id.nullable() }),
  z.object({ kind: z.literal('sequence_reply'), sequenceId: id.nullable() }),
  z.object({ kind: z.literal('proposal_viewed') }),
  z.object({ kind: z.literal('proposal_accepted') }),
  z.object({ kind: z.literal('contact_added') }),
  z.object({ kind: z.literal('added_to_list'), listId }),
  z.object({ kind: z.literal('manual') }),
  z.object({
    kind: z.literal('schedule'),
    every: z.enum(SCHEDULE_EVERY),
    weekday: z.number().int().min(0).max(6),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    timeZone: z.string().trim().min(1).max(64),
    listId: listId.nullable(),
  }),
])

export const condition = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('in_list'), listId }),
  z.object({ kind: z.literal('not_in_list'), listId }),
  z.object({ kind: z.literal('field'), key: z.string().trim().min(1).max(120), op: z.enum(CONDITION_OPS), value: text(500) }),
])

export const stepId = z.string().regex(/^[a-z0-9]{1,20}$/i)

export const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('wait'), amount: z.number().int().min(1).max(129_600), unit: z.enum(WAIT_UNITS) }),
  z.object({ kind: z.literal('add_to_list'), listId }),
  z.object({ kind: z.literal('remove_from_list'), listId }),
  z.object({ kind: z.literal('enroll_sequence'), sequenceId: z.string().max(100) }),
  z.object({ kind: z.literal('send_email'), senderId: z.number().int().nullable(), subject: text(300), templateId: id.nullable(), body: text(20_000) }),
  z.object({ kind: z.literal('create_task'), body: text(2000), dueInDays: z.number().int().min(0).max(365).nullable() }),
  z.object({ kind: z.literal('create_deal'), name: text(200), pipelineId: id.nullable(), stageId: id.nullable(), value: z.number().int().min(0).max(1e12).nullable() }),
  z.object({ kind: z.literal('move_deal'), pipelineId: z.string().max(100), stageId: z.string().max(100) }),
  z.object({ kind: z.literal('update_field'), key: z.string().trim().min(1).max(120), value: text(2000) }),
  z.object({ kind: z.literal('notify_team'), message: text(500) }),
  z.object({ kind: z.literal('webhook'), url: z.string().trim().max(2000) }),
  z.object({
    kind: z.literal('find_prospects'),
    personaId: id.nullable(),
    titles: z.array(z.string().trim().max(100)).max(10),
    country: text(100),
    keyword: text(200),
    count: z.number().int().min(1).max(MAX_PROSPECTS_PER_RUN),
    listId,
    newListName: text(120).optional(),
  }),
  z.object({
    kind: z.literal('create_sequence'),
    name: text(120),
    personaId: id.nullable(),
    brief: text(1500),
    senderId: z.number().int().nullable(),
    emails: z.number().int().min(NEW_SEQUENCE_EMAILS.min).max(NEW_SEQUENCE_EMAILS.max),
  }),
])

export const steps: z.ZodType<FlowStep[]> = z.lazy(() => z.array(flowStep).max(MAX_STEPS))

export const flowStep: z.ZodType<FlowStep> = z.lazy(() =>
  z.union([
    action.and(z.object({ id: stepId })),
    z.object({ id: stepId, kind: z.literal('branch'), match: z.enum(['all', 'any']), conditions: z.array(condition).min(1).max(MAX_CONDITIONS), yes: steps, no: steps }),
    z.object({
      id: stepId,
      kind: z.literal('switch'),
      on: z.string().trim().min(1).max(200),
      cases: z.array(z.object({ id: stepId, value: text(200), steps })).min(1).max(MAX_CASES),
      otherwise: steps,
    }),
    z.object({ id: stepId, kind: z.literal('parallel'), paths: z.array(z.object({ id: stepId, label: text(60), steps })).min(2).max(MAX_PATHS) }),
    z.object({
      id: stepId,
      kind: z.literal('for_each'),
      source: z.discriminatedUnion('kind', [z.object({ kind: z.literal('list'), listId }), z.object({ kind: z.literal('step'), stepId })]),
      steps,
    }),
  ]),
) as z.ZodType<FlowStep>

export const automationInput = z.object({
  name: z.string().trim().min(1, 'Give the automation a name.').max(120),
  trigger,
  conditions: z.array(condition).max(MAX_CONDITIONS),
  flow: steps,
  once_per_contact: z.boolean(),
})
