import { expect, test } from './fixtures'
import { unique } from './helpers'

// AU8 (test/JOURNEYS.md): what the editor does when the automation changes under it, and
// when Save is pressed twice. Another tab stands in for the copilot, which refreshes the page the same way.
test('saving twice at once makes one automation, an open editor follows a change made elsewhere (or warns when it has edits), and Cancel asks first', async ({ page, context }) => {
  const name = unique('AU8 editor')
  await page.goto('/sales/automations/new')
  await page.getByRole('textbox', { name: 'Name' }).fill(name)
  await page.getByRole('button', { name: 'Add a step', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add a step' }).getByRole('button', { name: /^Notify the team/ }).click()
  await page.getByRole('dialog', { name: '1. Notify the team' }).getByRole('textbox', { name: 'Message' }).fill('hello')
  await page.getByRole('dialog', { name: '1. Notify the team' }).getByRole('button', { name: 'Close' }).click()
  // double click on Save makes one
  await page.getByRole('button', { name: 'Save automation' }).dblclick()
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  const url = page.url().split('?')[0]
  await page.goto(`${url}?tab=edit`)
  const nameBox = page.getByRole('textbox', { name: 'Name' })
  await expect(nameBox).toHaveValue(name)

  // Another tab (standing in for the copilot) renames it and saves.
  const other = await context.newPage()
  await other.goto(`${url}?tab=edit`)
  await other.getByRole('textbox', { name: 'Name' }).fill(`${name} B`)
  await other.getByRole('button', { name: 'Save changes' }).click()
  await expect(other.getByText('Saved', { exact: true })).toBeVisible()
  await other.close()
  await page.bringToFront()
  // Anything that refreshes the page's data: switching it on does.
  await page.getByRole('switch', { name: 'Switched on' }).click()
  await expect(page.getByText(/^Switched (on|off)$/)).toBeVisible()
  // Nothing edited here: it starts again from what was saved.
  await expect(nameBox).toHaveValue(`${name} B`)

  // Now with an edit of its own.
  await nameBox.fill(`${name} mine`)
  const other2 = await context.newPage()
  await other2.goto(`${url}?tab=edit`)
  await other2.getByRole('textbox', { name: 'Name' }).fill(`${name} C`)
  await other2.getByRole('button', { name: 'Save changes' }).click()
  await expect(other2.getByText('Saved', { exact: true })).toBeVisible()
  await other2.close()
  await page.bringToFront()
  await page.getByRole('switch', { name: 'Switched on' }).click()
  await expect(page.getByText(/^Switched (on|off)$/)).toBeVisible()
  await expect(page.getByText('This automation was changed while you were editing it.')).toBeVisible()
  await expect(nameBox).toHaveValue(`${name} mine`)
  await page.getByRole('button', { name: 'Start again from the latest' }).click()
  await expect(nameBox).toHaveValue(`${name} C`)
  await expect(page.getByText('This automation was changed while you were editing it.')).toBeHidden()

  // Cancel with unsaved edits asks first.
  await nameBox.fill('something else')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Leave without saving?' })).toBeVisible()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave', exact: true }).click()
  // Only one automation of that name was made.
  await page.goto('/sales/automations')
  await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(1)
})
