// A new sequence's emails, written by the AI for an automation's Create a
// sequence step: a first email and follow-ups, from a persona (who they're
// for) and a brief (what's being offered). They're templates for many people,
// so they use contact merge tags where they greet, never a person's details,
// and they go into a draft sequence that someone checks before it runs.
// The AI is given the persona's text and the brief and nothing else: no
// contact, no search result.

import { z } from 'zod'
import { AiUnavailable, aiAvailable, generate, type GenerateOptions } from '../copilot/generate'
import type { PersonaCriteria } from '../../features/prospects/types'

export interface SequenceWriteInput {
  persona: { name: string; description: string; criteria: PersonaCriteria; painPoints: string; valueProp: string } | null
  /** What's being offered, in the user's words. */
  brief: string
  /** Including the first email. */
  emails: number
}

export interface WrittenEmail {
  delay_days: number
  /** The first email's subject; null for a follow-up, which goes in the same thread. */
  subject: string | null
  body: string
}

const SYSTEM = `You write a short cold email sequence for a salesperson: a first email and follow-ups, sent to many people of one kind. You're given who they sell to (a persona: the kind of company and role, what those people struggle with, why they'd care) and a brief on what's being offered.

Write like one person to another:
- Each email is plain text, 50 to 120 words, in short paragraphs. The first has a subject line under 60 characters about what the offer would do for them, never clickbait. Follow-ups have no subject: they go in the same thread.
- The first email opens with what their situation means for someone in their job, then how the offer helps a business like theirs, and ends with one simple question. Each follow-up adds one new thought (a different benefit, a short example, a lighter question) and never says "just following up" or "bumping this".
- Only claim what the brief says the offer does. Never invent customers, numbers, results or names, and don't mention looking them up.
- You're writing for many people, so greet with {{ contact.first_name | default: "there" }} and, where it helps, mention {{ contact.company }}. Use no other merge tags, no [brackets] and no other placeholders. No sign-off, signature or unsubscribe line: they are added after your text.
- Wait times: the first email goes at once (0 days); follow-ups 2 to 5 days after the one before.
- Answer by calling the writeSequence tool.`

const TAGGED = /\{\{(?!\s*contact\.(?:first_name(?:\s*\|\s*default:\s*"[^"{}]*")?|company)\s*\}\})/
const body = z
  .string()
  .trim()
  .min(40)
  .max(1500)
  .refine((t) => !TAGGED.test(t) && !/\[[^\]]*\]/.test(t), 'Use only the {{ contact.first_name | default: "there" }} and {{ contact.company }} tags and no [brackets]: write everything else out.')

const ANSWER = {
  name: 'writeSequence',
  description: 'Your answer: the emails of the sequence, the first email first.',
  input: {
    emails: z
      .array(
        z.object({
          delay_days: z.number().int().min(0).max(14).describe('Days after the email before it; 0 for the first.'),
          subject: z.string().trim().max(120).describe('The subject line for the first email; an empty string for a follow-up.'),
          body,
        }),
      )
      .min(2)
      .max(5),
  },
} satisfies GenerateOptions<any>['answer']

/** The answer's shape, for tests. */
export const sequenceAnswer = z.object(ANSWER.input)

/** Throws AiUnavailable, saying why, where emails can't be written here. */
export function requireSequenceAi(): void {
  const ai = aiAvailable()
  if (!ai.ok) throw new AiUnavailable(ai.reason)
}

function promptOf(input: SequenceWriteInput): string {
  const p = input.persona
  const c = p?.criteria
  return [
    p ? `Who they sell to (persona "${p.name}"): ${p.description}` : null,
    c && (c.titles.length || c.industries.length)
      ? `Roles: ${c.titles.join(', ') || 'not given'}. Industries: ${c.industries.join(', ') || 'not given'}. Company sizes: ${c.companySizes.join(', ') || 'not given'}.`
      : null,
    p?.painPoints ? `What they struggle with: ${p.painPoints}` : null,
    p?.valueProp ? `Why they'd care: ${p.valueProp}` : null,
    input.brief.trim() ? `The brief, what's being offered:\n${input.brief.trim()}` : null,
    `Write ${input.emails} emails: the first and ${input.emails - 1} follow-up${input.emails === 2 ? '' : 's'}.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The emails for a new sequence. Throws AiUnavailable (with why) or AiFailed. */
export async function writeSequenceEmails(input: SequenceWriteInput, deps: { generate?: typeof generate; signal?: AbortSignal } = {}): Promise<WrittenEmail[]> {
  requireSequenceAi()
  const { answer } = await (deps.generate ?? generate)({ system: SYSTEM, prompt: promptOf(input), answer: ANSWER, signal: deps.signal })
  // No usage counter of its own: where the host runs the AI, managedAi.ts counts the call against the plan's AI budget.
  // The wanted count, the first at once with a subject, follow-ups in the thread.
  return answer.emails.slice(0, input.emails).map((e, i) => ({
    delay_days: i === 0 ? 0 : Math.max(1, e.delay_days),
    subject: i === 0 ? e.subject.trim() || 'A quick question' : null,
    body: e.body,
  }))
}
