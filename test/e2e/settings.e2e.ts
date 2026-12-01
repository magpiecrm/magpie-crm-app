// ST1, ST2, ST6 and M5 (test/JOURNEYS.md): sending and the team set up as a hosted customer does it.
import { expect, test } from './fixtures'
import { SENDER, ensureSender } from './helpers'
import { waitForSent } from '../stack/mail'
import { readState } from '../stack/state'

test('a sending domain turns ready, a sender is added and its inbox connects', async ({ page, problems, host }) => {
  await ensureSender(page)
  // The domain was registered with the host's mail server, as a hosted copy does.
  expect((await host.log(`/v1/mta/domains/${SENDER.domain}`)).length).toBeGreaterThan(0)
  expect(problems()).toEqual([])
})

test('a test email reaches only the address given', async ({ page, problems }) => {
  await ensureSender(page)
  const to = `test-${Date.now()}@owner.test`
  await page.goto('/settings?tab=sending')
  const main = page.getByRole('main')
  await main.getByPlaceholder('you@example.com').fill(to)
  await main.getByRole('button', { name: 'Send a test' }).click()
  const [mail] = await waitForSent(to, { timeoutMs: 20_000 })
  expect(mail.from).toContain(`@${SENDER.domain}`)
  expect(mail.to).toEqual([to])
  expect(problems()).toEqual([])
})

test('a teammate is invited by link where the host runs sign-in, up to the limit, and removed', async ({ page, problems, host }) => {
  test.skip(readState().signIn !== 'link', 'needs a stack started with --host-sign-in')
  const one = `sam-${Date.now()}@owner.test`
  const two = `kit-${Date.now()}@owner.test`
  await page.goto('/settings?tab=team')
  const main = page.getByRole('main')
  await expect(main.getByText(/\d of 3 people/)).toBeVisible()
  // Anyone an earlier, failed run left behind.
  const leftover = main.getByRole('button', { name: /^Remove / })
  while (await leftover.count()) {
    await leftover.first().click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  }
  await expect(main.getByText('1 of 3 people')).toBeVisible()

  // The host refuses someone: nobody is added.
  await main.getByPlaceholder('name@yourcompany.com').fill('someone@refused.test')
  await main.getByRole('button', { name: 'Invite' }).click()
  await expect(main.getByText("That email address can't be added.")).toBeVisible()
  await expect(main.getByText('1 of 3 people')).toBeVisible()

  await main.getByPlaceholder('name@yourcompany.com').fill(one)
  await main.getByRole('button', { name: 'Invite' }).click()
  await expect(main.getByText(`${one} can sign in now`)).toBeVisible()
  // The link stays on the page, so it can be sent again later.
  const link = main.getByLabel('Sign-in link, the same for everyone here')
  await expect(link).toHaveText('https://app.magpie.test/login?org=org_standin')
  await page.reload()
  await expect(link).toHaveText('https://app.magpie.test/login?org=org_standin')
  await expect(main.getByText('Owner', { exact: true })).toBeVisible()
  await expect(main.getByText('2 of 3 people')).toBeVisible()

  // At the limit the form gives way to saying so.
  await main.getByPlaceholder('name@yourcompany.com').fill(two)
  await main.getByRole('button', { name: 'Invite' }).click()
  await expect(main.getByText('3 of 3 people')).toBeVisible()
  await expect(main.getByText('This workspace can have up to 3 people.')).toBeVisible()
  await expect(main.getByPlaceholder('name@yourcompany.com')).toHaveCount(0)

  // Removing tells the host too, and makes room again.
  for (const email of [one, two]) {
    await main.getByRole('button', { name: `Remove ${email}` }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await expect(main.getByText(email, { exact: true })).toHaveCount(0)
    expect((await host.log(`/v1/team/members/${encodeURIComponent(email)}`)).some((c) => c.method === 'DELETE')).toBe(true)
  }
  await expect(main.getByText('1 of 3 people')).toBeVisible()
  await expect(main.getByPlaceholder('name@yourcompany.com')).toBeVisible()
  expect(problems().filter((p) => !/403/.test(p))).toEqual([])
})
