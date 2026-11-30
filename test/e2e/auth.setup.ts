// Signs in once with the stack's throwaway login and keeps the session for every journey.
import { expect, test as setup } from '@playwright/test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createSignInToken } from '../../src/server/signInLink'
import { readState, stackDir } from '../stack/state'

setup('sign in', async ({ page }) => {
  const { login, signIn } = readState()
  if (signIn === 'link') {
    // Passwords are off: in by a link, as the host's portal sends a signed-in person.
    const { signInLinkSecret } = JSON.parse(readFileSync(join(stackDir(), 'app-tokens.json'), 'utf8'))
    await page.goto(`/auth/link?token=${createSignInToken(login.email, signInLinkSecret)}`)
  } else {
    await page.goto('/login')
    await page.locator('#email-input').fill(login.email)
    await page.locator('#password-input').fill(login.password)
    await page.locator('#login-submit-button').click()
  }
  await expect(page).not.toHaveURL(/\/login/)
  await page.context().storageState({ path: join(stackDir(), 'auth.json') })
})
