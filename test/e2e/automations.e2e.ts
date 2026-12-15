// AU1 (test/JOURNEYS.md): an automation on new contacts, built as a flow with
// an If / else, switched on, set off by a contact added by hand, and run again by hand.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { SENDER, ensureSender, unique } from './helpers'
import { waitForSent } from '../stack/mail'

/** Picks an option in one of the app's dropdowns. */
async function choose(page: Page, combobox: ReturnType<Page['getByRole']>, option: string) {
  await combobox.click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test('an automation adds each new contact to a list and emails them, and its runs show what it did', async ({ page, problems }) => {
  await ensureSender(page)
  const list = unique('AU1 welcomed')
  const name = unique('AU1 welcome')
  const person = { email: `${unique('au1').replace(/\s+/g, '-')}@automations.test`, first: 'Ada' }

  // A list for it to add people to.
  await page.goto('/marketing/lists')
  await page.getByRole('button', { name: 'New list' }).click()
  const dialog = page.getByRole('dialog', { name: 'New list' })
  await dialog.getByPlaceholder('e.g. Newsletter subscribers').fill(list)
  await dialog.getByRole('button', { name: 'Create list' }).click()
  await expect(page.getByText('List created')).toBeVisible()

  // New automation: when a contact is added, if their first name is Ada put them on the list,
  // then (either way) email them.
  await page.goto('/sales/automations')
  await page.getByRole('link', { name: 'New automation' }).first().click()
  await expect(page.getByRole('heading', { name: 'New automation', level: 1 })).toBeVisible()
  await page.getByRole('textbox', { name: 'Name' }).fill(name)
  await expect(page.getByRole('button', { name: 'When: A contact is added' })).toBeVisible()

  // Step 1: If / else on their first name.
  await page.getByRole('button', { name: 'Add a step', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add a step' }).getByRole('button', { name: /^If \/ else/ }).click()
  const panel = page.getByRole('dialog', { name: '1. If / else' })
  await choose(page, panel.getByRole('combobox', { name: 'Value' }), 'First name')
  await choose(page, panel.getByRole('combobox', { name: 'Comparison' }), 'is')
  await panel.getByRole('textbox', { name: 'Value' }).fill(person.first)
  await panel.getByRole('button', { name: 'Close' }).click()

  // Inside Yes: add to the list.
  await page.getByRole('button', { name: 'Add a step', exact: true }).first().click()
  await page.getByRole('dialog', { name: 'Add a step' }).getByRole('button', { name: /^Add to a list/ }).click()
  const listPanel = page.getByRole('dialog', { name: '2. Add to a list' })
  await choose(page, listPanel.getByRole('combobox', { name: 'List', exact: true }), list)
  await listPanel.getByRole('button', { name: 'Close' }).click()

  // After the branch, where both paths meet: the email.
  await page.getByRole('button', { name: 'Add a step here' }).last().click()
  await page.getByRole('dialog', { name: 'Add a step' }).getByRole('button', { name: /^Send an email/ }).click()
  const mailPanel = page.getByRole('dialog', { name: '3. Send an email' })
  await choose(page, mailPanel.getByRole('combobox', { name: 'From' }), `${SENDER.name} · ${SENDER.email}`)
  await mailPanel.getByRole('textbox', { name: 'Subject' }).fill('Welcome, {{ contact.first_name }}')
  await mailPanel.getByRole('textbox', { name: 'Message' }).fill('Hi {{ contact.first_name }},\n\nGood to have you.')
  await mailPanel.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Step 3: Send an email' })).toBeVisible()
  await page.getByRole('button', { name: 'Save automation' }).click()

  // Saved switched off; switched on from its page.
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(page.getByText('Saved, and switched off.')).toBeVisible()
  await page.getByRole('switch', { name: 'Switched on' }).click()
  await expect(page.getByText('Switched on', { exact: true })).toBeVisible()
  const automationPage = page.url()

  // A contact added by hand sets it off.
  await page.goto('/marketing/contacts')
  await page.getByRole('button', { name: 'Create a contact' }).click()
  await page.getByPlaceholder('Enter the FIRSTNAME').fill(person.first)
  await page.getByPlaceholder('Enter the email address').fill(person.email)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByText('Contact created')).toBeVisible()

  // The email is caught, filled in for them, with an unsubscribe link.
  const [mail] = await waitForSent(person.email, { timeoutMs: 60_000 })
  expect(mail.from).toBe(SENDER.email)
  expect(mail.subject).toBe(`Welcome, ${person.first}`)
  expect(mail.text).toContain(`Hi ${person.first},`)
  expect(mail.html).toContain('/api/unsubscribe?t=')

  // The run shows done, step by step.
  await page.goto(automationPage)
  const row = page.getByRole('row').filter({ hasText: person.email })
  await expect(row).toContainText('Done', { timeout: 30_000 })
  await row.click()
  await expect(page.getByText('If / else: Yes')).toBeVisible()
  await expect(page.getByText(`Add to a list: Added to "${list}"`)).toBeVisible()
  await expect(page.getByText(`Send an email: Sent "Welcome, ${person.first}"`)).toBeVisible()

  // They're on the list.
  await page.goto(`/marketing/contacts?contact=${encodeURIComponent(person.email)}`)
  await expect(page.getByRole('region', { name: 'Lists' })).toContainText(list)

  // Run by hand for them again: it runs once for each person, so they're left out.
  await page.goto(automationPage)
  await page.getByRole('button', { name: 'Run now' }).click()
  const run = page.getByRole('dialog', { name: `Run “${name}” now` })
  await choose(page, run.getByRole('combobox', { name: 'Run it for' }), 'One contact')
  await run.getByRole('textbox', { name: 'Their email' }).fill(person.email)
  await run.getByRole('button', { name: 'Run now' }).click()
  await expect(page.getByText('Nothing to run')).toBeVisible()

  // Deleted, so it doesn't email the contacts the other journeys make on this stack.
  await page.getByRole('button', { name: 'Delete automation' }).click()
  await page.getByRole('alertdialog', { name: `Delete “${name}”?` }).getByRole('button', { name: 'Delete automation' }).click()
  await expect(page.getByRole('heading', { name: 'Automations', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name })).toHaveCount(0)

  expect(problems()).toEqual([])
})
