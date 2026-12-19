// Client-side sign-in state, for redirecting between the login page and the
// app. The session cookie is HttpOnly, so the page can't read it; it asks the
// server instead, remembering the answer briefly so navigating doesn't make a
// request every time. The server checks the session on every data request
// regardless, so this only decides which screen to show.

import { checkAuthFn } from '../server/functions/auth'

const TTL_MS = 60_000
let known: { signedIn: boolean; at: number } | null = null

/**
 * Whether someone's signed in, or null when the server couldn't say (it's
 * restarting, or the line dropped). That isn't being signed out, so it's
 * neither remembered nor a reason to send anyone to the login page.
 */
export async function isSignedIn(): Promise<boolean | null> {
  if (known && Date.now() - known.at < TTL_MS) return known.signedIn
  try {
    const signedIn = (await checkAuthFn()).isAuthenticated
    known = { signedIn, at: Date.now() }
    return signedIn
  } catch {
    return null
  }
}

export function markSignedIn() {
  known = { signedIn: true, at: Date.now() }
}

export function markSignedOut() {
  known = { signedIn: false, at: Date.now() }
  if (typeof document !== 'undefined') {
    // Left by older versions, which kept sign-in state in readable cookies.
    document.cookie = 'is_authenticated=;path=/;expires=Thu, 01 Jan 1970 00:00:01 GMT;SameSite=Lax'
  }
}
