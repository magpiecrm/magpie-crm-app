import { describe, expect, it, vi } from 'vitest'

vi.mock('../copilot/availability', () => ({ aiAvailable: () => ({ ok: true, web: false }) }))
vi.mock('../usage', () => ({ recordUsage: vi.fn() }))

const { personaFromWords, icpAnswer } = await import('./icpDraft')

const answer = {
  companies: 'UK logistics firms with their own fleets.',
  industries: ['Transportation, Logistics, Supply Chain and Storage'],
  companySizes: ['51-200'],
  country: 'United Kingdom',
  keyword: '',
  people: 'Their heads of operations choose the planning tools.',
  titles: ['Head of Operations'],
  seniorities: [],
  name: 'Operations leaders at UK hauliers',
}

describe('a persona from a description in words', () => {
  it("turns the AI's search into the persona's filters, and keeps the words with what it worked out", async () => {
    const generate = vi.fn(async () => ({ answer, web: false, model: 'm' })) as never
    const p = await personaFromWords('  Heads of operations at UK hauliers, 50 to 200 staff ', { generate })
    expect(p.name).toBe('Operations leaders at UK hauliers')
    expect(p.criteria.titles).toEqual(['Head of Operations'])
    expect(p.criteria.country).toBe('United Kingdom')
    expect(p.description).toContain('Heads of operations at UK hauliers, 50 to 200 staff')
    expect(p.description).toContain('UK logistics firms')
    const call = (generate as unknown as { mock: { calls: Array<[{ prompt: string }]> } }).mock.calls[0][0]
    expect(call.prompt).toContain('Heads of operations at UK hauliers')
  })

  it('refuses an empty description without asking the AI', async () => {
    const generate = vi.fn()
    await expect(personaFromWords('   ', { generate: generate as never })).rejects.toThrow('Describe who you want to reach.')
    expect(generate).not.toHaveBeenCalled()
  })

  it('has a name in its answer', () => {
    expect(icpAnswer.safeParse({ ...answer, name: '' }).success).toBe(false)
  })
})
