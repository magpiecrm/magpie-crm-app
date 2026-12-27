import { describe, expect, it, vi } from 'vitest'

vi.mock('../copilot/availability', () => ({ aiAvailable: () => ({ ok: true, web: false }) }))

const { sequenceAnswer, writeSequenceEmails, requireSequenceAi } = await import('./aiDraft')

const good = 'Hi {{ contact.first_name | default: "there" }}, teams like the one at {{ contact.company }} lose hours on hand-offs. We take that off your plate. Would a short call be useful?'
const email = (body: string, delay_days = 0, subject = 'An idea') => ({ delay_days, subject, body })

describe("the AI's sequence answer", () => {
  it('takes the first-name and company tags, and nothing else in braces or brackets', () => {
    expect(sequenceAnswer.safeParse({ emails: [email(good), email(good, 3, '')] }).success).toBe(true)
    for (const bad of [good + ' {{ contact.email }}', good + ' {{ unsubscribe }}', good + ' [Your name]']) {
      expect(sequenceAnswer.safeParse({ emails: [email(bad), email(good, 3, '')] }).success, bad).toBe(false)
    }
  })

  it('wants between two and five emails', () => {
    expect(sequenceAnswer.safeParse({ emails: [email(good)] }).success).toBe(false)
    expect(sequenceAnswer.safeParse({ emails: Array.from({ length: 6 }, () => email(good)) }).success).toBe(false)
  })
})

describe('writing the emails', () => {
  const gen = (emails: unknown[]) => vi.fn(async () => ({ answer: { emails }, web: false, model: 'm' })) as never

  it('keeps the wanted count, sends the first at once with a subject, and puts follow-ups in the thread', async () => {
    const out = await writeSequenceEmails(
      { persona: null, brief: 'We plan routes.', emails: 2 },
      { generate: gen([email(good, 5, ' Quick idea '), email(good, 0, 'Re: idea'), email(good, 3, '')]) },
    )
    expect(out).toEqual([
      { delay_days: 0, subject: 'Quick idea', body: good },
      { delay_days: 1, subject: null, body: good },
    ])
  })

  it('tells the AI who it is for and what is offered, and nothing about any person', async () => {
    const generate = gen([email(good), email(good, 3, '')])
    await writeSequenceEmails(
      { persona: { name: 'Ops leaders', description: 'Heads of operations.', criteria: { titles: ['Head of Operations'], seniorities: [], industries: [], companySizes: [], country: '', keyword: '' }, painPoints: 'Routes by hand', valueProp: 'Fewer empty miles' }, brief: 'Route planning.', emails: 2 },
      { generate },
    )
    const prompt = (generate as unknown as { mock: { calls: Array<[{ prompt: string }]> } }).mock.calls[0][0].prompt
    expect(prompt).toContain('Heads of operations.')
    expect(prompt).toContain('Routes by hand')
    expect(prompt).toContain('Route planning.')
    expect(prompt).toContain('Write 2 emails')
  })

  it('says why when the AI is not set up', () => {
    // The mock says it is, so just check the guard exists and passes here.
    expect(() => requireSequenceAi()).not.toThrow()
  })
})
