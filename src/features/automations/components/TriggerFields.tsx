import { Field, FieldGrid, INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import type { AutomationOptions } from '../describe'
import { defaultTrigger, SCHEDULE_EVERY, TRIGGER_KINDS, TRIGGER_LABELS, type AutomationTrigger, type ScheduleEvery, type TriggerKind } from '../types'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const EVERY_LABELS: Record<ScheduleEvery, string> = { hour: 'Every hour', day: 'Every day', weekday: 'Every weekday (Mon–Fri)', week: 'Every week' }
const pad = (n: number) => String(n).padStart(2, '0')

const HINTS: Partial<Record<TriggerKind, string>> = {
  contact_added: 'However they come: added by hand, imported, a form, a survey, the API or saved from prospect search.',
  sequence_reply: "A first reply. Someone asking not to be emailed again doesn't start it: they're unsubscribed.",
  proposal_viewed: "Its deal's first contact is who it runs for. Your team's own previews don't count.",
  proposal_accepted: "Its deal's first contact is who it runs for.",
  manual: 'Runs only when you press Run, for a list, one contact, or nobody.',
}

export function TriggerFields({ trigger, onChange, options }: { trigger: AutomationTrigger; onChange: (t: AutomationTrigger) => void; options?: AutomationOptions }) {
  const timeZone = trigger.kind === 'schedule' ? trigger.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone
  const hint = HINTS[trigger.kind]
  return (
    <div className="space-y-4">
      <FieldGrid>
        <Field label="When">
          <Select id="automation-trigger" value={trigger.kind} onChange={(e) => onChange(defaultTrigger(e.target.value as TriggerKind, timeZone))} className={INPUT_CLASS}>
            {TRIGGER_KINDS.map((k) => (
              <option key={k} value={k}>
                {TRIGGER_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>

        {trigger.kind === 'form_submitted' && (
          <Field label="Form">
            <Select value={trigger.formId ?? ''} onChange={(e) => onChange({ ...trigger, formId: e.target.value || null })} className={INPUT_CLASS}>
              <option value="">Any form</option>
              {options?.forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {trigger.kind === 'survey_completed' && (
          <Field label="Survey">
            <Select value={trigger.surveyId ?? ''} onChange={(e) => onChange({ ...trigger, surveyId: e.target.value || null })} className={INPUT_CLASS}>
              <option value="">Any survey</option>
              {options?.surveys.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {trigger.kind === 'sequence_reply' && (
          <Field label="Sequence">
            <Select value={trigger.sequenceId ?? ''} onChange={(e) => onChange({ ...trigger, sequenceId: e.target.value || null })} className={INPUT_CLASS}>
              <option value="">Any sequence</option>
              {options?.sequences.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {trigger.kind === 'added_to_list' && (
          <Field label="List">
            <ListSelect value={trigger.listId} onChange={(listId) => onChange({ ...trigger, listId })} options={options} />
          </Field>
        )}

        {trigger.kind === 'schedule' && (
          <Field label="How often">
            <Select value={trigger.every} onChange={(e) => onChange({ ...trigger, every: e.target.value as ScheduleEvery })} className={INPUT_CLASS}>
              {SCHEDULE_EVERY.map((k) => (
                <option key={k} value={k}>
                  {EVERY_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </FieldGrid>

      {trigger.kind === 'schedule' && (
        <>
          <FieldGrid cols={3}>
            {trigger.every === 'week' && (
              <Field label="On">
                <Select value={String(trigger.weekday)} onChange={(e) => onChange({ ...trigger, weekday: Number(e.target.value) })} className={INPUT_CLASS}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={String(i)}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {trigger.every === 'hour' ? (
              <Field label="Minutes past the hour">
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={trigger.minute}
                  onChange={(e) => onChange({ ...trigger, minute: Math.max(0, Math.min(59, Number(e.target.value) || 0)) })}
                  className={INPUT_CLASS}
                />
              </Field>
            ) : (
              <Field label="At">
                <input
                  type="time"
                  value={`${pad(trigger.hour)}:${pad(trigger.minute)}`}
                  onChange={(e) => {
                    const [h, m] = e.target.value.split(':').map(Number)
                    if (Number.isFinite(h) && Number.isFinite(m)) onChange({ ...trigger, hour: h, minute: m })
                  }}
                  className={INPUT_CLASS}
                />
              </Field>
            )}
            <Field label="Time zone" hint="As your browser has it, when you chose the time.">
              <input value={trigger.timeZone} onChange={(e) => onChange({ ...trigger, timeZone: e.target.value })} className={INPUT_CLASS} maxLength={64} />
            </Field>
          </FieldGrid>
          <FieldGrid>
            <Field label="For" hint="With a list, it runs for each person on it. Without, it runs once, for actions such as finding prospects.">
              <Select value={trigger.listId === null ? '' : String(trigger.listId)} onChange={(e) => onChange({ ...trigger, listId: e.target.value ? Number(e.target.value) : null })} className={INPUT_CLASS}>
                <option value="">Nobody: run once</option>
                {options?.lists.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    Everyone on “{l.name}” ({l.people.toLocaleString()})
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
        </>
      )}

      {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function ListSelect({ value, onChange, options, id }: { value: number; onChange: (id: number) => void; options?: AutomationOptions; id?: string }) {
  return (
    <Select id={id} value={value ? String(value) : ''} onChange={(e) => onChange(Number(e.target.value) || 0)} className={INPUT_CLASS}>
      <option value="">Choose a list…</option>
      {options?.lists.map((l) => (
        <option key={l.id} value={String(l.id)}>
          {l.name}
        </option>
      ))}
    </Select>
  )
}
