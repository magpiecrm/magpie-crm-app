import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const dir = mkdtempSync(join(tmpdir(), 'team-test-'))
process.env.DATABASE_PATH = join(dir, 'db.json')
process.env.PASSWORD_LOGIN = 'off'

const { db, hashPassword } = await import('./db')
const { inviteTeammate, removeFromHost, teamInvites } = await import('./team')

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  delete process.env.DATABASE_PATH
  delete process.env.PASSWORD_LOGIN
})

const LINK = 'https://app.host.test/login?org=org_1'

/** The host's team service: what it was asked, and what it answers. */
function fakeHost(over: { max?: number; available?: boolean; add?: { status: number; json: any }; remove?: number | Error } = {}) {
  const calls: string[] = []
  const host = async (method: string, path: string, body?: any) => {
    calls.push(`${method} ${path}${body ? ` ${body.email}` : ''}`)
    if (method === 'GET') return { status: 200, json: { available: over.available ?? true, max: over.max ?? 3 } }
    if (method === 'POST') return over.add ?? { status: 200, json: { link: LINK } }
    if (over.remove instanceof Error) throw over.remove
    return { status: over.remove ?? 204, json: null }
  }
  return { calls, host }
}

const emails = () => db.getUsers().map((u) => u.email)

beforeEach(() => {
  process.env.PASSWORD_LOGIN = 'off'
  for (const email of emails()) if (email !== 'owner@acme.test') db.deleteUser(email)
  if (!db.findUser('owner@acme.test')) db.addUser('owner@acme.test', hashPassword('irrelevant'))
})

describe('whether people can be invited here', () => {
  it('is what the host says, where it runs sign-in', async () => {
    expect(await teamInvites(fakeHost({ max: 10 }))).toEqual({ available: true, max: 10 })
    expect(await teamInvites(fakeHost({ available: false }))).toEqual({ available: false, max: 0 })
  })

  it('is no for a host with no team service, or one that fails', async () => {
    expect(await teamInvites({ host: async () => ({ status: 404, json: null }) })).toEqual({ available: false, max: 0 })
    expect(
      await teamInvites({
        host: async () => {
          throw new Error('down')
        },
      }),
    ).toEqual({ available: false, max: 0 })
  })

  it('never asks where people sign in with a password', async () => {
    process.env.PASSWORD_LOGIN = 'on'
    const fake = fakeHost()
    expect(await teamInvites(fake)).toEqual({ available: false, max: 0 })
    await expect(inviteTeammate('sam@acme.test', fake)).rejects.toThrow(/can't be added from here/)
    expect(fake.calls).toEqual([])
  })
})

describe('inviting a teammate', () => {
  it('adds them at the host, then here, and gives back the link', async () => {
    const fake = fakeHost()
    expect(await inviteTeammate('  Sam@Acme.test ', fake)).toEqual({ link: LINK })
    expect(fake.calls).toEqual(['GET ', 'POST /members sam@acme.test'])
    expect(emails()).toEqual(['owner@acme.test', 'sam@acme.test'])
  })

  it('adds nobody when the host refuses, and says why in its words', async () => {
    const fake = fakeHost({ add: { status: 403, json: { error: "That email address can't be added." } } })
    await expect(inviteTeammate('sam@acme.test', fake)).rejects.toThrow("That email address can't be added.")
    expect(emails()).toEqual(['owner@acme.test'])
  })

  it('refuses someone already here, and something that is not an email, without asking the host to add', async () => {
    const fake = fakeHost()
    await expect(inviteTeammate('OWNER@acme.test', fake)).rejects.toThrow(/already in this workspace/)
    await expect(inviteTeammate('sam', fake)).rejects.toThrow(/email address/)
    expect(fake.calls.filter((c) => c.startsWith('POST'))).toEqual([])
  })

  it("holds to the host's limit, counting everyone", async () => {
    const fake = fakeHost({ max: 2 })
    await inviteTeammate('sam@acme.test', fake)
    await expect(inviteTeammate('kit@acme.test', fake)).rejects.toThrow(/up to 2 people/)
    expect(emails()).toEqual(['owner@acme.test', 'sam@acme.test'])
    expect(fake.calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /members sam@acme.test'])
  })
})

describe('telling the host of a removal', () => {
  it('names them, and takes a host with no team service as told', async () => {
    const fake = fakeHost()
    expect(await removeFromHost('Sam@Acme.test', fake)).toBe(true)
    expect(fake.calls).toEqual(['DELETE /members/sam%40acme.test'])
    expect(await removeFromHost('sam@acme.test', fakeHost({ remove: 404 }))).toBe(true)
  })

  it('says so when the host could not be told, without throwing', async () => {
    expect(await removeFromHost('sam@acme.test', fakeHost({ remove: 502 }))).toBe(false)
    expect(await removeFromHost('sam@acme.test', fakeHost({ remove: new Error('down') }))).toBe(false)
  })
})
