import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { automationInput, id, listId } from '../automations/schema'

// Automations (server/automations/): when something happens, do things.

export type AutomationInputData = z.input<typeof automationInput>

async function signedIn() {
  const { requireAuth } = await import('../auth.server')
  const session = await requireAuth()
  const { automations } = await import('../automations')
  return { automations, actor: session.email as string }
}

export const automationsFn = createServerFn({ method: 'GET' }).handler(async () => {
  const { automations } = await signedIn()
  return automations.list()
})

export const automationFn = createServerFn({ method: 'GET' })
  .inputValidator((d: { id: string }) => z.object({ id }).parse(d))
  .handler(async ({ data }) => {
    const { automations } = await signedIn()
    return automations.get(data.id)
  })

export const automationRunsFn = createServerFn({ method: 'GET' })
  .inputValidator((d: { id: string }) => z.object({ id }).parse(d))
  .handler(async ({ data }) => {
    const { automations } = await signedIn()
    return automations.runs(data.id)
  })

export const createAutomationFn = createServerFn({ method: 'POST' })
  .inputValidator((d: AutomationInputData) => automationInput.parse(d))
  .handler(async ({ data }) => {
    const { automations, actor } = await signedIn()
    return automations.create(data, actor)
  })

export const updateAutomationFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: string; automation: AutomationInputData }) => z.object({ id, automation: automationInput }).parse(d))
  .handler(async ({ data }) => {
    const { automations } = await signedIn()
    return automations.update(data.id, data.automation)
  })

export const setAutomationEnabledFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: string; enabled: boolean }) => z.object({ id, enabled: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const { automations } = await signedIn()
    return automations.setEnabled(data.id, data.enabled)
  })

export const duplicateAutomationFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: string }) => z.object({ id }).parse(d))
  .handler(async ({ data }) => {
    const { automations, actor } = await signedIn()
    return automations.duplicate(data.id, actor)
  })

export const deleteAutomationFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: string }) => z.object({ id }).parse(d))
  .handler(async ({ data }) => {
    const { automations } = await signedIn()
    automations.remove(data.id)
    return { success: true }
  })

/** Runs it now: for everyone on a list, one contact, or once for nobody. */
export const runAutomationFn = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: string; listId?: number; email?: string }) =>
    z.object({ id, listId: listId.optional(), email: z.string().trim().toLowerCase().email().max(320).optional() }).parse(d),
  )
  .handler(async ({ data }) => {
    const { automations, actor } = await signedIn()
    return automations.runNow(data.id, { listId: data.listId, email: data.email }, actor)
  })

/** What the editor offers to choose from: names and ids only. */
export const automationOptionsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await signedIn()
  const { automationOptions } = await import('../automations/options')
  return automationOptions()
})
