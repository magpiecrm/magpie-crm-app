import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Field, FieldGrid, INPUT_CLASS } from '../../../components/ui/Field'
import { Notice } from '../../../components/ui/Notice'
import { Select } from '../../../components/ui/Select'
import type { AutomationOptions } from '../describe'
import { BUILTIN_FIELDS, MAX_PROSPECTS_PER_RUN, WAIT_UNITS, type AutomationAction, type WaitUnit } from '../types'
import { tokenFor, type ValueOption } from '../flow'
import { IcpFromWords } from './IcpFromWords'
import { InsertValue } from './ValuePicker'
import { ListSelect } from './TriggerFields'

/** What a new list is called until it's changed. */
const NEW_LIST_NAME = 'Prospects {{ trigger.date }}'
const MERGE_HINT = 'Use Insert a value for their details or what an earlier step did.'
const DUE_CHOICES: Array<[string, number | null]> = [
  ['No due date', null],
  ['The same day', 0],
  ['The next day', 1],
  ['In 2 days', 2],
  ['In 3 days', 3],
  ['In a week', 7],
  ['In 2 weeks', 14],
]

/** A step's own fields. `values`: what its texts can use (fields, the trigger, earlier steps). */
/** What a field still needs, right under it. */
function NeedsText({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-[13px] font-medium text-amber-800 dark:text-amber-300">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {children}
    </span>
  )
}

export function ActionFields({
  action: a,
  options,
  onChange,
  values,
  made = [],
}: {
  action: AutomationAction
  options?: AutomationOptions
  onChange: (a: AutomationAction) => void
  values: ValueOption[]
  /** Sequences an earlier Create a sequence step makes, for Add to a sequence to pick. */
  made?: Array<{ id: string; label: string }>
}) {
  const add = (text: string, key: string) => `${text}${text && !/\s$/.test(text) ? ' ' : ''}${tokenFor(key)}`
  switch (a.kind) {
    case 'wait':
      return (
        <FieldGrid cols={3}>
          <Field label="For">
            <input type="number" min={1} value={a.amount} onChange={(e) => onChange({ ...a, amount: Math.max(1, Math.round(Number(e.target.value) || 1)) })} className={INPUT_CLASS} />
          </Field>
          <Field label="Unit">
            <Select value={a.unit} onChange={(e) => onChange({ ...a, unit: e.target.value as WaitUnit })} className={INPUT_CLASS}>
              {WAIT_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </Select>
          </Field>
        </FieldGrid>
      )

    case 'add_to_list':
    case 'remove_from_list':
      return (
        <FieldGrid>
          <Field label="List">
            <ListSelect value={a.listId} onChange={(listId) => onChange({ ...a, listId })} options={options} />
          </Field>
        </FieldGrid>
      )

    case 'enroll_sequence':
      return (
        <FieldGrid>
          <Field label="Sequence" hint="Not if they've unsubscribed, bounced, or are in another running sequence.">
            <Select value={a.sequenceId} onChange={(e) => onChange({ ...a, sequenceId: e.target.value })} className={INPUT_CLASS}>
              <option value="">Choose a sequence…</option>
              {made.length > 0 && (
                <optgroup label="Made earlier in this flow">
                  {made.map((m) => (
                    <option key={m.id} value={`step:${m.id}`}>
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Sequences you have">
                {options?.sequences.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.status === 'active' ? '' : ` (${s.status})`}
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
        </FieldGrid>
      )

    case 'send_email':
      return (
        <div className="space-y-4">
          <div className="space-y-4">
            <Field label="From">
              <Select value={a.senderId === null ? '' : String(a.senderId)} onChange={(e) => onChange({ ...a, senderId: e.target.value ? Number(e.target.value) : null })} className={INPUT_CLASS}>
                <option value="">The default sender</option>
                {options?.senders.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name ? `${s.name} · ${s.email}` : s.email}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Content">
              <Select value={a.templateId ?? ''} onChange={(e) => onChange({ ...a, templateId: e.target.value || null })} className={INPUT_CLASS}>
                <option value="">Write it here</option>
                {options?.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    Template: {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Subject">
            <input value={a.subject} onChange={(e) => onChange({ ...a, subject: e.target.value })} className={`${INPUT_CLASS} ${a.subject.trim() ? '' : '!border-amber-500'}`} maxLength={300} />
            {!a.subject.trim() && <NeedsText>Needs a subject</NeedsText>}
            <InsertValue values={values} onPick={(k) => onChange({ ...a, subject: add(a.subject, k) })} />
          </Field>
          {!a.templateId && (
            <Field label="Message" hint={MERGE_HINT}>
              <textarea value={a.body} onChange={(e) => onChange({ ...a, body: e.target.value })} rows={6} className={`${INPUT_CLASS} resize-y ${a.body.trim() ? '' : '!border-amber-500'}`} maxLength={20_000} />
              {!a.body.trim() && <NeedsText>Needs a message</NeedsText>}
              <InsertValue values={values} onPick={(k) => onChange({ ...a, body: add(a.body, k) })} />
            </Field>
          )}
          <Notice level="info">
            <strong className="font-semibold">People found by prospect search aren't emailed from here under daily sending limits: use a sequence.</strong> Everyone else gets an unsubscribe link, and no one unsubscribed, bounced or opted out is emailed.
          </Notice>
        </div>
      )

    case 'create_task':
      return (
        <FieldGrid>
          <Field label="Task" hint={MERGE_HINT}>
            <input value={a.body} onChange={(e) => onChange({ ...a, body: e.target.value })} className={INPUT_CLASS} maxLength={2000} placeholder="e.g. Call {{ contact.first_name }}" />
            <InsertValue values={values} onPick={(k) => onChange({ ...a, body: add(a.body, k) })} />
          </Field>
          <Field label="Due">
            <Select value={a.dueInDays === null ? '' : String(a.dueInDays)} onChange={(e) => onChange({ ...a, dueInDays: e.target.value === '' ? null : Number(e.target.value) })} className={INPUT_CLASS}>
              {DUE_CHOICES.map(([label, days]) => (
                <option key={label} value={days === null ? '' : String(days)}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </FieldGrid>
      )

    case 'create_deal': {
      const pipeline = options?.pipelines.find((p) => p.id === a.pipelineId) ?? options?.pipelines[0]
      return (
        <div className="space-y-4">
          <FieldGrid>
            <Field label="Deal name" hint="Not made when they already have an open deal in the pipeline.">
              <input value={a.name} onChange={(e) => onChange({ ...a, name: e.target.value })} className={INPUT_CLASS} maxLength={200} />
              <InsertValue values={values} onPick={(k) => onChange({ ...a, name: add(a.name, k) })} />
            </Field>
            <Field label="Value (£)">
              <input
                type="number"
                min={0}
                step="0.01"
                value={a.value === null ? '' : a.value / 100}
                onChange={(e) => onChange({ ...a, value: e.target.value === '' ? null : Math.round(Number(e.target.value) * 100) })}
                className={INPUT_CLASS}
              />
            </Field>
          </FieldGrid>
          <FieldGrid>
            <Field label="Pipeline">
              <Select value={a.pipelineId ?? ''} onChange={(e) => onChange({ ...a, pipelineId: e.target.value || null, stageId: null })} className={INPUT_CLASS}>
                <option value="">The first pipeline</option>
                {options?.pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Stage">
              <Select value={a.stageId ?? ''} onChange={(e) => onChange({ ...a, stageId: e.target.value || null })} className={INPUT_CLASS}>
                <option value="">The first open stage</option>
                {pipeline?.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
        </div>
      )
    }

    case 'move_deal': {
      const pipeline = options?.pipelines.find((p) => p.id === a.pipelineId)
      return (
        <FieldGrid>
          <Field label="Pipeline" hint="The trigger's deal (a proposal's), or their newest open deal there.">
            <Select value={a.pipelineId} onChange={(e) => onChange({ ...a, pipelineId: e.target.value, stageId: '' })} className={INPUT_CLASS}>
              <option value="">Choose a pipeline…</option>
              {options?.pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Move to">
            <Select value={a.stageId} onChange={(e) => onChange({ ...a, stageId: e.target.value })} className={INPUT_CLASS} disabled={!pipeline}>
              <option value="">Choose a stage…</option>
              {pipeline?.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </FieldGrid>
      )
    }

    case 'update_field':
      return (
        <FieldGrid>
          <Field label="Field">
            <Select value={a.key} onChange={(e) => onChange({ ...a, key: e.target.value })} className={INPUT_CLASS}>
              {[...BUILTIN_FIELDS, ...(options?.fields ?? [])].map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Set to" hint="Blank clears it.">
            <input value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })} className={INPUT_CLASS} maxLength={2000} />
            <InsertValue values={values} onPick={(k) => onChange({ ...a, value: add(a.value, k) })} />
          </Field>
        </FieldGrid>
      )

    case 'notify_team':
      return (
        <Field label="Message" hint={`In the bell and on phones with notifications on. ${MERGE_HINT}`}>
          <input value={a.message} onChange={(e) => onChange({ ...a, message: e.target.value })} className={INPUT_CLASS} maxLength={500} placeholder="e.g. {{ contact.first_name }} at {{ contact.company }} replied" />
          <InsertValue values={values} onPick={(k) => onChange({ ...a, message: add(a.message, k) })} />
        </Field>
      )

    case 'webhook':
      return (
        <Field
          label="Address"
          hint="Gets a POST with JSON: the automation, what happened, and the contact (name, email, job, company, country, status and custom fields). Use it to reach Zapier, Make, Slack or your own systems."
        >
          <input type="url" value={a.url} onChange={(e) => onChange({ ...a, url: e.target.value })} className={INPUT_CLASS} maxLength={2000} placeholder="https://hooks.example.com/…" />
        </Field>
      )

    case 'create_sequence':
      return (
        <div className="space-y-4">
          <Field label="Name" hint="Each run makes a new sequence, numbered if the name is taken.">
            <input value={a.name} onChange={(e) => onChange({ ...a, name: e.target.value })} className={INPUT_CLASS} maxLength={120} />
            <InsertValue values={values} onPick={(k) => onChange({ ...a, name: add(a.name, k) })} />
          </Field>
          <Field label="Who it's for" hint="The AI writes to this persona's kind of company and role.">
            <Select value={a.personaId ?? ''} onChange={(e) => onChange({ ...a, personaId: e.target.value || null })} className={INPUT_CLASS}>
              <option value="">No persona: just what I offer</option>
              {options?.personas.map((p) => (
                <option key={p.id} value={p.id}>
                  Persona: {p.name}
                </option>
              ))}
            </Select>
          </Field>
          {!a.personaId && <IcpFromWords onMade={(personaId) => onChange({ ...a, personaId })} />}
          <Field label="What you offer" hint="A few sentences: what it is and what it does for them. The emails claim nothing more.">
            <textarea value={a.brief} onChange={(e) => onChange({ ...a, brief: e.target.value })} rows={4} className={`${INPUT_CLASS} resize-y`} maxLength={1500} />
          </Field>
          <FieldGrid>
            <Field label="From">
              <Select value={a.senderId === null ? '' : String(a.senderId)} onChange={(e) => onChange({ ...a, senderId: e.target.value ? Number(e.target.value) : null })} className={INPUT_CLASS}>
                <option value="">The default sender</option>
                {options?.senders.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name ? `${s.name} · ${s.email}` : s.email}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Emails">
              <Select value={String(a.emails)} onChange={(e) => onChange({ ...a, emails: Number(e.target.value) })} className={INPUT_CLASS}>
                {[2, 3, 4, 5].map((n) => (
                  <option key={n} value={String(n)}>
                    {n} emails
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
          <Notice level="info">
            <strong className="font-semibold">It's made as a draft: nothing sends until someone starts it from Sequences.</strong> Add people to it with an Add to a sequence step, and read the emails before you start it.
          </Notice>
        </div>
      )

    case 'find_prospects':
      return (
        <div className="space-y-4">
          <Field label="Who" hint="A persona's search filters, or job titles here.">
            <Select value={a.personaId ?? ''} onChange={(e) => onChange({ ...a, personaId: e.target.value || null })} className={INPUT_CLASS}>
              <option value="">Job titles I give</option>
              {options?.personas.map((p) => (
                <option key={p.id} value={p.id}>
                  Persona: {p.name}
                </option>
              ))}
            </Select>
          </Field>
          {!a.personaId && <IcpFromWords onMade={(personaId) => onChange({ ...a, personaId })} />}
          <Field label="Save to">
            <Select
              value={a.newListName !== undefined ? 'new' : a.listId ? String(a.listId) : ''}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'new') onChange({ ...a, newListName: NEW_LIST_NAME })
                else onChange({ ...a, listId: Number(v) || 0, newListName: undefined })
              }}
              className={INPUT_CLASS}
            >
              <option value="">Choose a list…</option>
              <option value="new">A new list each run</option>
              {options?.lists.map((l) => (
                <option key={l.id} value={String(l.id)}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
          {a.newListName !== undefined && (
            <Field label="New list's name" hint="Made when it finds somebody, and numbered if a list has the name already.">
              <input value={a.newListName} onChange={(e) => onChange({ ...a, newListName: e.target.value })} className={INPUT_CLASS} maxLength={120} />
              <InsertValue values={values} onPick={(k) => onChange({ ...a, newListName: add(a.newListName ?? '', k) })} />
            </Field>
          )}
          {!a.personaId && (
            <FieldGrid cols={3}>
              <Field label="Job titles" hint="Separate with commas.">
                <input
                  value={a.titles.join(', ')}
                  onChange={(e) => onChange({ ...a, titles: e.target.value.split(',').map((t) => t.trimStart()).slice(0, 10) })}
                  className={INPUT_CLASS}
                  placeholder="Head of Marketing, CMO"
                />
              </Field>
              <Field label="Country">
                <input value={a.country} onChange={(e) => onChange({ ...a, country: e.target.value })} className={INPUT_CLASS} maxLength={100} placeholder="United Kingdom" />
              </Field>
              <Field label="Keyword">
                <input value={a.keyword} onChange={(e) => onChange({ ...a, keyword: e.target.value })} className={INPUT_CLASS} maxLength={200} />
              </Field>
            </FieldGrid>
          )}
          <FieldGrid cols={3}>
            <Field label="People a run">
              <Select value={String(a.count)} onChange={(e) => onChange({ ...a, count: Number(e.target.value) })} className={INPUT_CLASS}>
                {[10, 25, MAX_PROSPECTS_PER_RUN].map((n) => (
                  <option key={n} value={String(n)}>
                    {n}
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
          <p className="text-[13px] text-muted-foreground">
            Each run carries on from where the last search stopped, so it finds new people. It uses prospect credits and email reveals as a search in Prospect Search does. Only people with an email found are saved. One search runs at a time.
          </p>
        </div>
      )
  }
}
