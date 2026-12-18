// A persona made from a description in words ("heads of operations at UK
// logistics firms with 50 to 200 staff"), for an automation's Find prospects
// step. The AI turns the words into a people search's own filters (aiTargets.ts,
// companies first, then the people there), and the persona is saved so every
// run of the automation searches with the same filters: a search carries on
// from where the last one with these filters stopped, so the filters can't
// change between runs, and a run costs no AI. Nothing is searched here.
// The AI is given the description and nothing else.

import { z } from 'zod'
import { AiUnavailable, aiAvailable, generate, type GenerateOptions } from '../copilot/generate'
import type { PersonaCriteria } from '../../features/prospects/types'
import { recordUsage } from '../usage'
import { TARGET_RULES, criteriaOf, targetShape, whoOf } from './aiTargets'

export interface IcpPersona {
  name: string
  description: string
  criteria: PersonaCriteria
}

const SYSTEM = `You help a B2B salesperson turn a description of who they want to reach into a people search. They describe the buyers in their own words; you set the filters of a people search on LinkedIn data that would find them.

Rules:
- Stay with what they described. Where they name a kind of company, a role, a size or a place, use it; fill the rest only where it follows plainly from what they said.
- ${TARGET_RULES}
- name: a few words naming both, e.g. "Operations leaders at UK hauliers". Write "companies" and "people" to them, one short sentence each.
- Never name or describe an individual person, and never search for one.
- Answer by calling the suggestSearch tool.`

const ANSWER = {
  name: 'suggestSearch',
  description: 'Your answer: the people search that finds them, companies first.',
  input: { ...targetShape, name: z.string().trim().min(1).max(80) },
} satisfies GenerateOptions<any>['answer']

/** The answer's shape, for tests. */
export const icpAnswer = z.object(ANSWER.input)

export const ICP_MAX = 1000

/** Throws AiUnavailable, saying why, where a description can't be turned into a search here. */
export function requireIcpAi(): void {
  const ai = aiAvailable()
  if (!ai.ok) throw new AiUnavailable(ai.reason)
}

/** The persona for a description. Throws AiUnavailable (with why) or AiFailed. */
export async function personaFromWords(description: string, deps: { generate?: typeof generate; signal?: AbortSignal } = {}): Promise<IcpPersona> {
  requireIcpAi()
  const words = description.trim().slice(0, ICP_MAX)
  if (!words) throw new Error('Describe who you want to reach.')
  const { answer } = await (deps.generate ?? generate)({ system: SYSTEM, prompt: `Who they want to reach:\n${words}`, answer: ANSWER, signal: deps.signal })
  recordUsage({ searchSuggestions: 1 })
  return { name: answer.name, description: `${words}\n\n${whoOf(answer)}`.slice(0, 2000), criteria: criteriaOf(answer) }
}
