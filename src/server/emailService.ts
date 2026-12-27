import { db, type RecipientRecord } from './db'
import { contactForPage } from '../features/contacts/contactFilters'
import { writeCustomValues } from './contactFieldValues'
import { sendMail } from './nodemailer'
import { encryptToken } from './crypto'
import { notify } from './notify'
import { automationsUsingList } from './automations/usage'
import { getAppUrl } from './appUrl'
import { normalizeHref } from '../features/email-builder/utils/html'
import { expandSurveyPlaceholders, referencedSurveyIds } from './surveyLinks'
import { mergeContact, unfilledMergeTags, type MergeContact } from './mergeTags'
import { AllowanceError, requireAllowance } from './allowance'
import { resumeAfterLimit, takeDailyShare } from './sendingLimits'
import { requireSendingDomain } from './sendingDomains'
import { env } from './env'
import { optedOutAt, signedUpSince } from './prospecting/suppression'
import { BOUNCE_WAIT_CAP_MS, firstBatchPassed, newHold, splitGuesses } from './guessedRecipients'
import { isUnconfirmedGuess } from './prospecting/types'
import { canonicalCountry } from './prospecting/geo'
import { prospectingRules, refreshHostRules } from './prospecting/hostRules'
import { bouncesPolledUntil, pollsBounces } from './bouncePoller'
import { isUnknownRecipient } from './providers/types'
import { htmlToText } from './providers/plainText'


/**
 * Make every `href` in a stored campaign absolute.
 *
 * The compiler normalizes on the way out, but campaigns saved before it did
 * still hold schemeless hrefs like `www.example.com`. Those are relative URLs:
 * clients refuse to linkify them, and a tracked click would 302 to
 * `Location: www.example.com`, which resolves against our own domain.
 */
function absolutizeHrefs(html: string): string {
  // `v:roundrect` is the Outlook half of a bulletproof button, which carries its
  // own href and would otherwise keep the broken URL for Word-engine clients.
  return html.replace(
    /(<(?:a|v:roundrect)\s+[^>]*?href=")([^"]*)(")/gi,
    (_m, before: string, href: string, after: string) => `${before}${normalizeHref(href)}${after}`,
  )
}

function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (m) => {
    switch (m) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#039;';
      default: return m;
    }
  });
}

/**
 * The email builder keeps its design inside the HTML as a comment, to open
 * it for editing again. It isn't part of the email: sent, it's kilobytes of
 * hidden JSON repeating the text (and, once personalised, the recipient's
 * unsubscribe link), which spam filters hold against the sender.
 */
export function withoutBuilderData(html: string): string {
  return html.replace(/[ \t]*<!-- BLOCKS_DATA: [\s\S]*? -->\n?/g, '')
}

function injectPreviewText(html: string, previewText?: string): string {
  if (!previewText) return html

  const escapedPreview = escapeHtml(previewText)
  const padding = '&nbsp;&zwnj;'.repeat(100)
  // Hidden by display alone: white, 1px or transparent text is what spam filters look for as invisible text.
  const preheader = `<div style="display: none; max-height: 0px; overflow: hidden; mso-hide: all;">${escapedPreview}${padding}</div>`

  const bodyRegex = /<body([^>]*)>/i
  if (bodyRegex.test(html)) {
    return html.replace(bodyRegex, (match) => `${match}${preheader}`)
  }
  return `${preheader}${html}`
}

export interface EmailContact {
  email: string
  attributes?: {
    FIRSTNAME?: string
    LASTNAME?: string
    JOB_TITLE?: string
    COMPANY?: string
    COUNTRY?: string
  }
  /** Custom field values by key, as typed: each is checked against its field. */
  custom?: Record<string, unknown>
}

// --- Lists ---

export async function getLists() {
  const lists = db.query(`
    SELECT l.id, l.name, l.created_at as createdAt, COUNT(lc.contact_email) as totalContacts
    FROM lists l
    LEFT JOIN list_contacts lc ON l.id = lc.list_id
    GROUP BY l.id
    ORDER BY l.id DESC
  `).all() as any[]

  // How a list was built, for showing; who was taken off stays here, as a count.
  const built = new Map(db.data.lists.map((l) => [l.id, l.built_from]))
  const withFilters = lists.map((l) => {
    const from = built.get(l.id)
    return { ...l, builtFrom: from ? { filters: from.filters, refreshedAt: from.refreshed_at, removedCount: from.removed.length } : null }
  })

  return { lists: withFilters, count: lists.length }
}

export async function getContacts(limit?: number, offset?: number) {
  // Contacts added since companies were last read get theirs (sales/companies.ts).
  const { syncCompanies } = await import('./sales/companies')
  if (syncCompanies(db.data)) db.mutate(() => {})

  const all = db.data.contacts
  const rows = limit === undefined ? all : all.slice(offset || 0, (offset || 0) + limit)
  return { contacts: rows.map(contactForPage), count: all.length }
}

export async function getListContacts(listId: number) {
  const onList = new Set(db.data.list_contacts.filter((lc) => lc.list_id == listId).map((lc) => lc.contact_email))
  const contacts = db.data.contacts.filter((c) => onList.has(c.email)).map(contactForPage)
  return { contacts, count: contacts.length }
}

export async function createList(name: string) {
  db.run('INSERT INTO lists (name, created_at) VALUES (?, ?)', [name, new Date().toISOString()])
  const id = (db.query('SELECT last_insert_rowid() as id').get() as { id: number }).id
  return { id, name }
}

export async function removeContactFromList(listId: number, email: string) {
  const id = Number(listId)
  const address = email.toLowerCase().trim()
  db.mutate((data) => {
    data.list_contacts = data.list_contacts.filter((lc) => !(Number(lc.list_id) === id && lc.contact_email.toLowerCase().trim() === address))
    // They still match, and adding new matches shouldn't undo this.
    const built = data.lists.find((l) => l.id === id)?.built_from
    if (built && !built.removed.includes(address)) built.removed.push(address)
  })
}

/** The default list: /api/subscribe adds everyone to it, and new forms start on it. */
const DEFAULT_LIST_ID = 1

/**
 * What still needs a list: a campaign reads its list as it sends (a sent one
 * too, while it's holding back guessed addresses), and forms and surveys add
 * people to theirs.
 */
function whatNeedsList(listId: number): string[] {
  const campaigns = db.data.campaigns.filter((c) => Number(c.list_id) === listId && (c.status !== 'sent' || c.guess_hold?.status === 'waiting'))
  return [
    ...(db.data.forms ?? []).filter((f) => Number(f.list_id) === listId).map((f) => `form "${f.name}"`),
    ...(db.data.surveys ?? []).filter((s) => Number(s.settings.listId) === listId).map((s) => `survey "${s.name}"`),
    ...campaigns.map((c) => `${c.status === 'sent' ? 'held' : c.status} campaign "${c.name}"`),
    ...automationsUsingList(listId).map((name) => `automation "${name}"`),
  ]
}

/** Removes a list and who's on it. The contacts stay; a list that's still needed isn't removed. */
export async function deleteList(listId: number) {
  const id = Number(listId)
  if (!db.data.lists.some((l) => l.id === id)) throw new Error("That list doesn't exist.")
  if (id === DEFAULT_LIST_ID) throw new Error("This is the default list. Sign-ups go here, so it can't be deleted.")
  // With no lists left, the next start adds the sample contacts back.
  if (db.data.lists.length === 1) throw new Error("This is your only list, so it can't be deleted.")
  const needed = whatNeedsList(id)
  if (needed.length) {
    const shown = needed.slice(0, 3).join(', ')
    const more = needed.length > 3 ? ` and ${needed.length - 3} more` : ''
    throw new Error(`This list is still in use: ${shown}${more}. Move them to another list or delete them first.`)
  }
  db.mutate((data) => {
    // Ids are never given out again: automations, and runs under way, keep bare list ids.
    data.list_id_floor = Math.max(data.list_id_floor ?? 0, ...data.lists.map((l) => Number(l.id)))
    data.lists = data.lists.filter((l) => l.id !== id)
    data.list_contacts = data.list_contacts.filter((lc) => Number(lc.list_id) !== id)
    // A new list can be given this id, and a copy of a sent campaign would send to it.
    for (const c of data.campaigns) if (Number(c.list_id) === id) c.list_id = null
  })
}

/**
 * Adds contacts to a list, creating the ones that don't exist yet. New people
 * who opted out of being contacted through MagpieCRM (the suppression list)
 * are skipped rather than added; returns how many.
 */
export async function addContactsToList(listId: number, contacts: EmailContact[]): Promise<{ added: number; skipped: number; fieldWarnings: number }> {
  const known = new Set(db.data.contacts.map((c) => c.email))
  const optedOut = optedOutAt(
    db,
    contacts
      .map((c) => ({ email: c.email.toLowerCase().trim(), first_name: c.attributes?.FIRSTNAME, last_name: c.attributes?.LASTNAME }))
      .filter((c) => !known.has(c.email)),
  )
  const insertContactStmt = db.prepare(`
    INSERT OR REPLACE INTO contacts (email, first_name, last_name, job_title, company, status, created_at)
    VALUES (?, ?, ?, ?, ?, COALESCE((SELECT status FROM contacts WHERE email = ?), 'subscribed'), ?)
  `)

  const linkContactStmt = db.prepare(`
    INSERT OR IGNORE INTO list_contacts (list_id, contact_email)
    VALUES (?, ?)
  `)

  const now = new Date().toISOString()
  let added = 0
  db.transaction(() => {
    for (const c of contacts) {
      const email = c.email.toLowerCase().trim()
      if (optedOut.has(email)) continue
      added++
      const fn = c.attributes?.FIRSTNAME || ''
      const ln = c.attributes?.LASTNAME || ''
      const jt = c.attributes?.JOB_TITLE || ''
      const comp = c.attributes?.COMPANY || ''

      insertContactStmt.run(email, fn, ln, jt, comp, email, now)
      linkContactStmt.run(listId, email)
    }
  })()
  // Not a column the write above has. As there, a value brought in wins and a blank clears nothing.
  const countries = new Map<string, string>()
  for (const c of contacts) {
    const country = String(c.attributes?.COUNTRY ?? '').trim()
    if (country) countries.set(c.email.toLowerCase().trim(), canonicalCountry(country) ?? country)
  }
  if (countries.size) {
    db.mutate((data) => {
      for (const c of data.contacts) c.country = countries.get(c.email) ?? c.country
    })
  }
  const customValues = contacts.filter((c) => c.custom && !optedOut.has(c.email.toLowerCase().trim())).map((c) => ({ email: c.email, values: c.custom! }))
  const fieldWarnings = customValues.length ? writeCustomValues(customValues, { blanks: 'keep' }).problems.length : 0
  if (optedOut.size) console.log(`[Contacts] Skipped ${optedOut.size} who opted out of being contacted`)
  return { added, skipped: optedOut.size, fieldWarnings }
}

/**
 * Puts a contact back into the subscriber pool.
 *
 * Deliberately single-contact and explicit: every other write path
 * (createContact, addContactsToList, /api/subscribe) preserves an existing
 * status so a re-import cannot resurrect people who opted out. This is the one
 * place that overrides an unsubscribe, so it stays a one-at-a-time operator
 * action rather than anything bulk.
 *
 * Only `contacts.status` changes — list membership and campaign history are
 * left exactly as they are.
 */
export async function resubscribeContact(email: string) {
  const normalized = email.toLowerCase().trim()
  const contact = db.data.contacts.find((c) => c.email === normalized)

  if (!contact) {
    throw new Error(`No contact found with email ${normalized}`)
  }

  const previousStatus = contact.status
  if (previousStatus === 'subscribed') {
    return { success: true, previousStatus, changed: false }
  }

  db.run('UPDATE contacts SET status = ? WHERE email = ?', ['subscribed', normalized])
  // Re-subscribed by hand: lifts the unsubscribe or bounce that stopped their email.
  db.clearEmailStop(normalized)

  // Consent changes are worth a trace, since nothing else records them.
  console.log(`[Contacts] Resubscribed ${normalized} (was "${previousStatus}")`)

  return { success: true, previousStatus, changed: true }
}

export async function createContact(payload: {
  email: string
  attributes?: Record<string, any>
  custom?: Record<string, unknown>
  listIds?: number[]
}) {
  const email = payload.email.toLowerCase().trim()
  const fn = payload.attributes?.FIRSTNAME || ''
  const ln = payload.attributes?.LASTNAME || ''
  const jt = payload.attributes?.JOB_TITLE || ''
  const comp = payload.attributes?.COMPANY || ''
  const now = new Date().toISOString()
  const isNewContact = !db.data.contacts.some(c => c.email === email)
  if (isNewContact && optedOutAt(db, [{ email, first_name: fn, last_name: ln }]).size) {
    throw new Error(`${email} has opted out of being contacted through MagpieCRM, so they can't be added.`)
  }

  db.transaction(() => {
    db.run(
      `INSERT OR REPLACE INTO contacts (email, first_name, last_name, job_title, company, status, created_at)
       VALUES (?, ?, ?, ?, ?, COALESCE((SELECT status FROM contacts WHERE email = ?), 'subscribed'), ?)`,
      [email, fn, ln, jt, comp, email, now]
    )

    if (payload.listIds) {
      for (const listId of payload.listIds) {
        db.run('INSERT OR IGNORE INTO list_contacts (list_id, contact_email) VALUES (?, ?)', [listId, email])
      }
    }
  })()

  const fieldProblems = payload.custom ? writeCustomValues([{ email, values: payload.custom }], { blanks: 'keep' }).problems.map((p) => p.problem) : []

  if (isNewContact) {
    notify('contact_added', `New contact added: ${email}`, { contactEmail: email })
  }

  return { email, fieldProblems }
}

export async function deleteContacts(emails: string[]) {
  db.transaction(() => {
    for (const email of emails) {
      db.run('DELETE FROM contacts WHERE email = ?', [email])
    }
  })()
  return { success: true, count: emails.length }
}

// --- Campaigns ---

export async function getCampaigns() {
  const campaigns = db.query(`
    SELECT 
      c.id, c.name, c.subject, c.preview_text as previewText, 
      c.status, c.created_at as createdAt, c.sent_at as sentAt,
      c.list_id as listId, l.name as listName,
      s.name as senderName, s.email as senderEmail
    FROM campaigns c
    LEFT JOIN lists l ON c.list_id = l.id
    LEFT JOIN senders s ON c.sender_id = s.id
    ORDER BY c.id DESC
  `).all() as any[]

  // Campaign rows with their stats, in the shape the campaign pages read.
  const formatted = await Promise.all(campaigns.map(async c => {
    const stats = await getCampaignStats(c.id)
    return {
      id: c.id,
      name: c.name,
      subject: c.subject,
      previewText: c.previewText,
      status: c.status,
      unsubscribeEnabled: c.unsubscribeEnabled,
      trackOpens: db.campaignTracksOpens(c.id),
      createdAt: c.createdAt,
      sentAt: c.sentAt,
      scheduledAt: db.campaignScheduledAt(c.id),
      dailyPacing: db.campaignPacing(c.id),
      batches: batchesOf(c.id),
      recipients: { listIds: c.listId ? [c.listId] : [] },
      sender: { name: c.senderName, email: c.senderEmail },
      statistics: {
        globalStats: stats.globalStats,
        campaignStats: []
      }
    }
  }))

  return { campaigns: formatted, count: formatted.length }
}

export async function getCampaign(id: number) {
  const c = db.query(`
    SELECT 
      c.id, c.name, c.subject, c.preview_text as previewText, 
      c.html_content as htmlContent, c.status, 
      c.created_at as createdAt, c.sent_at as sentAt,
      c.list_id as listId, l.name as listName,
      c.sender_id as senderId, s.name as senderName, s.email as senderEmail
    FROM campaigns c
    LEFT JOIN lists l ON c.list_id = l.id
    LEFT JOIN senders s ON c.sender_id = s.id
    WHERE c.id = ?
  `).get(id) as any

  // A sequence step's hidden row (its emails' tracking) isn't a campaign.
  if (c && db.data.campaigns?.find((x) => x.id === c.id)?.sequence_id) {
    throw new Error('Campaign not found')
  }
  if (!c) {
    throw new Error('Campaign not found')
  }

  const stats = await getCampaignStats(id)

  return {
    id: c.id,
    name: c.name,
    subject: c.subject,
    previewText: c.previewText,
    htmlContent: c.htmlContent,
    status: c.status,
    unsubscribeEnabled: c.unsubscribeEnabled,
    trackOpens: db.campaignTracksOpens(c.id),
    createdAt: c.createdAt,
    sentAt: c.sentAt,
    sentDate: c.sentAt, // Alias for backward compatibility
    scheduledAt: db.campaignScheduledAt(c.id),
      dailyPacing: db.campaignPacing(c.id),
      batches: batchesOf(c.id),
    /** Unverified recipients held back after a first batch, if any (guessedRecipients.ts). */
    guessHold: db.getGuessHold(c.id),
    recipients: { 
      listIds: c.listId ? [c.listId] : [],
      lists: c.listId ? [c.listId] : [], // Alias for backward compatibility
      segments: [], // Alias for backward compatibility
    },
    sender: { id: c.senderId, name: c.senderName, email: c.senderEmail },
    replyTo: c.senderEmail, // Alias for backward compatibility
    statistics: {
      globalStats: stats.globalStats,
      campaignStats: []
    }
  }
}

export async function createCampaign(payload: {
  name: string
  subject?: string
  previewText?: string
  sender?: { name?: string; email?: string; id?: number }
  htmlContent?: string
  recipients?: { listIds?: number[] }
  unsubscribeEnabled?: boolean
  /** On unless turned off, as with other email tools; the sender needs consent for it. */
  trackOpens?: boolean
}) {
  // Find or insert sender
  let senderId = payload.sender?.id || null
  if (!senderId && payload.sender?.email && payload.sender?.name) {
    const existing = db.query('SELECT id FROM senders WHERE email = ?').get(payload.sender.email) as any
    if (existing) {
      senderId = existing.id
    } else {
      db.run('INSERT INTO senders (name, email) VALUES (?, ?)', [payload.sender.name, payload.sender.email])
      senderId = (db.query('SELECT last_insert_rowid() as id').get() as { id: number }).id
    }
  }

  const listId = payload.recipients?.listIds?.[0] || null

  db.run(
    `INSERT INTO campaigns (name, subject, preview_text, html_content, list_id, sender_id, status, unsubscribe_enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    [
      payload.name,
      payload.subject || '',
      payload.previewText || null,
      payload.htmlContent || '',
      listId,
      senderId || null,
      payload.unsubscribeEnabled !== false,
      new Date().toISOString()
    ]
  )

  const id = (db.query('SELECT last_insert_rowid() as id').get() as { id: number }).id
  db.setCampaignTrackOpens(id, payload.trackOpens !== false)
  return { id }
}

export async function duplicateCampaign(id: number) {
  const campaign = await getCampaign(id)
  return createCampaign({
    name: `Copy of ${campaign.name}`,
    subject: campaign.subject,
    previewText: campaign.previewText || undefined,
    sender: {
      name: campaign.sender?.name || '',
      email: campaign.sender?.email || '',
      id: campaign.sender?.id,
    },
    htmlContent: campaign.htmlContent || '',
    recipients: campaign.recipients,
    unsubscribeEnabled: campaign.unsubscribeEnabled,
    trackOpens: campaign.trackOpens,
  })
}

/** A campaign's batches as the app speaks of them. */
const batchesOf = (id: number) => {
  const b = db.campaignBatches(id)
  return b ? { size: b.size, everyMinutes: b.every_minutes } : null
}

/** The shortest and longest wait between a campaign's batches: the scheduler looks every minute, and a week is plenty. */
const BATCH_WAIT_MINUTES = { min: 5, max: 7 * 24 * 60 }

export async function updateCampaign(id: number, payload: {
  name?: string
  subject?: string
  previewText?: string
  sender?: { name?: string; email?: string; id?: number }
  htmlContent?: string
  recipients?: { listIds: number[] }
  scheduledAt?: string
  unsubscribeEnabled?: boolean
  trackOpens?: boolean
  /** Send it a batch at a time: this many recipients, then this long a wait. Null sends it all at once again. */
  batches?: { size: number; everyMinutes: number } | null
}) {
  const existing = await getCampaign(id)
  if (existing.status === 'sent') {
    throw new Error('Cannot edit a campaign that has already been sent')
  }
  if (existing.status === 'sending') {
    throw new Error('This campaign is being sent right now, so it can\'t be changed.')
  }
  let scheduledAt: string | null = null
  if (payload.scheduledAt) {
    const at = new Date(payload.scheduledAt)
    if (Number.isNaN(at.getTime())) throw new Error('That schedule time isn\'t a valid date.')
    if (at.getTime() <= Date.now()) throw new Error('Schedule time must be in the future.')
    scheduledAt = at.toISOString()
  }

  if (payload.batches) {
    const { size, everyMinutes } = payload.batches
    if (!Number.isInteger(size) || size < 1 || size > 100_000) throw new Error('A batch must be a whole number of emails, from 1 to 100,000.')
    if (!Number.isInteger(everyMinutes) || everyMinutes < BATCH_WAIT_MINUTES.min || everyMinutes > BATCH_WAIT_MINUTES.max) {
      throw new Error('The wait between batches must be from 5 minutes to a week.')
    }
  }

  let senderId = existing.sender?.id
  if (payload.sender) {
    if (payload.sender.id) {
      senderId = payload.sender.id
    } else if (payload.sender.email) {
      const existingSender = db.query('SELECT id FROM senders WHERE email = ?').get(payload.sender.email) as any
      if (existingSender) {
        senderId = existingSender.id
      } else {
        db.run('INSERT INTO senders (name, email) VALUES (?, ?)', [payload.sender.name || '', payload.sender.email])
        senderId = (db.query('SELECT last_insert_rowid() as id').get() as { id: number }).id
      }
    }
  }

  const listId = payload.recipients?.listIds?.[0] ?? existing.recipients?.listIds?.[0] ?? null
  const name = payload.name ?? existing.name
  const subject = payload.subject ?? existing.subject
  const previewText = payload.previewText ?? existing.previewText
  const htmlContent = payload.htmlContent ?? existing.htmlContent
  const status = existing.status
  const unsubscribeEnabled = payload.unsubscribeEnabled ?? existing.unsubscribeEnabled

  db.run(
    `UPDATE campaigns 
     SET name = ?, subject = ?, preview_text = ?, html_content = ?, list_id = ?, sender_id = ?, status = ?, unsubscribe_enabled = ?
     WHERE id = ?`,
    [name, subject, previewText, htmlContent, listId, senderId, status, unsubscribeEnabled, id]
  )
  if (payload.trackOpens !== undefined) db.setCampaignTrackOpens(id, payload.trackOpens)
  if (payload.batches !== undefined) db.setCampaignBatches(id, payload.batches ? { size: payload.batches.size, every_minutes: payload.batches.everyMinutes } : null)
  // Sent by the email scheduler once due (emailScheduler.ts).
  if (scheduledAt) db.setCampaignSchedule(id, scheduledAt)

  return { id }
}

/** Takes a scheduled campaign off the schedule, back to a draft. */
export async function unscheduleCampaign(id: number) {
  const existing = await getCampaign(id)
  if (existing.status !== 'scheduled') throw new Error('This campaign isn\'t scheduled.')
  db.setCampaignSchedule(id, null)
  return { id }
}

export async function deleteCampaign(id: number) {
  if (db.data.campaigns?.find((c) => c.id === id)?.sequence_id) throw new Error('Campaign not found')
  db.run('DELETE FROM campaigns WHERE id = ?', [id])
  return { success: true }
}

/**
 * Sends a campaign to its list. `resume` finishes one the server stopped in
 * the middle of sending. Anyone it already went to is skipped, so a campaign
 * never reaches the same person twice. Unconfirmed prospected addresses past
 * a first batch are held back (guessedRecipients.ts); `releaseGuesses` sends
 * those of a sent campaign.
 */
export async function sendCampaign(id: number, opts: { resume?: boolean; releaseGuesses?: boolean } = {}) {
  const campaign = await getCampaign(id)
  const releasing = Boolean(opts.releaseGuesses)
  const hold = db.getGuessHold(id)
  if (releasing) {
    if (campaign.status !== 'sent' || !hold || hold.status === 'released') throw new Error('This campaign has nobody held back to send to.')
  } else if (campaign.status === 'sent') throw new Error('This campaign has already been sent.')
  if (campaign.status === 'sending' && !opts.resume) throw new Error('This campaign is already being sent.')
  const listId = campaign.recipients?.listIds?.[0]
  if (!listId) {
    throw new Error('No contact list associated with this campaign')
  }

  // Get active subscribed contacts
  const subscribed = db.query(`
    SELECT c.email, c.first_name, c.last_name
    FROM contacts c
    JOIN list_contacts lc ON c.email = lc.contact_email
    WHERE lc.list_id = ? AND c.status = 'subscribed'
  `).all(listId) as any[]

  // People who opted out of being contacted through MagpieCRM aren't sent to,
  // unless they've signed themselves up since.
  const optedOut = optedOutAt(db, subscribed)
  // Nor anyone who unsubscribed, complained or hard-bounced before (kept if
  // their contact was deleted and re-imported), unless they signed up since.
  const contacts = subscribed.filter((c) => {
    const signedUp = db.getContact(c.email)?.signed_up_at
    return signedUpSince(optedOut.get(c.email), signedUp) && signedUpSince(db.emailStop(c.email)?.at, signedUp)
  })
  const skippedOptOuts = subscribed.length - contacts.length
  if (subscribed.length > 0 && contacts.length === 0) {
    throw new Error(
      `Campaign not sent: all ${subscribed.length} subscribed contact${subscribed.length === 1 ? ' has' : 's have'} opted out, unsubscribed or bounced before.`,
    )
  }

  if (subscribed.length === 0) {
    // Previously this marked the campaign 'sent' and returned success, so a
    // campaign that reached nobody was indistinguishable from one that worked.
    // Refuse instead, and leave the campaign in its current status so it can be
    // resent once the list is fixed. Nothing about the contacts is modified.
    const memberEmails = new Set(
      db.data.list_contacts.filter((lc) => lc.list_id === listId).map((lc) => lc.contact_email),
    )
    const members = db.data.contacts.filter((c) => memberEmails.has(c.email))

    if (members.length === 0) {
      throw new Error(
        `Campaign not sent: the selected list is empty. Add contacts to it and try again.`,
      )
    }

    const byStatus = members.reduce<Record<string, number>>((acc, c) => {
      const key = c.status || 'unknown'
      acc[key] = (acc[key] || 0) + 1
      return acc
    }, {})
    const breakdown = Object.entries(byStatus)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')

    throw new Error(
      `Campaign not sent: none of the ${members.length} contact${members.length === 1 ? '' : 's'} ` +
        `in this list are subscribed (${breakdown}). Only subscribed contacts receive campaigns.`,
    )
  }

  // Anyone it already went to (a resumed send, or a second press of Send) is skipped.
  const alreadySent = db.campaignRecipientEmails(id)
  const rules = prospectingRules()
  const { send: wanted, held, firstBatch, startHold } = splitGuesses(
    contacts.filter((c) => !alreadySent.has(c.email)),
    hold,
    releasing,
    rules.firstBatch,
  )
  // Sent in batches, when its sender chose that (ScheduleDrawer): this run
  // takes one batch, and the campaign goes back on the schedule for the next.
  const batches = releasing ? null : db.campaignBatches(id)
  const thisBatch = batches ? wanted.slice(0, batches.size) : wanted
  const nextBatches = wanted.slice(thisBatch.length)
  // Through the host's mail server, only as many as today's sending limit has
  // room for go now (sendingLimits.ts); the rest follow from tomorrow.
  const { send: toSend, later: pastLimit } = takeDailyShare(thisBatch)
  const later = [...pastLimit, ...nextBatches]

  // A plan's email allowance: the whole campaign must fit, rather than stopping halfway.
  requireAllowance('emailsSent', toSend.length, 'Sending this campaign')

  const senderEmail = campaign.sender?.email
  const senderName = campaign.sender?.name
  const from = senderName ? `"${senderName}" <${senderEmail}>` : senderEmail

  // Track recipients in the log
  const logRecipientStmt = db.prepare(`
    INSERT OR REPLACE INTO campaign_recipients (campaign_id, contact_email, status)
    VALUES (?, ?, 'sent')
  `)

  const appUrl = await getAppUrl()
  // When the host runs sending, every campaign carries an unsubscribe link.
  const unsubscribeEnabled = campaign.unsubscribeEnabled !== false || env.sendingManaged()
  // The open-tracking image, only when the campaign has it on (the sender's consent to get).
  const trackOpens = db.campaignTracksOpens(id)

  // A contact tag we can't fill in (a field that doesn't exist, or a tag
  // written some way we can't read) would reach every recipient as written.
  const customKeys = (db.data.contact_fields ?? []).map((f) => f.key)
  const unfilled = [...new Set([campaign.subject, campaign.previewText, withoutBuilderData(campaign.htmlContent ?? '')].flatMap((text) => unfilledMergeTags(text ?? '', customKeys)))]
  if (unfilled.length) {
    throw new Error(
      `Campaign not sent: ${unfilled.length === 1 ? 'a merge tag' : `${unfilled.length} merge tags`} in it can't be filled in and would show as written: ${unfilled.slice(0, 3).join(', ')}${unfilled.length > 3 ? '…' : ''}. ` +
        'The contact tags are first_name, last_name, company, email and custom.<field>. Fix it in the editor, then send again.',
    )
  }

  // Survey blocks link to a survey; sending links to a draft or deleted one
  // would give every recipient a "not found" page.
  for (const surveyId of referencedSurveyIds(campaign.htmlContent)) {
    const survey = db.getSurvey(surveyId)
    if (!survey) throw new Error('Campaign not sent: it links to a survey that no longer exists. Update the survey block and try again.')
    if (survey.status !== 'published') {
      throw new Error(`Campaign not sent: the survey "${survey.name}" isn't published. Publish it, then send again.`)
    }
  }

  // A sender whose domain isn't set up for sending (one that sends its sequences through its
  // own mailbox): the campaign waits for the domain, rather than failing at every recipient.
  if (senderEmail) {
    try {
      requireSendingDomain(senderEmail)
    } catch (err) {
      throw new Error(`Campaign not sent: ${(err as Error).message}`)
    }
  }

  // Everything above passed: claim it. From here it's 'sending', which a
  // scheduled send and a manual one can't both do (db.claimCampaignForSending).
  if (!db.claimCampaignForSending(id, { resume: opts.resume, release: releasing })) throw new Error('This campaign is already being sent.')
  // The first batch is judged on those of it that went: today's limit may have left some for later.
  if (startHold) db.setGuessHold(id, newHold(later.length ? toSend.filter(isUnconfirmedGuess).length : firstBatch, held.length, rules))

  try {
    for (const contact of toSend) {
      const email = contact.email
      const firstName = contact.first_name || ''
      const lastName = contact.last_name || ''
      const company = contact.company || ''

      const personalize = (text: string, isHtml: boolean) =>
        mergeContact(text, { email, first_name: firstName, last_name: lastName, company, custom: contact.custom }, { html: isHtml })

      // Personalize variables in subject (plain text - no HTML escape needed)
      let personalizedSubject = personalize(campaign.subject, false)

      // Personalize variables in HTML (escaped to prevent Stored XSS)
      let personalizedHtml = personalize(withoutBuilderData(campaign.htmlContent), true)

      if (campaign.previewText) {
        const personalizedPreview = personalize(campaign.previewText, false)
        personalizedHtml = injectPreviewText(personalizedHtml, personalizedPreview)
      }

      // The open-tracking image, with an encrypted token, inside <body> if present, otherwise appended.
      if (trackOpens) {
        const openToken = encryptToken({ email, campaignId: id })
        const pixelUrl = `${appUrl}/api/track/open?t=${encodeURIComponent(openToken)}`
        const trackingPixel = `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0" />`
        const bodyCloseRegex = /<\/body>/i
        if (bodyCloseRegex.test(personalizedHtml)) {
          personalizedHtml = personalizedHtml.replace(bodyCloseRegex, (match: string) => `${trackingPixel}${match}`)
        } else {
          personalizedHtml += trackingPixel
        }
      }

      // Append unsubscribe link using encrypted token
      const unsubToken = encryptToken({ email, campaignId: id })
      const unsubscribeUrl = `${appUrl}/api/unsubscribe?t=${encodeURIComponent(unsubToken)}`
      if (unsubscribeEnabled) {
        personalizedHtml = personalizedHtml.replace(/\{\{\s*unsubscribe\s*\}\}/gi, unsubscribeUrl)

        // Unless the design already links to it, add the link at the very bottom.
        if (!personalizedHtml.includes(unsubscribeUrl)) {
          const footer = `
            <div style="text-align: center; margin-top: 30px; font-size: 12px; color: #666;">
              Sent by ${escapeHtml(senderName || senderEmail || '')}. Don't want these emails?
              <a href="${unsubscribeUrl}" style="color: #666; text-decoration: underline;">Unsubscribe</a>
            </div>
          `
          personalizedHtml = /<\/body>/i.test(personalizedHtml)
            ? personalizedHtml.replace(/<\/body>/i, (m: string) => `${footer}${m}`)
            : personalizedHtml + footer
        }
      } else {
        personalizedHtml = personalizedHtml.replace(/\{\{\s*unsubscribe\s*\}\}/gi, '#')
      }

      // Per-recipient survey links, so answers are tied to this contact.
      personalizedHtml = expandSurveyPlaceholders(personalizedHtml, { appUrl, email, campaignId: id })

      // Absolutize before tokenizing, so the URL baked into the click token (and
      // therefore the eventual 302 Location) is a real absolute URL.
      personalizedHtml = absolutizeHrefs(personalizedHtml)

      // Rewrite all href links to track clicks with encrypted token
      const hrefRegex = /<a\s+(?:[^>]*?\s+)?href="([^"]*)"/gi
      personalizedHtml = personalizedHtml.replace(hrefRegex, (match: string, p1: string) => {
        // Survey links stay direct (shorter URLs, no extra redirect); the survey
        // page records the click itself via db.recordClick.
        if (p1.startsWith('#') || p1.startsWith('mailto:') || p1.includes('api/unsubscribe') || p1.startsWith(`${appUrl}/s/`)) {
          return match
        }
        const clickToken = encryptToken({ email, campaignId: id, url: p1 })
        const trackUrl = `${appUrl}/api/track/click?t=${encodeURIComponent(clickToken)}`
        // Target the href attribute itself — a bare `replace(p1, ...)` would hit
        // the first occurrence of the URL anywhere in the tag (a preceding
        // style/class value), corrupting the anchor instead of retargeting it.
        return match.replace(`href="${p1}"`, `href="${trackUrl}"`)
      })

      // A link no person can see or click, before </body>: security scanners
      // follow every link, so following this one gives them away and their
      // clicks aren't counted as the recipient's (clickFilter.ts). Hidden by
      // display alone (zero-size text reads as invisible text to spam
      // filters), and left out of the plain-text part (plainText.ts).
      const trapToken = encryptToken({ email, campaignId: id, trap: 1 })
      const trapLink = `<a href="${appUrl}/api/track/click?t=${encodeURIComponent(trapToken)}" aria-hidden="true" tabindex="-1" style="display:none;mso-hide:all"></a>`
      personalizedHtml = /<\/body>/i.test(personalizedHtml)
        ? personalizedHtml.replace(/<\/body>/i, (end: string) => `${trapLink}${end}`)
        : personalizedHtml + trapLink


      try {
        await sendMail({
          from,
          to: email,
          subject: personalizedSubject,
          html: personalizedHtml,
          // Sent with every provider: HTML alone scores worse with spam filters (plainText.ts).
          text: htmlToText(personalizedHtml),
          campaignId: id,
          // One-click unsubscribe in the mail client (List-Unsubscribe), which Gmail and Yahoo require of bulk senders.
          ...(unsubscribeEnabled ? { unsubscribeUrl } : {}),
        })
        logRecipientStmt.run(id, email)
      } catch (err) {
        // Out of allowance isn't the recipient's fault: stop, without marking anyone bounced.
        if (err instanceof AllowanceError) throw err
        console.error(`Failed to send campaign email to ${email}:`, err)
        // A failed attempt for this campaign; the next one tries again...
        db.run(
          `INSERT OR REPLACE INTO campaign_recipients (campaign_id, contact_email, status)
           VALUES (?, ?, 'bounced_soft')`,
          [id, email]
        )
        // ...unless the address doesn't exist: then it's a hard bounce, and they aren't emailed again.
        if (isUnknownRecipient(err)) db.updateRecipientBounceStatus(email, 'hard', String(id))
      }
    }
  } catch (err) {
    // Stopped partway: back to a draft (or, sending held-back recipients, to
    // sent). Sending again skips everyone it reached.
    if (releasing) db.restoreSent(id)
    else db.releaseCampaign(id)
    throw err
  }

  const plural = (n: number) => `${n} recipient${n === 1 ? '' : 's'}`
  if (later.length && !releasing) {
    // People still to go: back on the schedule, when sending it again skips
    // everyone it has reached. Tomorrow where today's limit was reached,
    // else when its next batch is due.
    const byBatch = batches && !pastLimit.length ? batches : null
    const resumeAt = byBatch ? new Date(Date.now() + byBatch.every_minutes * 60_000).toISOString() : resumeAfterLimit()
    const started = !db.campaignPacing(id)
    db.paceCampaign(id, resumeAt, { left: later.length, sent: alreadySent.size + toSend.length })
    // Said once for a campaign in batches, not after every one of them.
    if (byBatch) {
      if (started) {
        notify('campaign_sent', `"${campaign.name}" has started sending: ${plural(toSend.length)} in its first batch, the other ${later.length} in batches of ${byBatch.size} after it.`, {
          url: `/marketing/campaigns/${id}`,
        })
      }
    } else {
      notify(
        'campaign_sent',
        toSend.length
          ? `"${campaign.name}" sent to ${plural(toSend.length)} today. The other ${later.length} follow from tomorrow, as your daily sending limit allows.`
          : `"${campaign.name}" starts sending tomorrow: today's sending limit is used up.`,
        { url: `/marketing/campaigns/${id}` },
      )
    }
    return {
      success: true,
      sentCount: toSend.length,
      skippedOptOuts,
      heldBack: held.length,
      later: later.length,
      resumeAt,
      ...(byBatch ? { batches: { size: byBatch.size, everyMinutes: byBatch.every_minutes } } : {}),
    }
  }

  // Spread over days by the daily limit: the notice counts everyone it reached, not only today's.
  const reached = db.campaignPacing(id) ? alreadySent.size + toSend.length : toSend.length
  db.run("UPDATE campaigns SET status = 'sent', sent_at = ? WHERE id = ?", [releasing ? (campaign.sentAt ?? new Date().toISOString()) : new Date().toISOString(), id])
  db.clearCampaignPacing(id)
  // Held-back addresses the limit left for tomorrow stay held, and are looked at again then.
  if (releasing) db.setGuessHold(id, later.length ? { ...hold!, held: later.length, release_at: resumeAfterLimit() } : { ...hold!, status: 'released' })

  notify(
    'campaign_sent',
    releasing
      ? `"${campaign.name}" finished sending to the ${plural(toSend.length)} held back`
      : `"${campaign.name}" finished sending to ${plural(reached)}` +
          (skippedOptOuts ? ` (${skippedOptOuts} skipped: they opted out, unsubscribed or bounced before)` : '') +
          (held.length
            ? `. ${held.length} more with unverified addresses follow once the first ${firstBatch || hold?.first_batch || 'few'} show how many bounce`
            : ''),
    { url: `/marketing/campaigns/${id}` },
  )

  return { success: true, sentCount: toSend.length, skippedOptOuts, heldBack: held.length, later: releasing ? later.length : 0, resumeAt: null as string | null }
}

/**
 * Whether bounces for mail sent before `releaseAt` have arrived. From a host's
 * mail server (SENDING_MANAGED), once the host has passed on every event it
 * has for this copy; from Cloudflare, once the poller has read past that time.
 * Webhook providers push as they learn, so the wait itself is all there is.
 * After BOUNCE_WAIT_CAP_MS, yes regardless.
 */
export async function bouncesCaughtUp(releaseAt: string, now: Date): Promise<boolean> {
  if (now.getTime() - Date.parse(releaseAt) > BOUNCE_WAIT_CAP_MS) return true
  if (env.sendingManaged() && env.prospectingManaged()) {
    const answer = await refreshHostRules()
    return answer !== null && !answer.eventsPending
  }
  if (await pollsBounces()) return (bouncesPolledUntil() ?? '') >= releaseAt
  return true
}

/**
 * Held-back unconfirmed recipients whose wait is over (guessedRecipients.ts):
 * sent if the first batch bounced little enough, otherwise kept back and the
 * user told. Run by the email scheduler.
 */
export async function settleHeldGuesses(now = new Date()) {
  for (const id of db.campaignsWithHeldGuessesDue(now)) {
    const hold = db.getGuessHold(id)!
    // Judged only once the first batch's bounces are in; checked again next minute.
    if (!(await bouncesCaughtUp(hold.release_at, now))) continue
    const name = db.data.campaigns.find((c) => c.id === id)?.name ?? `#${id}`
    const hardBounces = db.unconfirmedHardBounces(id)
    const url = `/marketing/campaigns/${id}`
    if (!firstBatchPassed(hold, hardBounces)) {
      db.setGuessHold(id, { ...hold, status: 'stopped', hard_bounces: hardBounces })
      notify(
        'campaign_failed',
        `"${name}": ${hardBounces} of the first ${hold.first_batch} unverified addresses bounced, so the other ${hold.held} weren't sent.`,
        { url },
      )
      continue
    }
    db.setGuessHold(id, { ...hold, hard_bounces: hardBounces })
    try {
      await sendCampaign(id, { releaseGuesses: true })
    } catch (err: any) {
      db.setGuessHold(id, { ...hold, status: 'stopped', hard_bounces: hardBounces })
      notify('campaign_failed', `"${name}": the ${hold.held} held-back recipients couldn't be sent: ${err?.message ?? 'unknown error'}`, { url })
    }
  }
}

export async function sendTestEmail(payload: {
  sender: { name: string; email: string }
  to: string[]
  subject: string;
  htmlContent: string;
  previewText?: string;
}) {
  const from = payload.sender.name ? `"${payload.sender.name}" <${payload.sender.email}>` : payload.sender.email

  for (const recipient of payload.to) {
    // Lookup recipient in contacts table to use real data for the test email if available
    const normalizedEmail = recipient.toLowerCase().trim()
    const contact = db.data.contacts.find(c => c.email === normalizedEmail) || ({} as any)
    const { subject, html } = await renderTestCopy(payload, recipient, contact)

    await sendMail({
      from,
      to: recipient,
      subject: testSubject(subject),
      html,
    })
  }

  return { success: true }
}

/**
 * A test email's subject, marked as a test here and only here. A leading mark
 * the caller already added (a page loaded before this) isn't doubled.
 */
export function testSubject(subject: string) {
  const rest = subject.replace(/^\s*(\[TEST\]\s*)+/i, '').trim()
  return `[TEST] ${rest || 'No subject'}`
}

/**
 * An email as a test sends it to `recipient`: `contact`'s details where it
 * has them, stand-ins where not, and the unsubscribe and survey links made
 * safe for a test.
 */
export async function renderTestCopy(
  payload: { subject: string; htmlContent: string; previewText?: string },
  recipient: string,
  contact: Omit<MergeContact, 'email'>,
) {
  const personalize = (text: string, isHtml: boolean) =>
    mergeContact(
      text,
      { email: recipient, first_name: contact.first_name || 'TestFirstName', last_name: contact.last_name || 'TestLastName', company: contact.company || 'TestCompany', custom: contact.custom },
      { html: isHtml, customFallback: (key) => `Test${key}` },
    )

  const subject = personalize(payload.subject, false)
  let htmlWithVars = personalize(withoutBuilderData(payload.htmlContent), true)

  // A test send has no campaign to unsubscribe from, but the token must still
  // go — left in place it ships as a literal `href="{{ unsubscribe }}"`, which
  // is not a valid URL and de-anchors the link in the client.
  htmlWithVars = absolutizeHrefs(htmlWithVars.replace(/\{\{\s*unsubscribe\s*\}\}/gi, '#'))
  // Test survey links work end to end (even for drafts) but are flagged, so
  // they never touch contacts or results.
  htmlWithVars = expandSurveyPlaceholders(htmlWithVars, { appUrl: await getAppUrl(), email: recipient.toLowerCase().trim(), campaignId: null, test: true })

  const html = payload.previewText ? injectPreviewText(htmlWithVars, personalize(payload.previewText, false)) : htmlWithVars
  return { subject, html }
}

// --- Analytics ---

/** What happened to one recipient, in order of how far they got. */
export type RecipientOutcome = 'complained' | 'unsubscribed' | 'bounced' | 'clicked' | 'opened' | 'sent'

function recipientOutcome(r: RecipientRecord): RecipientOutcome {
  if (r.complained_at) return 'complained'
  if (r.status === 'unsubscribed') return 'unsubscribed'
  if (r.status === 'bounced_hard' || r.status === 'bounced_soft') return 'bounced'
  if (r.clicked_at || r.status === 'clicked') return 'clicked'
  if (r.opened_at || r.status === 'opened') return 'opened'
  return 'sent'
}

const wasOpened = (r: RecipientRecord) => Boolean(r.opened_at || r.clicked_at || r.status === 'opened' || r.status === 'clicked')
const wasClicked = (r: RecipientRecord) => Boolean(r.clicked_at || r.status === 'clicked')
// Rows from before counts were kept count their first open or click once.
const openCount = (r: RecipientRecord) => r.opens ?? (wasOpened(r) ? 1 : 0)
const clickCount = (r: RecipientRecord) => r.clicks ?? (wasClicked(r) ? 1 : 0)

export async function getCampaignStats(id: number) {
  const rows = db.data.campaign_recipients.filter((r) => r.campaign_id == id)
  const count = (test: (r: RecipientRecord) => boolean) => rows.filter(test).length

  const sent = rows.length
  const softBounces = count((r) => r.status === 'bounced_soft')
  const hardBounces = count((r) => r.status === 'bounced_hard')
  const delivered = sent - softBounces - hardBounces
  const opened = count(wasOpened)
  const clicked = count(wasClicked)
  const complaints = count((r) => Boolean(r.complained_at))
  const unsubscribed = count((r) => r.status === 'unsubscribed' && !r.complained_at)
  const rate = (n: number) => (delivered > 0 ? parseFloat(((n / delivered) * 100).toFixed(2)) : 0)

  return {
    globalStats: {
      sent,
      delivered,
      uniqueOpens: opened,
      uniqueClicks: clicked,
      totalOpens: rows.reduce((n, r) => n + openCount(r), 0),
      totalClicks: rows.reduce((n, r) => n + clickCount(r), 0),
      /** Clicks from security scanners and scripts (clickFilter.ts), left out of every click figure. */
      automatedClicks: rows.reduce((n, r) => n + (r.bot_clicks ?? 0), 0),
      /** Opens (image loads) from scanners and scripts, left out of every open figure. */
      automatedOpens: rows.reduce((n, r) => n + (r.bot_opens ?? 0), 0),
      softBounces,
      hardBounces,
      unsubscribed,
      complaints,
      openRate: rate(opened),
      clickRate: rate(clicked),
      // Older names the campaign pages and tools still read.
      uniqueViews: opened,
      viewed: opened,
      clickers: clicked,
      unsubscriptions: unsubscribed,
    },
  }
}

/**
 * Who a sent campaign reached and what each of them did, plus clicks per
 * link. Opens are counted when the email's images load, so they are a lower
 * bound where images are blocked and run high where a mail app loads them
 * automatically; clicks are the firmer signal.
 */
export async function getCampaignActivity(id: number) {
  const rows = db.data.campaign_recipients.filter((r) => r.campaign_id == id)
  const contacts = new Map(db.data.contacts.map((c) => [c.email, c]))

  const recipients = rows.map((r) => {
    const contact = contacts.get(r.contact_email)
    const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(' ')
    return {
      email: r.contact_email,
      name: name || null,
      company: contact?.company || null,
      outcome: recipientOutcome(r),
      bounce: r.status === 'bounced_hard' ? ('hard' as const) : r.status === 'bounced_soft' ? ('soft' as const) : null,
      sentAt: r.sent_at ?? null,
      openedAt: r.opened_at ?? null,
      lastOpenedAt: r.last_opened_at ?? r.opened_at ?? null,
      opens: openCount(r),
      clickedAt: r.clicked_at ?? null,
      clicks: clickCount(r),
      automatedClicks: r.bot_clicks ?? 0,
      automatedOpens: r.bot_opens ?? 0,
      links: Object.entries(r.links ?? {})
        .map(([url, clicks]) => ({ url, clicks }))
        .sort((a, b) => b.clicks - a.clicks),
      bouncedAt: r.bounced_at ?? null,
      unsubscribedAt: r.unsubscribed_at ?? r.complained_at ?? null,
    }
  })

  const byLink = new Map<string, { url: string; clicks: number; people: number }>()
  for (const r of rows) {
    for (const [url, clicks] of Object.entries(r.links ?? {})) {
      const link = byLink.get(url) ?? { url, clicks: 0, people: 0 }
      link.clicks += clicks
      link.people += 1
      byLink.set(url, link)
    }
  }
  const links = [...byLink.values()].sort((a, b) => b.people - a.people || b.clicks - a.clicks)

  return { recipients, links }
}

// --- Senders ---

export async function getSenders() {
  const senders = db.query('SELECT id, name, email FROM senders').all() as any[]
  // Add active: true property for backward compatibility
  const formatted = senders.map(s => ({ ...s, active: true }))
  return { senders: formatted }
}

/**
 * A sender needn't be on a domain set up for sending: its sequences can go
 * through its own mailbox once that checks out (mailboxes/send.ts), and a
 * campaign from it waits for the domain (sendCampaign). Nothing goes out as
 * an address that hasn't proved it's theirs either way.
 */
export async function createSender(name: string, email: string) {
  const existing = db.query('SELECT id FROM senders WHERE LOWER(email) = ?').get(email.toLowerCase()) as any
  if (existing) {
    throw new Error('A sender with this email already exists')
  }
  db.run('INSERT INTO senders (name, email) VALUES (?, ?)', [name, email])
  const newSender = db.data.senders[db.data.senders.length - 1]
  return { success: true, sender: newSender }
}

export async function updateSender(id: number, name: string, email: string) {
  const existing = db.data.senders.find(s => s.id === id)
  if (!existing) {
    throw new Error('Sender not found')
  }
  // Check email uniqueness (exclude self)
  const conflict = db.data.senders.find(s => s.email.toLowerCase() === email.toLowerCase() && s.id !== id)
  if (conflict) {
    throw new Error('Another sender with this email already exists')
  }
  db.run('UPDATE senders SET name = ?, email = ? WHERE id = ?', [name, email, id])
  return { success: true }
}

export async function deleteSender(id: number) {
  // Don't delete if it's the only sender
  if (db.data.senders.length <= 1) {
    throw new Error('Cannot delete the last remaining sender')
  }
  db.run('DELETE FROM senders WHERE id = ?', [id])
  return { success: true }
}
