// Sequences: making and editing them, enrolling people, and what the People
// tab and the contact page show. The sending itself is engine.ts, run by the
// email scheduler. Each step's emails are recorded under a hidden campaign
// row (`campaigns.sequence_id`), so tracking, unsubscribes, bounces and
// results work as they do for campaigns.

import { randomUUID } from 'node:crypto'
import { db, type DbSchema } from '../db'
import {
  BRIEF_MAX,
  defaultSettings,
  SUBJECT_MAX,
  isPersonalised,
  pendingDraft,
  type Enrollment,
  type EnrollmentView,
  type Sequence,
  type SequenceSettings,
  type SequenceStep,
  type SequenceSummary,
  type ThreadMessage,
} from '../../features/sequences/types'
import { snippet } from '../../features/sequences/quote'
import { unfilledMergeTags } from '../mergeTags'
import { aiAvailable } from '../copilot/availability'
import { isUnconfirmedGuess } from '../prospecting/types'
import { optedOutAt, signedUpSince } from '../prospecting/suppression'
import { dueAfter, firstSendable, isTimeZone, remapStep } from './schedule'
import { logActivity } from '../sales/deals'
import { notify } from '../notify'
import { emitAutomationEvent } from '../automations/events'
import { env } from '../env'
import { canSendFrom } from '../sendingDomains'
import { inboxState, sequenceRoute } from '../mailboxes/send'

const now = () => new Date().toISOString()
const normEmail = (e: string) => e.toLowerCase().trim()
/** `"Priya Raman" <priya@x.com>` or `priya@x.com` → `priya@x.com`. */
const addressOf = (from: string) => normEmail(from.match(/<([^>]+)>/)?.[1] ?? from)
/** Most people enrolled in one go. */
export const MAX_ENROLL = 5000

function seqOf(data: DbSchema, id: string): Sequence {
  const s = data.sequences?.find((x) => x.id === id)
  if (!s) throw new Error('Sequence not found')
  return s
}

const enrollmentsOf = (data: DbSchema, sequenceId: string) => (data.sequence_enrollments ?? []).filter((e) => e.sequence_id === sequenceId)

function summary(data: DbSchema, s: Sequence): SequenceSummary {
  const es = enrollmentsOf(data, s.id)
  const count = (status: Enrollment['status']) => es.filter((e) => e.status === status).length
  const sender = data.senders.find((x) => x.id === s.sender_id)
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    paused_reason: s.paused_reason,
    sender: sender ? (sender.name ? `${sender.name} <${sender.email}>` : sender.email) : null,
    steps: s.steps.length,
    enrolled: es.length,
    active: count('active'),
    replied: count('replied'),
    finished: count('finished'),
    bounced: count('bounced'),
    unsubscribed: count('unsubscribed'),
    sent: es.reduce((n, e) => n + e.sends.length, 0),
    updated_at: s.updated_at,
  }
}

function cleanSteps(steps: Array<Partial<SequenceStep>>, old: SequenceStep[] = []): SequenceStep[] {
  if (steps.length > 10) throw new Error('A sequence can have at most 10 emails.')
  return steps.map((st, i) => {
    const kept = old.find((o) => o.id === st.id)
    const delay = Math.round(Number(st.delay_days ?? (i === 0 ? 0 : 3)))
    if (!Number.isFinite(delay) || delay < 0 || delay > 90) throw new Error('Wait between 0 and 90 days between emails.')
    const subject = st.subject?.trim() ? st.subject.trim().slice(0, 200) : null
    // Only the first email can be written for each person; left out of an edit, it stays as it was.
    const personalise = i > 0 ? null : st.personalise === undefined ? (kept?.personalise ?? null) : st.personalise
    return {
      id: kept?.id ?? st.id ?? randomUUID(),
      delay_days: delay,
      subject: i === 0 ? (subject ?? '') : subject,
      body: String(st.body ?? '').slice(0, 10_000),
      ...(kept?.campaign_id ? { campaign_id: kept.campaign_id } : {}),
      ...(personalise ? { personalise: { brief: String(personalise.brief ?? '').trim().slice(0, BRIEF_MAX) } } : {}),
    }
  })
}

function cleanSettings(patch: Partial<SequenceSettings>, base: SequenceSettings): SequenceSettings {
  const s = { ...base, ...patch }
  if (!isTimeZone(s.time_zone)) throw new Error(`"${s.time_zone}" isn't a time zone.`)
  const days = [...new Set((s.days ?? []).map(Number).filter((d) => d >= 0 && d <= 6))].sort()
  const start = Math.round(Number(s.start_hour))
  const end = Math.round(Number(s.end_hour))
  if (!(start >= 0 && end <= 24 && start < end)) throw new Error('Sending hours must start before they end, between 0 and 24.')
  const cap = Math.round(Number(s.daily_cap))
  if (!(cap >= 1 && cap <= 500)) throw new Error('Emails a day must be between 1 and 500.')
  return {
    track_opens: Boolean(s.track_opens),
    track_clicks: Boolean(s.track_clicks),
    days,
    start_hour: start,
    end_hour: end,
    time_zone: s.time_zone,
    daily_cap: cap,
    signature: String(s.signature ?? '').slice(0, 2000),
    footer: String(s.footer ?? '').slice(0, 1000),
  }
}

/** Why a sequence's emails can't be merged, or null: a tag that would show, or a custom field that's gone. */
export function mergeTagProblem(data: DbSchema, s: Sequence): string | null {
  const keys = (data.contact_fields ?? []).map((f) => f.key)
  const [tag] = [...s.steps.flatMap((st) => [st.subject ?? '', st.body]), s.settings.footer].flatMap((text) => unfilledMergeTags(text, keys))
  return tag ? `Its emails use ${tag}, which isn't a contact field. Fix it or add the field, so no one gets a blank.` : null
}

/** What's missing before a sequence can send, or null when it's ready. */
export function notReady(data: DbSchema, s: Sequence): string | null {
  const sender = data.senders.find((x) => x.id === s.sender_id)
  if (!sender) return 'Choose who it sends from.'
  // Through the host's mail server the sender's domain has to be set up there; through its own mailbox it needn't be.
  if (env.sendingManaged() && sequenceRoute(sender, data).via === 'server' && !canSendFrom(sender.email)) {
    const domain = sender.email.split('@')[1] ?? sender.email
    const orDomain = `or set ${domain} up in Settings → Sending.`
    const inbox = inboxState(sender, data)
    if (inbox === 'failed') return `${domain} isn't set up to send from yet, and ${sender.email}'s inbox couldn't send. Fix its sending in Settings → Mailboxes, ${orDomain}`
    if (inbox === 'off') return `${domain} isn't set up to send from yet. Switch on sending through ${sender.email}'s mailbox in Settings → Mailboxes, ${orDomain}`
    return `${domain} isn't set up to send from yet. Connect ${sender.email}'s inbox in Settings → Mailboxes to send through its own mailbox, ${orDomain}`
  }
  if (!s.steps.length) return 'Add at least one email.'
  if (!s.steps[0].subject?.trim()) return 'The first email needs a subject.'
  // Where the AI writes each person's emails, a follow-up may be left to it entirely.
  const empty = s.steps.findIndex((st, i) => !st.body.trim() && !(i > 0 && isPersonalised(s)))
  if (empty >= 0) return `Email ${empty + 1} has no text.`
  if (!/\{\{\s*unsubscribe\s*\}\}/i.test(s.settings.footer)) return 'The last line needs the {{ unsubscribe }} link, so people can opt out.'
  if (!s.settings.days.length) return 'Choose at least one day to send on.'
  if (isPersonalised(s)) {
    const ai = aiAvailable()
    if (!ai.ok) return `Its first emails are written for each person by the AI: ${ai.reason}`
  }
  return mergeTagProblem(data, s)
}

/** What a hand-edited first email may not hold: nothing at all, or merge tags that can't be filled. */
export function checkEdit(draft: { subject: string; body: string }, fieldKeys: string[], needsSubject = true): string | null {
  if (needsSubject && !draft.subject) return 'Give it a subject.'
  if (/[\r\n]/.test(draft.subject)) return "The subject can't have a line break."
  if (draft.subject.length > SUBJECT_MAX) return `Keep the subject under ${SUBJECT_MAX} characters.`
  if (!draft.body) return 'Write the email.'
  if (draft.body.length > 10_000) return 'The email is too long.'
  const [tag] = unfilledMergeTags(`${draft.subject}\n${draft.body}`, fieldKeys)
  return tag ? `It uses ${tag}, which isn't a contact field.` : null
}

/** What the AI writes a step's email from, besides the brief. */
const draftInputs = (st: SequenceStep | undefined) => JSON.stringify([st?.subject ?? null, st?.body ?? null])

/**
 * After the steps change, each person's emails not yet sent: written again
 * where what they're written from changed (a new brief changes them all),
 * unless edited by hand; dropped once it's no longer personalised, or the
 * step is gone; and their next email gets one to write when it's just been
 * switched on.
 */
function redraft(data: DbSchema, s: Sequence, old: SequenceStep[]) {
  const on = isPersonalised(s)
  const briefChanged = JSON.stringify(old[0]?.personalise ?? null) !== JSON.stringify(s.steps[0]?.personalise ?? null)
  const changed = new Set(s.steps.filter((st) => briefChanged || draftInputs(old.find((o) => o.id === st.id)) !== draftInputs(st)).map((st) => st.id))
  const kept = new Set(s.steps.map((st) => st.id))
  for (const e of enrollmentsOf(data, s.id)) {
    if (e.claim || (e.status !== 'active' && e.status !== 'paused')) continue
    const sent = new Set(e.sends.map((x) => x.step_id))
    for (const [stepId, d] of Object.entries(e.drafts ?? {})) {
      if (sent.has(stepId)) continue
      if (!on || !kept.has(stepId)) delete e.drafts![stepId]
      else if (changed.has(stepId) && !d.edited) e.drafts![stepId] = pendingDraft()
    }
    const next = s.steps[e.next_step]?.id
    if (on && next && !e.drafts?.[next]) (e.drafts ??= {})[next] = pendingDraft()
  }
}

/** Why someone can't be emailed at all, or null when they can. */
export function whyNotEmailable(contact: DbSchema['contacts'][number], optedOut: Map<string, string>): 'bounced' | 'unsubscribed' | 'opted_out' | null {
  if (contact.status === 'bounced') return 'bounced'
  if (contact.status !== 'subscribed') return 'unsubscribed'
  const stop = db.emailStop(contact.email)
  if (!signedUpSince(stop?.at, contact.signed_up_at)) return stop?.reason === 'bounced' ? 'bounced' : 'unsubscribed'
  if (!signedUpSince(optedOut.get(contact.email), contact.signed_up_at)) return 'opted_out'
  return null
}

/** Why each address can't be enrolled, or null when it can (in this data). */
function whyNot(data: DbSchema, s: Sequence, email: string, optedOut: Map<string, string>): string | null {
  const contact = data.contacts.find((c) => c.email === email)
  if (!contact) return 'not_contact'
  const stopped = whyNotEmailable(contact, optedOut)
  if (stopped) return stopped
  if ((data.sequence_enrollments ?? []).some((e) => e.sequence_id === s.id && e.contact_email === email)) return 'already_in'
  if ((data.sequence_enrollments ?? []).some((e) => e.contact_email === email && e.status === 'active' && e.sequence_id !== s.id)) return 'in_another'
  return null
}

const read = <T>(fn: (data: DbSchema) => T): T => fn(db.data)
const write = <T>(fn: (data: DbSchema) => T): T => db.mutate(fn)

export const sequences = {
  list: (): SequenceSummary[] =>
    read((data) => (data.sequences ?? []).filter((s) => s.status !== 'archived').map((s) => summary(data, s)).sort((a, b) => b.updated_at.localeCompare(a.updated_at))),

  get: (id: string): { sequence: Sequence; summary: SequenceSummary; notReady: string | null } =>
    read((data) => {
      const s = seqOf(data, id)
      return { sequence: s, summary: summary(data, s), notReady: notReady(data, s) }
    }),

  create: (input: { name: string; senderId?: number | null; timeZone?: string }, actor: string | null): Sequence =>
    write((data) => {
      const name = input.name.trim()
      if (!name) throw new Error('Give the sequence a name.')
      const at = now()
      const tz = input.timeZone && isTimeZone(input.timeZone) ? input.timeZone : 'Europe/London'
      const sequence: Sequence = {
        id: randomUUID(),
        name: name.slice(0, 120),
        sender_id: input.senderId ?? data.senders[0]?.id ?? null,
        status: 'draft',
        paused_reason: null,
        steps: cleanSteps([
          { delay_days: 0, subject: '', body: '' },
          { delay_days: 3, subject: null, body: '' },
        ]),
        settings: defaultSettings(tz),
        guess_gate: null,
        next_slot_at: null,
        created_by: actor,
        created_at: at,
        updated_at: at,
      }
      ;(data.sequences ??= []).push(sequence)
      return sequence
    }),

  /** Changes its name, sender, emails or settings. People carry on from the same email where it's still there. */
  update: (
    id: string,
    patch: { name?: string; senderId?: number | null; steps?: Array<Partial<SequenceStep>>; settings?: Partial<SequenceSettings> },
  ): Sequence =>
    write((data) => {
      const s = seqOf(data, id)
      // Everything is worked out and checked before anything changes: the store has no rollback,
      // so a change that's refused must leave the sequence (and its people) exactly as they were.
      if (patch.name !== undefined && !patch.name.trim()) throw new Error('Give the sequence a name.')
      if (patch.senderId !== undefined && patch.senderId !== null && !data.senders.some((x) => x.id === patch.senderId)) throw new Error('Sender not found')
      const old = s.steps
      const steps = patch.steps ? cleanSteps(patch.steps, old) : old
      if (patch.steps && !steps.length) throw new Error('Add at least one email.')
      const next: Sequence = {
        ...s,
        name: patch.name !== undefined ? patch.name.trim().slice(0, 120) : s.name,
        sender_id: patch.senderId !== undefined ? patch.senderId : s.sender_id,
        settings: patch.settings ? cleanSettings(patch.settings, s.settings) : s.settings,
        steps,
      }
      const why = s.status === 'active' ? notReady(data, next) : null
      if (why) throw new Error(why)
      s.name = next.name
      s.sender_id = next.sender_id
      s.settings = next.settings
      if (patch.steps) {
        for (const e of enrollmentsOf(data, s.id)) {
          if (e.status !== 'active' && e.status !== 'paused') continue
          e.next_step = remapStep(e.next_step, old, steps)
          if (e.next_step >= steps.length) {
            e.status = 'finished'
            e.next_send_at = null
          } else if (e.status === 'active' || e.status === 'paused') {
            // A changed wait applies from their last email (or enrolling).
            e.next_send_at = dueAfter(e.sends.at(-1)?.at ?? e.enrolled_at, steps[e.next_step].delay_days)
          }
        }
        s.steps = steps
        redraft(data, s, old)
      }
      s.updated_at = now()
      return s
    }),

  /** Starts, pauses or archives it. Starting checks it's ready. */
  setStatus: (id: string, status: 'active' | 'paused' | 'archived'): Sequence =>
    write((data) => {
      const s = seqOf(data, id)
      if (status === 'active') {
        const why = notReady(data, s)
        if (why) throw new Error(why)
      }
      s.status = status
      s.paused_reason = null
      s.auto_paused = null
      s.updated_at = now()
      if (status === 'archived') {
        for (const e of enrollmentsOf(data, s.id)) {
          if (e.status !== 'active' && e.status !== 'paused') continue
          e.status = 'stopped'
          e.stop_reason = 'The sequence was archived'
          e.next_send_at = null
        }
      }
      return s
    }),

  /** Deletes a sequence nothing has been sent from (one that has sent is archived instead, to keep its history). */
  remove: (id: string) =>
    write((data) => {
      const s = seqOf(data, id)
      if (enrollmentsOf(data, id).some((e) => e.sends.length)) throw new Error('It has sent emails, so it can only be archived.')
      data.sequences = data.sequences!.filter((x) => x.id !== id)
      data.sequence_enrollments = (data.sequence_enrollments ?? []).filter((e) => e.sequence_id !== s.id)
    }),

  /**
   * Enrolls contacts (by email): each gets the first email once it's due and
   * the sequence is running. Leaves out anyone unsubscribed, bounced or opted
   * out, anyone already in it, and anyone in another running sequence.
   * `dryRun` counts without enrolling.
   */
  enroll: (id: string, emails: string[], opts: { dryRun?: boolean }, actor: string | null) => {
    const unique = [...new Set(emails.map(normEmail))]
    if (unique.length > MAX_ENROLL) throw new Error(`Enroll at most ${MAX_ENROLL.toLocaleString('en-GB')} people at a time.`)
    const run = (data: DbSchema) => {
      const s = seqOf(data, id)
      if (s.status === 'archived') throw new Error('This sequence is archived.')
      const contacts = unique.map((e) => data.contacts.find((c) => c.email === e)).filter((c): c is NonNullable<typeof c> => !!c)
      const optedOut = optedOutAt(db, contacts)
      const skipped: Record<string, number> = {}
      const ok: string[] = []
      for (const email of unique) {
        const why = whyNot(data, s, email, optedOut)
        if (why) skipped[why] = (skipped[why] ?? 0) + 1
        else ok.push(email)
      }
      if (!opts.dryRun && ok.length) {
        const at = now()
        const list = (data.sequence_enrollments ??= [])
        for (const email of ok) {
          list.push({
            id: randomUUID(),
            sequence_id: s.id,
            contact_email: email,
            status: 'active',
            stop_reason: null,
            next_step: 0,
            next_send_at: dueAfter(at, s.steps[0]?.delay_days ?? 0),
            claim: null,
            sends: [],
            attempts: 0,
            replied_at: null,
            reply: null,
            enrolled_at: at,
            enrolled_by: actor,
            ...(isPersonalised(s) ? { drafts: { [s.steps[0].id]: pendingDraft() } } : {}),
          })
        }
        s.updated_at = at
      }
      return { enrolled: ok.length, skipped }
    }
    return opts.dryRun ? read(run) : write(run)
  },

  enrollments: (id: string, status?: Enrollment['status']): EnrollmentView[] =>
    read((data) => {
      const s = seqOf(data, id)
      return enrollmentsOf(data, id)
        .filter((e) => !status || e.status === status)
        .map(({ claim: _claim, messages, ...e }) => {
          const c = data.contacts.find((x) => x.email === e.contact_email)
          return {
            ...e,
            name: [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim() || null,
            company: c?.company || null,
            guessed: c ? isUnconfirmedGuess(c as any) : false,
            next_send_at: sendableAt(e.next_send_at, s),
            unread: unreadIn(messages),
            last_message: lastMessage(messages),
          }
        })
        .sort((a, b) => b.enrolled_at.localeCompare(a.enrolled_at))
    }),

  /**
   * Pause or resume people, mark that they replied (which stops them), stop
   * them, or take them out (only before anything was sent to them).
   */
  act: (ids: string[], action: 'pause' | 'resume' | 'mark_replied' | 'stop' | 'remove') =>
    write((data) => {
      const set = new Set(ids)
      const list = data.sequence_enrollments ?? []
      const at = now()
      let changed = 0
      for (const e of list.filter((x) => set.has(x.id))) {
        const open = e.status === 'active' || e.status === 'paused'
        if (action === 'pause' && e.status === 'active') e.status = 'paused'
        else if (action === 'resume' && e.status === 'paused') {
          e.status = 'active'
          e.stop_reason = null
          if (e.next_send_at && e.next_send_at < at) e.next_send_at = at
        } else if (action === 'mark_replied' && (open || e.status === 'finished')) {
          markReplied(data, e, { at, matched_by: 'manual' })
        } else if (action === 'stop' && open) {
          e.status = 'stopped'
          e.stop_reason = 'Stopped by hand'
          e.next_send_at = null
        } else if (action === 'remove' && !e.sends.length && !e.claim) {
          data.sequence_enrollments = data.sequence_enrollments!.filter((x) => x.id !== e.id)
        } else continue
        changed++
      }
      return { changed }
    }),

  /**
   * One person's own version of one email, before it's gone: write it again,
   * or keep it as edited by hand (sent as it is, even if the step changes).
   * A follow-up that replies in the thread has no subject of its own.
   */
  draft: (enrollmentId: string, stepId: string, change: { rewrite: true } | { subject?: string; body: string }) =>
    write((data) => {
      const e = (data.sequence_enrollments ?? []).find((x) => x.id === enrollmentId)
      if (!e) throw new Error('They\'re not in this sequence any more.')
      const s = seqOf(data, e.sequence_id)
      if (!isPersonalised(s)) throw new Error("This sequence's emails aren't written for each person.")
      const index = s.steps.findIndex((st) => st.id === stepId)
      if (index < 0) throw new Error('That email has been taken out of the sequence.')
      if (index < e.next_step || e.sends.some((x) => x.step_id === stepId) || e.claim?.step_id === stepId) throw new Error('That email has already gone to them.')
      const drafts = (e.drafts ??= {})
      if ('rewrite' in change) return (drafts[stepId] = pendingDraft())
      const threaded = index > 0 && !s.steps[index].subject?.trim()
      const draft = { subject: threaded ? '' : (change.subject ?? '').trim(), body: change.body.trim() }
      const why = checkEdit(draft, (data.contact_fields ?? []).map((f) => f.key), !threaded)
      if (why) throw new Error(why)
      drafts[stepId] = { status: 'ready', ...(draft.subject ? { subject: draft.subject } : {}), body: draft.body, facts: drafts[stepId]?.facts ?? [], edited: true, at: now(), attempts: 0 }
      return drafts[stepId]
    }),

  /** A contact's sequences, for their page. */
  forContact: (email: string) =>
    read((data) =>
      (data.sequence_enrollments ?? [])
        .filter((e) => e.contact_email === normEmail(email))
        .map((e) => {
          const s = data.sequences?.find((x) => x.id === e.sequence_id)
          const answers = (e.messages ?? []).filter((m) => m.direction === 'out').map((m) => m.at)
          return {
            id: e.id,
            sequence_id: e.sequence_id,
            sequence_name: s?.name ?? 'Deleted sequence',
            /** A paused or draft sequence sends nothing, whatever the person's own status says. */
            sequence_status: s?.status ?? 'archived',
            steps: s?.steps.length ?? 0,
            status: e.status,
            stop_reason: e.stop_reason,
            sent: e.sends.length,
            next_send_at: e.status === 'active' && s?.status === 'active' ? sendableAt(e.next_send_at, s) : null,
            replied_at: e.replied_at,
            /** The last answer to their reply that went to them. */
            last_answer_at: answers.sort().at(-1) ?? null,
            enrolled_at: e.enrolled_at,
          }
        }),
    ),

  /** What a contact wrote back to their sequences, newest first: the start of each reply kept from the inbox. */
  repliesForContact: (email: string) =>
    read((data) =>
      (data.sequence_enrollments ?? [])
        .filter((e) => e.contact_email === normEmail(email))
        .flatMap((e) => {
          const name = data.sequences?.find((x) => x.id === e.sequence_id)?.name ?? 'Deleted sequence'
          const messages = e.messages ?? []
          const them = normEmail(email)
          return messages
            // Theirs only: a colleague copied into the thread isn't them.
            .filter((m) => m.direction === 'in' && addressOf(m.from) === them)
            .map((m) => ({
              /** Someone has written back since, or marked the conversation done in the Inbox. */
              answered: messages.some((o) => o.direction === 'out' && o.at > m.at) || Boolean(e.inbox_done_at && e.inbox_done_at >= m.at),
              id: m.id,
              enrollment_id: e.id,
              sequence_id: e.sequence_id,
              sequence_name: name,
              subject: m.subject,
              at: m.at,
              excerpt: m.text.replace(/\s+/g, ' ').trim().slice(0, 280),
            }))
        })
        .sort((a, b) => b.at.localeCompare(a.at)),
    ),

  /** Per email: how many it went to, and opened, clicked, replied, bounced and unsubscribed (people, bots excluded). */
  stepStats: (id: string) =>
    read((data) => {
      const s = seqOf(data, id)
      const es = enrollmentsOf(data, id)
      return s.steps.map((st, i) => {
        const rows = st.campaign_id ? data.campaign_recipients.filter((r) => r.campaign_id === st.campaign_id) : []
        return {
          step: i + 1,
          id: st.id,
          sent: rows.length,
          opened: rows.filter((r) => r.opened_at).length,
          clicked: rows.filter((r) => r.clicked_at).length,
          replied: rows.filter((r) => r.replied_at).length,
          bounced: rows.filter((r) => r.status === 'bounced_hard').length,
          unsubscribed: rows.filter((r) => r.unsubscribed_at).length,
          waiting: es.filter((e) => e.status === 'active' && e.next_step === i).length,
        }
      })
    }),
}

/** Their messages in a conversation not looked at yet. */
export const unreadIn = (messages: ThreadMessage[] | undefined) => (messages ?? []).filter((m) => m.direction === 'in' && !m.seen).length

/** A conversation's latest message, for a list. */
function lastMessage(messages: ThreadMessage[] | undefined): EnrollmentView['last_message'] {
  const m = (messages ?? []).reduce<ThreadMessage | null>((a, b) => (!a || b.at >= a.at ? b : a), null)
  return m ? { at: m.at, direction: m.direction, snippet: snippet(m.text) } : null
}

/** Where a reply from someone in a sequence is read and answered: its conversation in the inbox. */
export const conversationUrl = (enrollmentId: string) => `/sales/inbox?id=${encodeURIComponent(enrollmentId)}`

/** When an email due at `due` can go: inside the sequence's sending days and hours. */
function sendableAt(due: string | null, s: Sequence): string | null {
  if (!due) return null
  const at = firstSendable(new Date(Math.max(Date.parse(due), Date.now())), s.settings)
  return at ? at.toISOString() : due
}

/** Stops an enrollment because they replied, and notes it on the email they replied to. */
export function markReplied(data: DbSchema, e: Enrollment, reply: NonNullable<Enrollment['reply']>) {
  e.status = 'replied'
  e.replied_at = reply.at
  e.reply = reply
  e.next_send_at = null
  e.stop_reason = null
  const last = e.sends.at(-1)
  const row = last && data.campaign_recipients.find((r) => r.campaign_id === last.campaign_id && r.contact_email === e.contact_email)
  if (row) row.replied_at ??= reply.at
}

/**
 * A reply found in the sender's inbox (mailboxes/): stops their sequence,
 * notes it on their open deal, and tells the user. A reply asking not to be
 * emailed again ("stop", "unsubscribe") also unsubscribes them, as the
 * link in the email would.
 */
export function replyReceived(enrollmentId: string, reply: { at: string; matched_by: 'thread' | 'from'; stop: boolean }) {
  const done = db.mutate((data) => {
    const e = data.sequence_enrollments?.find((x) => x.id === enrollmentId)
    if (!e || e.status === 'replied') return null
    markReplied(data, e, { at: reply.at, matched_by: reply.matched_by })
    const s = data.sequences?.find((x) => x.id === e.sequence_id)
    const c = data.contacts.find((x) => x.email === e.contact_email)
    const who = [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim() || e.contact_email
    const deal = data.deals?.find((d) => d.status === 'open' && d.contact_emails.includes(e.contact_email))
    if (deal) {
      logActivity(data, {
        kind: 'email',
        deal_id: deal.id,
        company_id: deal.company_id,
        contact_email: e.contact_email,
        body: `${who} replied to "${s?.name ?? 'a sequence'}"${reply.stop ? ' asking not to be emailed again' : ''}`,
        created_by: null,
      })
    }
    return { e, who, sequence: s, lastCampaign: e.sends.at(-1)?.campaign_id }
  })
  if (!done) return
  if (reply.stop) unsubscribeOnRequest(done.e.contact_email, done.lastCampaign)
  notify(
    'sequence_reply',
    `${done.who} replied to "${done.sequence?.name ?? 'a sequence'}"${reply.stop ? ' asking not to be emailed again, so they\'re unsubscribed' : ''}`,
    { url: conversationUrl(done.e.id), contactEmail: done.e.contact_email },
  )
  // Someone asking not to be emailed again starts nothing: they're unsubscribed now.
  if (!reply.stop) {
    emitAutomationEvent({ kind: 'sequence_reply', contact_email: done.e.contact_email, sequence_id: done.e.sequence_id, label: `Replied to "${done.sequence?.name ?? 'a sequence'}"` })
  }
}

/**
 * Someone who pressed their mail app's Unsubscribe on a sequence email sent
 * through the sender's own mailbox (its opt-out is a mailto: there, read
 * from the inbox): unsubscribed as the link would, without counting as a reply.
 */
export function unsubscribedByMail(email: string, lastCampaign: number | undefined) {
  if (db.data.contacts.find((x) => x.email === email)?.status === 'unsubscribed') return
  unsubscribeOnRequest(email, lastCampaign)
}

/** A reply asking not to be emailed again: unsubscribes them, as the link in the email would. */
function unsubscribeOnRequest(email: string, lastCampaign: number | undefined) {
  db.mutate((data) => {
    const c = data.contacts.find((x) => x.email === email)
    if (c) c.status = 'unsubscribed'
  })
  db.stopEmail(email, 'unsubscribed')
  db.markRecipientUnsubscribed(email, lastCampaign)
}

/**
 * Another message from someone who'd already replied (kept in their
 * conversation by mailboxes/): tells the user, and a "stop" unsubscribes
 * them as a first reply's would.
 */
export function laterReply(enrollmentId: string, reply: { stop: boolean }) {
  const e = db.data.sequence_enrollments?.find((x) => x.id === enrollmentId)
  if (!e) return
  const s = db.data.sequences?.find((x) => x.id === e.sequence_id)
  const c = db.data.contacts.find((x) => x.email === e.contact_email)
  const who = [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim() || e.contact_email
  const stop = reply.stop && c?.status !== 'unsubscribed'
  if (stop) unsubscribeOnRequest(e.contact_email, e.sends.at(-1)?.campaign_id)
  notify('sequence_reply', `${who} wrote again about "${s?.name ?? 'a sequence'}"${stop ? ' asking not to be emailed again, so they\'re unsubscribed' : ''}`, {
    url: conversationUrl(e.id),
    contactEmail: e.contact_email,
  })
}
