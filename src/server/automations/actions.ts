// What each automation action does. Each says what came of it: done, skipped
// (nothing to do, or this person can't have it: the run carries on) or failed
// (the run stops). Throwing counts as failed, with the error's message.
//
// They go through the same code the pages do (sequences.enroll, sales.*,
// sendMail, writeCustomValues, prospect search and save), so the same checks
// hold: allowances, opt-outs, email stops, demo mode.

import { db, type DbSchema } from '../db'
import { mergeContact, unfilledMergeTags, type MergeContact } from '../mergeTags'
import { env } from '../env'
import type { Automation, AutomationAction, AutomationEvent, StepOutcome, StepOutput } from '../../features/automations/types'
import { MAX_PROSPECTS_PER_RUN, NEW_SEQUENCE_EMAILS } from '../../features/automations/types'

type Contact = DbSchema['contacts'][number]

export interface ActionContext {
  automation: Pick<Automation, 'id' | 'name'>
  event: AutomationEvent
  /** Who it's for: the event's email, whether or not they're a contact. */
  email: string | null
  /** As it is now (read again before each action). */
  contact: Contact | null
  /** Whose name tasks and deals go under: who made the automation, while they're a user. */
  actor: string | null
  now: Date
  /** What the run's earlier steps did (this thread's For each person's first), for `{{ steps.<id>.<output> }}`. */
  outputs: Record<string, StepOutput>
  /** For tests: what a prospect search waits between looks at its save. */
  pollMs?: number
}

export interface ActionResult {
  outcome: StepOutcome
  detail: string
  /** What later steps can use (STEP_OUTPUTS). */
  output?: Record<string, unknown>
}

const done = (detail: string, output?: Record<string, unknown>): ActionResult => ({ outcome: 'done', detail, ...(output ? { output } : {}) })
const skipped = (detail: string): ActionResult => ({ outcome: 'skipped', detail })
const failed = (detail: string): ActionResult => ({ outcome: 'failed', detail })

/** A value an earlier step gave (`steps.<id>.<output>[.<field>…]`) or the trigger's (`trigger.what`), as text; empty when there's none. */
export function stepValue(key: string, ctx: Pick<ActionContext, 'outputs' | 'event'> & { now?: Date }): string {
  if (key === 'trigger.what') return ctx.event.label
  if (key === 'trigger.date') return todayOf(ctx)
  const m = /^steps\.([a-z0-9]+)\.(.+)$/i.exec(key)
  if (!m) return ''
  let v: unknown = ctx.outputs[m[1]]
  for (const part of m[2].split('.')) {
    if (v === null || typeof v !== 'object') return ''
    v = (v as Record<string, unknown>)[part]
  }
  if (v === undefined || v === null) return ''
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

const TOKEN = /\{\{\s*((?:steps\.[a-z0-9]+|trigger)\.[a-z0-9_.]+)\s*\}\}/gi

/** Fills `{{ steps… }}` and `{{ trigger.what }}` in a text (escaped for HTML when `html`); contact merge tags are left for mergeContact. */
export function fillStepTokens(text: string, ctx: Pick<ActionContext, 'outputs' | 'event'> & { now?: Date }, html = false): string {
  return text.replace(TOKEN, (_all, key: string) => {
    const v = stepValue(key, ctx)
    return html ? escapeHtml(v) : v
  })
}

/** The run's date, for a name: "18 Dec 2026" (UTC). */
const todayOf = (ctx: { now?: Date }) => (ctx.now ?? new Date()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

const listName = (id: number) => db.data.lists.find((l) => Number(l.id) === Number(id))?.name ?? null
const onList = (listId: number, email: string) => db.data.list_contacts.some((lc) => Number(lc.list_id) === Number(listId) && lc.contact_email === email)

function mergeable(ctx: ActionContext): MergeContact {
  return ctx.contact ?? { email: ctx.email ?? '' }
}

/** Merge tags filled for a line of text (a task, a deal name, a notification). */
function fill(text: string, ctx: ActionContext) {
  return mergeContact(fillStepTokens(text, ctx), mergeable(ctx), { html: false }).trim()
}

const SEQUENCE_SKIPS: Record<string, string> = {
  not_contact: "they aren't a contact",
  bounced: 'their email bounced',
  unsubscribed: "they've unsubscribed",
  opted_out: 'they opted out',
  already_in: "they're already in it",
  in_another: "they're in another running sequence",
}

const EMAIL_SKIPS: Record<string, string> = {
  bounced: 'their email bounced',
  unsubscribed: "they've unsubscribed",
  opted_out: 'they opted out of being contacted',
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[c]!)

/** A message written as plain text, as a simple email: paragraphs at blank lines, line breaks kept. */
export function textEmail(body: string): string {
  const paragraphs = body
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p style="margin:0 0 16px">${escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a">\n${paragraphs}\n</body></html>`
}

async function sendEmail(a: Extract<AutomationAction, { kind: 'send_email' }>, ctx: ActionContext): Promise<ActionResult> {
  const contact = ctx.contact!
  const { whyNotEmailable } = await import('../sequences')
  const { optedOutAt } = await import('../prospecting/suppression')
  const why = whyNotEmailable(contact, optedOutAt(db, [contact]))
  if (why) return skipped(`Not sent: ${EMAIL_SKIPS[why] ?? why}.`)

  const { limitsApply, hasDailyRoom } = await import('../sendingLimits')
  if (limitsApply()) {
    const { kindResolver } = await import('../sendingReputation')
    // Daily limits count campaigns and sequences: cold email from anywhere else would go round them.
    if (kindResolver()(contact.email) === 'cold') {
      return skipped("Not sent: they were found by prospect search and haven't signed up or replied. Add them to a sequence instead, which keeps to the daily sending limits.")
    }
    if (!hasDailyRoom(contact.email, ctx.now)) return skipped("Not sent: today's sending limit is reached.")
  }

  let from: string | undefined
  if (a.senderId !== null) {
    const sender = db.data.senders.find((s) => s.id === a.senderId)
    if (!sender) return failed('The sender it sends from was removed. Choose another.')
    from = sender.name ? `"${sender.name.replace(/"/g, '')}" <${sender.email}>` : sender.email
  }

  let html: string
  if (a.templateId) {
    const template = db.getEmailTemplate(a.templateId)
    if (!template) return failed('Its email template was deleted. Choose another.')
    const { withoutBuilderData } = await import('../emailService')
    html = fillStepTokens(withoutBuilderData(template.html), ctx, true)
  } else {
    if (!a.body.trim()) return failed('The email has nothing in it.')
    html = textEmail(fillStepTokens(a.body, ctx))
  }
  if (!a.subject.trim()) return failed('The email has no subject.')
  const rawSubject = fillStepTokens(a.subject, ctx)

  const customKeys = db.getContactFields().map((f) => f.key)
  const unfilled = [...new Set([rawSubject, html].flatMap((t) => unfilledMergeTags(t, customKeys)))]
  if (unfilled.length) return failed(`Not sent: ${unfilled.join(', ')} can't be filled in.`)

  const subject = mergeContact(rawSubject, contact, { html: false })
  const { getAppUrl } = await import('../appUrl')
  const { encryptToken } = await import('../crypto')
  const { withUnsubscribeLink } = await import('../emailScheduler')
  const unsubscribeUrl = `${await getAppUrl()}/api/unsubscribe?t=${encodeURIComponent(encryptToken({ email: contact.email }))}`
  const body = withUnsubscribeLink(mergeContact(html, contact, { html: true }), unsubscribeUrl)
  const { sendMail } = await import('../nodemailer')
  await sendMail({ to: contact.email, subject, html: body, from, unsubscribeUrl })
  return done(`Sent "${subject}"`, { subject })
}

async function findProspects(a: Extract<AutomationAction, { kind: 'find_prospects' }>, ctx: ActionContext): Promise<ActionResult> {
  const isNew = a.newListName !== undefined
  const newName = isNew ? fill(a.newListName!, ctx) : ''
  if (isNew && !newName) return failed('The new list has no name.')
  const existing = isNew ? null : listName(a.listId)
  if (!isNew && existing === null) return failed('The list it saves to was deleted. Choose another.')
  const persona = a.personaId ? db.getPersona(a.personaId) : null
  if (a.personaId && !persona) return failed('Its persona was deleted. Choose another, or give job titles.')
  const c = persona?.criteria
  const filters = {
    titles: c ? c.titles : a.titles.map((t) => t.trim()).filter(Boolean),
    seniorities: c?.seniorities.length ? c.seniorities : undefined,
    industries: c?.industries.length ? c.industries : undefined,
    companySizes: c?.companySizes.length ? c.companySizes : undefined,
    country: (c ? c.country : a.country).trim() || undefined,
    keyword: (c ? c.keyword : a.keyword).trim() || undefined,
  }
  if (!filters.titles.length && !filters.industries && !filters.keyword) return failed('Give it job titles, a keyword or a persona to search by.')
  const count = Math.max(1, Math.min(MAX_PROSPECTS_PER_RUN, Math.round(a.count)))

  const { searchPeople, startSave } = await import('../prospecting/search')
  // Carries on from where the last search with these filters stopped (search_positions), so each run finds new people.
  const page = await searchPeople({ ...filters, count })
  const people = page.items.slice(0, count)
  if (!people.length) return done('Searched, and found nobody new.', { found: 0, saved: 0, people: [] })

  // A new list is made only once there's somebody to put on it, and a number is added to a name that's taken.
  let listId = a.listId
  let list = existing ?? ''
  if (isNew) {
    const { createList } = await import('../emailService')
    const taken = new Set(db.data.lists.map((l) => l.name.trim().toLowerCase()))
    let name = newName.slice(0, 120)
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${newName.slice(0, 110)} ${n}`
    const made = await createList(name)
    listId = Number(made.id)
    list = name
  }
  const job = await startSave(listId, people, persona?.id)
  const { getJob } = await import('../prospecting/save')
  let state = getJob(job.id) ?? job
  const giveUpAt = Date.now() + 20 * 60_000
  while (state.status === 'running' && Date.now() < giveUpAt) {
    await new Promise((r) => setTimeout(r, ctx.pollMs ?? 3000))
    state = getJob(job.id) ?? { ...state, status: 'done' }
  }
  if (state.status === 'failed') return failed(`Found ${people.length}, but saving them failed: ${state.error ?? 'unknown error'}`)
  const saved = state.outcomes.filter((o) => o.status === 'saved').length
  // Who a For each over this step goes through: everyone now on the list with an email from this search.
  const emails = [...new Set(state.outcomes.filter((o) => (o.status === 'saved' || o.status === 'already_saved') && o.email).map((o) => o.email!.toLowerCase()))]
  const limit = state.outcomes.some((o) => o.status === 'limit')
  const still = state.status === 'running' ? ' Their emails are still being looked up: more may be added.' : ''
  return done(`Found ${people.length}, saved ${saved} new with an email to "${list}".${limit ? " The plan's email reveals ran out." : ''}${still}`, {
    found: people.length,
    saved,
    people: emails,
    list_id: listId,
    list_name: list,
  })
}

async function createSequence(a: Extract<AutomationAction, { kind: 'create_sequence' }>, ctx: ActionContext): Promise<ActionResult> {
  const name = fill(a.name, ctx)
  if (!name) return failed('The new sequence has no name.')
  const persona = a.personaId ? db.getPersona(a.personaId) : null
  if (a.personaId && !persona) return failed('Its persona was deleted. Choose another, or say what you offer.')
  const brief = fill(a.brief, ctx)
  if (!persona && !brief) return failed('Say who the sequence is for (a persona) or what you offer.')
  if (a.senderId !== null && !db.data.senders.some((s) => s.id === a.senderId)) return failed('The sender it sends from was removed. Choose another.')
  const emails = Math.max(NEW_SEQUENCE_EMAILS.min, Math.min(NEW_SEQUENCE_EMAILS.max, Math.round(a.emails)))

  const { writeSequenceEmails } = await import('../sequences/aiDraft')
  const written = await writeSequenceEmails({ persona: persona ? { name: persona.name, description: persona.description, criteria: persona.criteria, painPoints: persona.painPoints, valueProp: persona.valueProp } : null, brief, emails })

  const { sequences } = await import('../sequences')
  const taken = new Set((db.data.sequences ?? []).map((s) => s.name.trim().toLowerCase()))
  let unique = name.slice(0, 120)
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name.slice(0, 110)} ${n}`
  const made = sequences.create({ name: unique, senderId: a.senderId }, ctx.actor)
  const s = sequences.update(made.id, { steps: written })
  return done(`Made the sequence "${s.name}" as a draft, with ${written.length} emails written by AI. Check it, then start it from Sequences.`, { sequence: s.name, sequence_id: s.id })
}

export async function runAction(a: AutomationAction, ctx: ActionContext): Promise<ActionResult> {
  const email = ctx.contact?.email ?? null
  switch (a.kind) {
    case 'wait':
      return done('')

    case 'add_to_list': {
      const name = listName(a.listId)
      if (name === null) return failed('The list was deleted. Choose another.')
      if (onList(a.listId, email!)) return skipped(`Already on "${name}"`)
      db.addContactToList(Number(a.listId), email!)
      return done(`Added to "${name}"`)
    }

    case 'remove_from_list': {
      const name = listName(a.listId)
      if (name === null) return failed('The list was deleted. Choose another.')
      if (!onList(a.listId, email!)) return skipped(`Wasn't on "${name}"`)
      const { removeContactFromList } = await import('../emailService')
      await removeContactFromList(a.listId, email!)
      return done(`Taken off "${name}"`)
    }

    case 'enroll_sequence': {
      // `step:<id>`: the sequence an earlier Create a sequence step made in this run.
      const id = a.sequenceId.startsWith('step:') ? String(ctx.outputs[a.sequenceId.slice('step:'.length)]?.sequence_id ?? '') : a.sequenceId
      const s = (db.data.sequences ?? []).find((x) => x.id === id)
      if (!s) return failed(a.sequenceId.startsWith('step:') ? 'The step that makes the sequence made none.' : 'The sequence was deleted. Choose another.')
      const { sequences } = await import('../sequences')
      const result = sequences.enroll(s.id, [email!], {}, ctx.actor)
      if (result.enrolled) return done(`Added to "${s.name}"${s.status === 'active' ? '' : ` (it's ${s.status}, so nothing sends until it runs)`}`, { sequence: s.name })
      const why = Object.keys(result.skipped)[0]
      return skipped(`Not added to "${s.name}": ${SEQUENCE_SKIPS[why] ?? why}.`)
    }

    case 'send_email':
      return sendEmail(a, ctx)

    case 'create_task': {
      const body = fill(a.body, ctx)
      if (!body) return failed('The task has no text.')
      const { sales } = await import('../sales')
      const dealId = ctx.event.deal_id && (db.data.deals ?? []).some((d) => d.id === ctx.event.deal_id) ? ctx.event.deal_id : undefined
      const dueAt = a.dueInDays === null ? null : new Date(ctx.now.getTime() + a.dueInDays * 86_400_000).toISOString()
      sales.addTask({ body, dueAt, ...(dealId ? { dealId } : {}), ...(email ? { contactEmail: email } : {}) }, ctx.actor)
      return done(`Task: ${body}`, { task: body })
    }

    case 'create_deal': {
      const { sales } = await import('../sales')
      const pipelines = sales.listPipelines()
      const pipeline = a.pipelineId ? pipelines.find((p) => p.id === a.pipelineId) : pipelines[0]
      if (!pipeline) return failed('The pipeline was deleted. Choose another.')
      if (email) {
        const open = (db.data.deals ?? []).find((d) => d.pipeline_id === pipeline.id && d.status === 'open' && d.contact_emails.includes(email))
        if (open) return skipped(`They already have an open deal: "${open.name}"`)
      }
      const who = ctx.contact ? `${ctx.contact.first_name} ${ctx.contact.last_name}`.trim() || ctx.contact.company || email : email
      const name = fill(a.name, ctx) || who || ctx.automation.name
      const owner = ctx.actor ?? undefined
      const deal = sales.createDeal(
        { name, pipelineId: pipeline.id, ...(a.stageId ? { stageId: a.stageId } : {}), ...(a.value ? { value: a.value } : {}), contactEmails: email ? [email] : [], ...(owner ? { owner } : {}) },
        ctx.actor,
      )
      return done(`Deal "${deal.name}" in ${pipeline.name}`, { deal_id: deal.id, deal_name: deal.name })
    }

    case 'move_deal': {
      const { sales } = await import('../sales')
      const pipeline = sales.listPipelines().find((p) => p.id === a.pipelineId)
      const stage = pipeline?.stages.find((s) => s.id === a.stageId)
      if (!pipeline || !stage) return failed('That pipeline or stage was deleted. Choose another.')
      const deals = db.data.deals ?? []
      const fromEvent = ctx.event.deal_id ? deals.find((d) => d.id === ctx.event.deal_id && d.pipeline_id === pipeline.id) : undefined
      // A deal an earlier step of this run made, the newest first.
      const made = Object.values(ctx.outputs)
        .map((o) => (typeof o.deal_id === 'string' ? deals.find((d) => d.id === o.deal_id && d.pipeline_id === pipeline.id) : undefined))
        .filter((d): d is NonNullable<typeof d> => !!d)
        .at(-1)
      const deal =
        fromEvent ??
        made ??
        deals
          .filter((d) => d.pipeline_id === pipeline.id && d.status === 'open' && d.contact_emails.includes(email!))
          .sort((x, y) => y.created_at.localeCompare(x.created_at))[0]
      if (!deal) return skipped(`They have no open deal in ${pipeline.name}`)
      if (deal.stage_id === stage.id) return skipped(`"${deal.name}" is already in ${stage.name}`)
      sales.moveDeal(deal.id, { stageId: stage.id, pipelineId: pipeline.id }, ctx.actor)
      return done(`"${deal.name}" moved to ${stage.name}`, { deal_name: deal.name, stage: stage.name })
    }

    case 'update_field': {
      const value = mergeContact(fillStepTokens(a.value, ctx), ctx.contact!, { html: false })
      if (a.key.startsWith('custom.')) {
        const key = a.key.slice('custom.'.length)
        const field = db.getContactFields().find((f) => f.key === key)
        if (!field) return failed('That field was deleted. Choose another.')
        const { writeCustomValues } = await import('../contactFieldValues')
        const { problems } = writeCustomValues([{ email: email!, values: { [key]: value } }], { blanks: 'clear' })
        if (problems.length) return failed(problems.map((p) => p.problem).join('; '))
        return done(`${field.label} set to "${value}"`, { value })
      }
      if (!['first_name', 'last_name', 'job_title', 'company'].includes(a.key)) return failed(`${a.key} can't be set`)
      db.upsertContact(email!, { builtin: { [a.key]: value } as Partial<Record<'first_name' | 'last_name' | 'job_title' | 'company', string>> }, { create: false })
      return done(`${a.key.replace('_', ' ')} set to "${value}"`, { value })
    }

    case 'notify_team': {
      const message = fill(a.message, ctx) || `"${ctx.automation.name}" ran${ctx.email ? ` for ${ctx.email}` : ''}`
      const { notify } = await import('../notify')
      notify('automation', message, {
        ...(ctx.email ? { contactEmail: ctx.email } : {}),
        url: ctx.contact ? `/marketing/contacts?contact=${encodeURIComponent(ctx.contact.email)}` : `/sales/automations/${ctx.automation.id}`,
      })
      return done(message)
    }

    case 'webhook': {
      if (env.demoMode()) return skipped('A demo copy sends nothing to webhooks.')
      const c = ctx.contact
      const { postWebhook } = await import('./webhook')
      const result = await postWebhook(a.url, {
        automation: { id: ctx.automation.id, name: ctx.automation.name },
        trigger: ctx.event.kind,
        what: ctx.event.label,
        at: ctx.now.toISOString(),
        // What the run's earlier steps did, by step id.
        steps: ctx.outputs,
        contact: c
          ? { email: c.email, first_name: c.first_name, last_name: c.last_name, job_title: c.job_title, company: c.company, country: c.country ?? null, status: c.status, custom: c.custom ?? {} }
          : ctx.email
            ? { email: ctx.email }
            : null,
        ...(ctx.event.form_id ? { form_id: ctx.event.form_id } : {}),
        ...(ctx.event.survey_id ? { survey_id: ctx.event.survey_id } : {}),
        ...(ctx.event.sequence_id ? { sequence_id: ctx.event.sequence_id } : {}),
        ...(ctx.event.deal_id ? { deal_id: ctx.event.deal_id } : {}),
        ...(ctx.event.list_id ? { list_id: ctx.event.list_id } : {}),
      })
      return result.ok ? done(`${new URL(a.url).hostname} answered ${result.status}`, { status: result.status, body: result.body }) : failed(result.problem)
    }

    case 'find_prospects':
      return findProspects(a, ctx)

    case 'create_sequence':
      return createSequence(a, ctx)
  }
}
