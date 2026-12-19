// S4: a page open while the app is down for an update, or older than the app (test/JOURNEYS.md).
import { expect, test } from './fixtures'

test("while the app can't be reached nobody is signed out, and Contacts says they didn't load", async ({ page }) => {
  test.setTimeout(150_000)
  await page.goto('/marketing/lists')
  await expect(page.getByRole('heading', { name: 'Lists', level: 1 })).toBeVisible()
  await page.waitForLoadState('networkidle')

  // The sign-in answer is remembered for a minute: past it, the next click has to ask.
  await page.clock.install()
  await page.clock.fastForward(61_000)
  await page.route('**/_serverFn/**', (route) => route.abort('connectionrefused'))
  await page.getByRole('link', { name: 'Contacts', exact: true }).first().click()
  // One wait for the sign-in check and one for the contacts, 30 seconds each.
  for (let i = 0; i < 80; i++) {
    await page.clock.runFor(1000)
    if (await page.getByText("Your contacts didn't load").isVisible()) break
  }
  await expect(page.getByText("Your contacts didn't load")).toBeVisible()
  await expect(page).toHaveURL(/\/marketing\/contacts/)
  await expect(page.getByText('No contacts found.')).toHaveCount(0)

  await page.unroute('**/_serverFn/**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText(/^[\d,]+ contacts?$/)).toBeVisible()
})

test('a page older than the app says so in place of the contacts, and offers Reload', async ({ page }) => {
  await page.route('**/_serverFn/**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"status":500,"unhandled":true,"message":"HTTPError"}' }),
  )
  await page.goto('/marketing/contacts')
  await expect(page.getByText('A new version is ready')).toBeVisible()
  await expect(page.getByText("Your contacts didn't load")).toBeVisible()
  await expect(page.getByText('No contacts found.')).toHaveCount(0)
  await page.unroute('**/_serverFn/**')
  await page.getByRole('alert').getByRole('button', { name: 'Reload' }).click()
  await expect(page.getByText(/^[\d,]+ contacts?$/)).toBeVisible()
})
