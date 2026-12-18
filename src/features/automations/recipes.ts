// Starting points on the Automations page: common jobs, filled in as far as
// they can be without knowing the workspace's own lists and sequences.

import type { AutomationInputData } from '../../server/functions/automations'
import { defaultTrigger, newStepId as id } from './types'

export interface Recipe {
  id: string
  title: string
  description: string
  draft: (timeZone: string) => AutomationInputData
}

export const RECIPES: Recipe[] = [
  {
    id: 'reply-to-deal',
    title: 'Replies become deals',
    description: 'When someone replies to a sequence, founders get a deal and a task to answer; everyone else a task.',
    draft: () => {
      const deal = id()
      return {
        name: 'Replies become deals',
        trigger: { kind: 'sequence_reply', sequenceId: null },
        conditions: [],
        flow: [
          {
            id: id(),
            kind: 'branch',
            match: 'any',
            conditions: [
              { kind: 'field', key: 'job_title', op: 'contains', value: 'founder' },
              { kind: 'field', key: 'job_title', op: 'contains', value: 'ceo' },
            ],
            yes: [
              { id: deal, kind: 'create_deal', name: '{{ contact.company }}', pipelineId: null, stageId: null, value: null },
              { id: id(), kind: 'create_task', body: 'Answer {{ contact.first_name }}: {{ steps.' + deal + '.deal_name }} is open', dueInDays: 0 },
            ],
            no: [{ id: id(), kind: 'create_task', body: 'Answer {{ contact.first_name }} at {{ contact.company }}', dueInDays: 1 }],
          },
        ],
        once_per_contact: true,
      }
    },
  },
  {
    id: 'form-follow-up',
    title: 'Follow up a form',
    description: 'When a form is submitted, tell the team, wait a day, then send a follow-up email.',
    draft: () => ({
      name: 'Follow up form sign-ups',
      trigger: { kind: 'form_submitted', formId: null },
      conditions: [],
      flow: [
        { id: id(), kind: 'notify_team', message: '{{ contact.email }} filled in a form' },
        { id: id(), kind: 'wait', amount: 1, unit: 'days' },
        {
          id: id(),
          kind: 'send_email',
          senderId: null,
          subject: 'Thanks, {{ contact.first_name | default: "there" }}',
          templateId: null,
          body: 'Hi {{ contact.first_name | default: "there" }},\n\nThanks for getting in touch. Is there anything I can help with?',
        },
      ],
      once_per_contact: true,
    }),
  },
  {
    id: 'proposal-won',
    title: 'Accepted proposals close the deal',
    description: 'When a proposal is accepted, move its deal to Won, and at the same time tell the team and set up onboarding.',
    draft: () => ({
      name: 'Accepted proposals close the deal',
      trigger: { kind: 'proposal_accepted' },
      conditions: [],
      flow: [
        { id: id(), kind: 'move_deal', pipelineId: '', stageId: '' },
        {
          id: id(),
          kind: 'parallel',
          paths: [
            { id: id(), label: 'Tell the team', steps: [{ id: id(), kind: 'notify_team', message: 'Proposal accepted by {{ contact.first_name }} at {{ contact.company }}' }] },
            { id: id(), label: 'Onboarding', steps: [{ id: id(), kind: 'create_task', body: 'Send {{ contact.company }} their onboarding details', dueInDays: 1 }] },
          ],
        },
      ],
      once_per_contact: false,
    }),
  },
  {
    id: 'weekly-prospects',
    title: 'New prospects every week',
    description: 'Every Monday morning, find new people for a persona, save them to a list, and add each one to a sequence.',
    draft: (timeZone) => {
      const find = id()
      return {
        name: 'New prospects every Monday',
        trigger: { ...defaultTrigger('schedule', timeZone), every: 'week', weekday: 1 } as AutomationInputData['trigger'],
        conditions: [],
        flow: [
          { id: find, kind: 'find_prospects', personaId: null, titles: [], country: '', keyword: '', count: 25, listId: 0 },
          { id: id(), kind: 'for_each', source: { kind: 'step', stepId: find }, steps: [{ id: id(), kind: 'enroll_sequence', sequenceId: '' }] },
          { id: id(), kind: 'notify_team', message: 'This week: {{ steps.' + find + '.saved }} new prospects added' },
        ],
        once_per_contact: false,
      }
    },
  },
  {
    id: 'find-and-write',
    title: 'Find people and write them a sequence',
    description: 'Every Monday, find new people for a persona into a new list, have the AI write a sequence for them, and add each one to it. The sequence is a draft: read it and start it yourself.',
    draft: (timeZone) => {
      const find = id()
      const seq = id()
      return {
        name: 'Find people and write them a sequence',
        trigger: { ...defaultTrigger('schedule', timeZone), every: 'week', weekday: 1 } as AutomationInputData['trigger'],
        conditions: [],
        flow: [
          { id: find, kind: 'find_prospects', personaId: null, titles: [], country: '', keyword: '', count: 25, listId: 0, newListName: 'Prospects {{ trigger.date }}' },
          { id: seq, kind: 'create_sequence', name: 'Outreach {{ trigger.date }}', personaId: null, brief: '', senderId: null, emails: 3 },
          { id: id(), kind: 'for_each', source: { kind: 'step', stepId: find }, steps: [{ id: id(), kind: 'enroll_sequence', sequenceId: `step:${seq}` }] },
          { id: id(), kind: 'notify_team', message: 'New sequence "{{ steps.' + seq + '.sequence }}" ready to read: {{ steps.' + find + '.saved }} people are on it' },
        ],
        once_per_contact: false,
      }
    },
  },
  {
    id: 'route-by-country',
    title: 'Route sign-ups by country',
    description: 'When someone is added to a list, put them in the sequence for their country, or a general one.',
    draft: () => ({
      name: 'Route sign-ups by country',
      trigger: { kind: 'added_to_list', listId: 0 },
      conditions: [],
      flow: [
        {
          id: id(),
          kind: 'switch',
          on: 'country',
          cases: [
            { id: id(), value: 'United Kingdom', steps: [{ id: id(), kind: 'enroll_sequence', sequenceId: '' }] },
            { id: id(), value: 'United States', steps: [{ id: id(), kind: 'enroll_sequence', sequenceId: '' }] },
          ],
          otherwise: [{ id: id(), kind: 'enroll_sequence', sequenceId: '' }],
        },
      ],
      once_per_contact: true,
    }),
  },
]
