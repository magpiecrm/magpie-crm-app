import { useState, type ReactNode } from 'react'
import { Zap, type LucideIcon } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { Field, INPUT_CLASS } from '../../../components/ui/Field'
import { Notice } from '../../../components/ui/Notice'
import { Sheet } from '../../../components/ui/Sheet'
import { Switch } from '../../../components/ui/Switch'
import { confirmDialog } from '../../../components/ui/confirm'
import type { AutomationInputData } from '../../../server/functions/automations'
import { describeTrigger, type AutomationOptions } from '../describe'
import { childLists, findStep, flowProblem, locate, mapLists, numbering, personalStepsOutsideLoops, replaceStep } from '../flow'
import { defaultStep, isLogic, NEEDS_CONTACT, STEP_LABELS, type FlowStep, type StepKind } from '../types'
import { ConditionsEditor } from './ConditionsEditor'
import { FlowCanvas } from './FlowCanvas'
import { StepPanel } from './StepPanel'
import { STEP_ICONS, STEP_TINTS } from './stepIcons'
import { StepPicker } from './StepPicker'
import { TriggerFields } from './TriggerFields'

/** A panel's heading: the step's coloured icon beside its name. */
function PanelTitle({ tile, icon: Icon, text }: { tile: string; icon: LucideIcon; text: string }) {
  return (
    <span className="flex items-center gap-3">
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${tile}`}>
        <Icon className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <h2 className="truncate text-lg font-semibold leading-6 tracking-[-0.015em] text-foreground">{text}</h2>
    </span>
  )
}

function Section({ title, description, children, bare = false }: { title?: string; description?: string; children: ReactNode; bare?: boolean }) {
  return (
    <section className={bare ? '' : 'rounded-xl border border-border bg-card p-4 sm:p-5'}>
      {title && <h2 className="text-lg font-semibold text-foreground">{title}</h2>}
      {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      <div className={title ? 'mt-4' : ''}>{children}</div>
    </section>
  )
}

/** Whether a run of this automation can be for nobody (a schedule without a list, or a run by hand). */
function mayHaveNobody(d: AutomationInputData) {
  return (d.trigger.kind === 'schedule' && d.trigger.listId === null) || d.trigger.kind === 'manual'
}

export function AutomationEditor({
  initial,
  options,
  saving,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: AutomationInputData
  options?: AutomationOptions
  saving: boolean
  error?: string | null
  submitLabel: string
  onSubmit: (draft: AutomationInputData) => void
  onCancel?: () => void
}) {
  const [draft, setDraft] = useState<AutomationInputData>(initial)
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState<{ list: string; index: number } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const set = (patch: Partial<AutomationInputData>) => {
    setProblem(null)
    setDraft((d) => ({ ...d, ...patch }))
  }
  const flow = draft.flow as FlowStep[]
  const setFlow = (next: FlowStep[]) => set({ flow: next })
  const step = selected && selected !== 'trigger' ? findStep(flow, selected) : null
  const where = step ? locate(flow, step.id) : null
  const listLength = (key: string) => {
    let len = 0
    mapLists(flow, key, (s) => ((len = s.length), s))
    return len
  }
  const personal = personalStepsOutsideLoops(flow, (s) => !isLogic(s) && NEEDS_CONTACT.has(s.kind as never))
  const n = numbering(flow)

  const add = (kind: StepKind) => {
    if (!adding) return
    const made = defaultStep(kind)
    setFlow(mapLists(flow, adding.list, (steps) => [...steps.slice(0, adding.index), made, ...steps.slice(adding.index)]))
    setAdding(null)
    setSelected(made.id)
  }

  const remove = async (s: FlowStep) => {
    const inner = isLogic(s) ? childLists(s).reduce((t, l) => t + l.steps.length, 0) : 0
    if (inner) {
      const ok = await confirmDialog({
        title: `Delete step ${n.get(s.id)} and what's inside it?`,
        message: `Its ${inner} ${inner === 1 ? 'step goes' : 'steps go'} with it.`,
        confirmLabel: 'Delete steps',
        tone: 'danger',
      })
      if (!ok) return
    }
    const at = locate(flow, s.id)
    if (!at) return
    setFlow(mapLists(flow, at.list, (steps) => steps.filter((x) => x.id !== s.id)))
    setSelected(null)
  }

  const move = (s: FlowStep, by: -1 | 1) => {
    const at = locate(flow, s.id)
    if (!at) return
    setFlow(
      mapLists(flow, at.list, (steps) => {
        const next = [...steps]
        const to = at.index + by
        if (to < 0 || to >= next.length) return steps
        ;[next[at.index], next[to]] = [next[to], next[at.index]]
        return next
      }),
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const p = flowProblem(flow)
        if (p) setProblem(p)
        else onSubmit(draft)
      }}
      className="space-y-5"
    >
      <Section>
        <Field label="Name" hint="Only your team sees this.">
          <input id="automation-name" required value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} className={INPUT_CLASS} placeholder="e.g. Replies become deals" />
        </Field>
      </Section>

      <Section bare title="Flow" description="Click a step to edit it. + adds a step there.">
        <FlowCanvas
          flow={flow}
          options={options}
          triggerText={describeTrigger(draft.trigger, options)}
          triggerNote={draft.conditions.length ? `Only if ${draft.conditions.length} ${draft.conditions.length === 1 ? 'condition holds' : 'conditions hold'}` : undefined}
          selected={selected}
          onSelect={setSelected}
          onAdd={(list, index) => setAdding({ list, index })}
        />
        {mayHaveNobody(draft) && personal.length > 0 && (
          <Notice level="warning" className="mt-4">
            {draft.trigger.kind === 'manual'
              ? 'Run it for a list or a contact: run for nobody, the steps that need a person are skipped.'
              : 'This schedule runs for nobody, so the steps that need a person are skipped. Choose a list for it, or put them inside a For each.'}
          </Notice>
        )}
      </Section>

      <Section>
        <div className="flex items-start gap-3">
          <Switch id="automation-once" checked={draft.once_per_contact} onChange={(once_per_contact) => set({ once_per_contact })} label="Run once for each person" />
          <label htmlFor="automation-once" className="text-sm text-foreground cursor-pointer">
            Only once for each person
            <span className="block text-[13px] text-muted-foreground">If you change the trigger, everyone can run it again.</span>
          </label>
        </div>
      </Section>

      <div className="sticky bottom-0 z-10 flex flex-col gap-3 border-t border-border bg-background py-3 sm:flex-row sm:items-center">
        <Button type="submit" isLoading={saving}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {(problem ?? error) && <p className="text-[13px] text-destructive">{problem ?? error}</p>}
      </div>

      <Sheet
        isOpen={selected === 'trigger'}
        onClose={() => setSelected(null)}
        side="right"
        clear
        className="!w-full sm:!w-[min(28rem,92vw)]"
        label="When this happens"
        title={<PanelTitle tile="bg-accent text-accent-foreground" icon={Zap} text="When this happens" />}
        footer={<Button type="button" variant="secondary" onClick={() => setSelected(null)}>Done</Button>}
      >
        <div className="px-5 py-4 space-y-6">
          <TriggerFields trigger={draft.trigger} onChange={(trigger) => set({ trigger })} options={options} />
          <div>
            <h3 className="text-sm font-medium text-foreground mb-1">Only if</h3>
            <p className="text-[13px] text-muted-foreground mb-3">Checked when each run starts. All of them must hold. For one path or another, use an If / else step.</p>
            <ConditionsEditor conditions={draft.conditions} onChange={(conditions) => set({ conditions })} options={options} />
          </div>
        </div>
      </Sheet>

      <Sheet
        isOpen={!!step}
        onClose={() => setSelected(null)}
        side="right"
        clear
        className="!w-full sm:!w-[min(28rem,92vw)]"
        label={step ? `${n.get(step.id)}. ${STEP_LABELS[step.kind]}` : ''}
        title={step ? <PanelTitle tile={STEP_TINTS[step.kind]} icon={STEP_ICONS[step.kind]} text={`${n.get(step.id)}. ${STEP_LABELS[step.kind]}`} /> : ''}
        footer={<Button type="button" variant="secondary" onClick={() => setSelected(null)}>Done</Button>}
      >
        {step && where && (
          <div className="px-5 py-4">
            <StepPanel
              step={step}
              flow={flow}
              options={options}
              onChange={(next) => setFlow(replaceStep(flow, next))}
              onMove={(by) => move(step, by)}
              onRemove={() => void remove(step)}
              canMove={{ up: where.index > 0, down: where.index < listLength(where.list) - 1 }}
            />
          </div>
        )}
      </Sheet>

      {adding && <StepPicker onPick={add} onClose={() => setAdding(null)} />}
    </form>
  )
}
