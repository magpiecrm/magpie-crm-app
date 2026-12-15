import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { Field, FieldGrid, INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import type { AutomationOptions } from '../describe'
import { availableAt, childLists, numbering, valueOptions } from '../flow'
import { isLogic, MAX_CASES, MAX_PATHS, newStepId, type FlowStep } from '../types'
import { ActionFields } from './ActionFields'
import { ConditionsEditor } from './ConditionsEditor'
import { ValueSelect } from './ValuePicker'

/** The fields of the step chosen on the canvas, with moving and removing it. */
export function StepPanel({
  step,
  flow,
  options,
  onChange,
  onMove,
  onRemove,
  canMove,
}: {
  step: FlowStep
  flow: FlowStep[]
  options?: AutomationOptions
  onChange: (s: FlowStep) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  canMove: { up: boolean; down: boolean }
}) {
  const values = valueOptions(flow, step.id, options?.fields ?? [])
  const inner = isLogic(step) ? childLists(step).reduce((t, l) => t + l.steps.length, 0) : 0
  return (
    <div className="space-y-5">
      <StepFields step={step} flow={flow} options={options} onChange={onChange} values={values} />
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button type="button" variant="secondary" size="sm" leftIcon={<ArrowUp className="w-4 h-4" />} disabled={!canMove.up} onClick={() => onMove(-1)}>
          Move up
        </Button>
        <Button type="button" variant="secondary" size="sm" leftIcon={<ArrowDown className="w-4 h-4" />} disabled={!canMove.down} onClick={() => onMove(1)}>
          Move down
        </Button>
        <Button type="button" variant="ghost" size="sm" leftIcon={<Trash2 className="w-4 h-4" />} onClick={onRemove} className="sm:ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive">
          {inner ? `Delete with its ${inner} ${inner === 1 ? 'step' : 'steps'}` : 'Delete step'}
        </Button>
      </div>
    </div>
  )
}

function StepFields({ step, flow, options, onChange, values }: { step: FlowStep; flow: FlowStep[]; options?: AutomationOptions; onChange: (s: FlowStep) => void; values: ReturnType<typeof valueOptions> }) {
  switch (step.kind) {
    case 'branch':
      return (
        <div className="space-y-4">
          <FieldGrid>
            <Field label="Go down Yes when">
              <Select value={step.match} onChange={(e) => onChange({ ...step, match: e.target.value as 'all' | 'any' })} className={INPUT_CLASS}>
                <option value="all">All of these hold</option>
                <option value="any">Any of these holds</option>
              </Select>
            </Field>
          </FieldGrid>
          <ConditionsEditor conditions={step.conditions} onChange={(conditions) => onChange({ ...step, conditions })} options={options} values={values} emptyText="Add a condition." />
          <p className="text-[13px] text-muted-foreground">Both paths meet again below, so the steps after this run either way.</p>
        </div>
      )

    case 'switch':
      return (
        <div className="space-y-4">
          <Field label="Go by" as="div">
            <ValueSelect label="Go by" value={step.on} onChange={(on) => onChange({ ...step, on })} values={values} />
          </Field>
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">A path for each value</p>
            {step.cases.map((c, i) => (
              <div key={c.id} className="flex gap-2">
                <input
                  aria-label={`Case ${i + 1} value`}
                  value={c.value}
                  onChange={(e) => onChange({ ...step, cases: step.cases.map((x) => (x.id === c.id ? { ...x, value: e.target.value } : x)) })}
                  className={INPUT_CLASS}
                  maxLength={200}
                  placeholder="e.g. United Kingdom"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove case ${i + 1}`}
                  disabled={step.cases.length <= 1}
                  onClick={() => onChange({ ...step, cases: step.cases.filter((x) => x.id !== c.id) })}
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            ))}
            {step.cases.length < MAX_CASES && (
              <Button type="button" variant="secondary" size="sm" leftIcon={<Plus className="w-4 h-4" />} onClick={() => onChange({ ...step, cases: [...step.cases, { id: newStepId(), value: '', steps: [] }] })}>
                Add a case
              </Button>
            )}
          </div>
          <p className="text-[13px] text-muted-foreground">Matched ignoring capitals. Anything else goes down Otherwise. All paths meet again below.</p>
        </div>
      )

    case 'parallel':
      return (
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-foreground">Paths</p>
          {step.paths.map((p, i) => (
            <div key={p.id} className="flex gap-2">
              <input
                aria-label={`Path ${i + 1} name`}
                value={p.label}
                onChange={(e) => onChange({ ...step, paths: step.paths.map((x) => (x.id === p.id ? { ...x, label: e.target.value } : x)) })}
                className={INPUT_CLASS}
                maxLength={60}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove path ${i + 1}`}
                disabled={step.paths.length <= 2}
                onClick={() => onChange({ ...step, paths: step.paths.filter((x) => x.id !== p.id) })}
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          ))}
          {step.paths.length < MAX_PATHS && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={() => onChange({ ...step, paths: [...step.paths, { id: newStepId(), label: `Path ${step.paths.length + 1}`, steps: [] }] })}
            >
              Add a path
            </Button>
          )}
          <p className="text-[13px] text-muted-foreground pt-2">Every path runs at once. The steps below carry on once all of them are done, waits included.</p>
        </div>
      )

    case 'for_each': {
      const n = numbering(flow)
      const finders = (availableAt(flow, step.id) ?? []).filter((s) => s.kind === 'find_prospects')
      const value = step.source.kind === 'list' ? `list:${step.source.listId || ''}` : `step:${step.source.stepId}`
      return (
        <div className="space-y-4">
          <Field label="Go through">
            <Select
              value={value}
              onChange={(e) => {
                const [kind, ref] = e.target.value.split(':')
                onChange({ ...step, source: kind === 'step' ? { kind: 'step', stepId: ref } : { kind: 'list', listId: Number(ref) || 0 } })
              }}
              className={INPUT_CLASS}
            >
              <option value="list:">Choose…</option>
              {finders.length > 0 && (
                <optgroup label="People an earlier step saved">
                  {finders.map((f) => (
                    <option key={f.id} value={`step:${f.id}`}>
                      Those step {n.get(f.id)} (find prospects) saved
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Everyone on a list">
                {options?.lists.map((l) => (
                  <option key={l.id} value={`list:${l.id}`}>
                    {l.name} ({l.people.toLocaleString()})
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
          <p className="text-[13px] text-muted-foreground">
            The steps inside run for each person, side by side, as if the run were theirs: actions act on them. The steps below carry on once everyone is done. At most 500 people.
          </p>
        </div>
      )
    }

    default:
      return <ActionFields action={step} options={options} onChange={(a) => onChange({ ...a, id: step.id } as FlowStep)} values={values} />
  }
}
