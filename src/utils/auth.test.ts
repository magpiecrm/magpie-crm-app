import { beforeEach, describe, expect, it, vi } from 'vitest'

const checkAuthFn = vi.fn()
vi.mock('../server/functions/auth', () => ({ checkAuthFn: () => checkAuthFn() }))

beforeEach(() => {
  vi.resetModules()
  checkAuthFn.mockReset()
})

describe('isSignedIn', () => {
  it("doesn't take a server that can't be reached for being signed out, and asks again next time", async () => {
    const { isSignedIn } = await import('./auth')
    checkAuthFn.mockRejectedValueOnce(new Error("Couldn't reach your workspace."))
    expect(await isSignedIn()).toBeNull()
    checkAuthFn.mockResolvedValueOnce({ isAuthenticated: true })
    expect(await isSignedIn()).toBe(true)
  })

  it('says someone is signed out when the server says so, and remembers it', async () => {
    const { isSignedIn } = await import('./auth')
    checkAuthFn.mockResolvedValue({ isAuthenticated: false })
    expect(await isSignedIn()).toBe(false)
    expect(await isSignedIn()).toBe(false)
    expect(checkAuthFn).toHaveBeenCalledTimes(1)
  })
})
