import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, X, Zap, type LucideIcon } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { INPUT_CLASS } from '../../../components/ui/Field'
import { Notice } from '../../../components/ui/Notice'
import { Sheet } from '../../../components/ui/Sheet'
import { Switch } from '../../../components/ui/Switch'
import { confirmDialog } from '../../../components/ui/confirm'
import { useIsWide } from '../../../hooks/useMediaQuery'
import type { AutomationInputData } from '../../../server/functions/automations'
import { describeTrigger, type AutomationOptions } from '../describe'
import { allSteps, childLists, findStep, flowProblem, locate, mapLists, numbering, personalStepsOutsideLoops, replaceStep, ROOT } from '../flow'
import { defaultStep, isLogic, NEEDS_CONTACT, STEP_LABELS, type FlowStep, type StepKind } from '../types'
import { ConditionsEditor } from './ConditionsEditor'
import { FlowCanvas } from './FlowCanvas'
import { StepPanel } from './StepPanel'
import { stepGap } from '../setup'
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
  // What this draft started from. If what's saved changes meanwhile (the copilot, or someone else, edited it), a draft with
  // nothing of the person's own in it starts again from that; one with edits warns, since saving would write over the change.
  const initialJson = JSON.stringify(initial)
  const [baseJson, setBaseJson] = useState(initialJson)
  const dirty = JSON.stringify(draft) !== baseJson
  const changedElsewhere = initialJson !== baseJson
  useEffect(() => {
    if (initialJson !== baseJson && !dirty) {
      setDraft(initial)
      setBaseJson(initialJson)
      setSelected(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialJson])
  // A second click or Enter before the first save has shown as saving doesn't save a second time.
  const submitted = useRef(false)
  useEffect(() => {
    if (!saving) submitted.current = false
  }, [saving])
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
  const wide = useIsWide()
  const needSetup = allSteps(flow).filter((x) => stepGap(x)).length

  /** Where a new step will go, in words: after which step, or at the start of which path. */
  const whereAdding = (at: { list: string; index: number }) => {
    const lanes = allSteps(flow).flatMap((x) => (isLogic(x) ? childLists(x) : []))
    const steps = at.list === ROOT ? flow : (lanes.find((l) => l.key === at.list)?.steps ?? [])
    const prev = steps[at.index - 1]
    if (prev) return `After step ${n.get(prev.id)}, ${STEP_LABELS[prev.kind]}`
    if (at.list === ROOT) return 'First, right after the trigger'
    return `First on the “${lanes.find((l) => l.key === at.list)?.label ?? ''}” path`
  }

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

  const panel =
    selected === 'trigger'
      ? {
          key: 'trigger',
          label: 'When this happens',
          title: <PanelTitle tile="bg-accent text-accent-foreground" icon={Zap} text="When this happens" />,
          body: (
            <div className="px-5 py-4 space-y-6">
              <TriggerFields trigger={draft.trigger} onChange={(trigger) => set({ trigger })} options={options} />
              <div>
                <h3 className="text-sm font-medium text-foreground mb-1">Only if</h3>
                <p className="text-[13px] text-muted-foreground mb-3">Checked when each run starts. All of them must hold. For one path or another, use an If / else step.</p>
                <ConditionsEditor conditions={draft.conditions} onChange={(conditions) => set({ conditions })} options={options} />
              </div>
              <div className="flex items-start gap-3 border-t border-border pt-4">
                <Switch id="automation-once" checked={draft.once_per_contact} onChange={(once_per_contact) => set({ once_per_contact })} label="Run once for each person" />
                <label htmlFor="automation-once" className="text-sm text-foreground cursor-pointer">
                  Only once for each person
                  <span className="block text-[13px] text-muted-foreground">If you change the trigger, everyone can run it again.</span>
                </label>
              </div>
            </div>
          ),
        }
      : step && where
        ? {
            key: step.id,
            label: `${n.get(step.id)}. ${STEP_LABELS[step.kind]}`,
            title: <PanelTitle tile={STEP_TINTS[step.kind]} icon={STEP_ICONS[step.kind]} text={`${n.get(step.id)}. ${STEP_LABELS[step.kind]}`} />,
            body: (
              <div className="px-5 py-4">
                <StepPanel step={step} flow={flow} options={options} onChange={(next) => setFlow(replaceStep(flow, next))} />
              </div>
            ),
          }
        : null
  const close = () => setSelected(null)
  const done = (
    <Button type="button" variant="secondary" onClick={close}>
      Done
    </Button>
  )
  const stepById = (id: string) => findStep(flow, id)
  const canMove = (id: string) => {
    const at = locate(flow, id)
    return at ? { up: at.index > 0, down: at.index < listLength(at.list) - 1 } : { up: false, down: false }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (saving || submitted.current) return
        const p = flowProblem(flow)
        if (p) setProblem(p)
        else {
          submitted.current = true
          onSubmit(draft)
        }
      }}
    >
      <div className={panel && wide ? 'grid grid-cols-[minmax(0,1fr)_26rem] items-start gap-5' : ''}>
        <div className="min-w-0 space-y-5">
          <div className="flex flex-col gap-3 border-b border-border pb-3 sm:sticky sm:top-16 sm:z-20 sm:-mx-1 sm:flex-row sm:flex-wrap sm:items-center sm:bg-background sm:px-1 sm:pt-1">
            <div className="min-w-0 sm:min-w-[16rem] sm:max-w-md sm:flex-1">
              <label htmlFor="automation-name" className="sr-only">
                Name
              </label>
              <input id="automation-name" required value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} className={`${INPUT_CLASS} !text-base font-semibold placeholder:font-normal`} placeholder="Name this automation, e.g. Replies become deals" />
            </div>
            <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
              {(problem ?? error) && <p className="text-[13px] text-destructive">{problem ?? error}</p>}
              {onCancel && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={async () => {
                    if (dirty && !(await confirmDialog({ title: 'Leave without saving?', message: 'The changes you made here will be lost.', confirmLabel: 'Leave', tone: 'danger' }))) return
                    onCancel()
                  }}
                >
                  Cancel
                </Button>
              )}
              <Button type="submit" isLoading={saving}>
                {submitLabel}
              </Button>
            </div>
          </div>

          {changedElsewhere && dirty && (
            <Notice level="warning">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                This automation was changed while you were editing it. Saving will write over that change.
                <button
                  type="button"
                  className="underline underline-offset-2"
                  onClick={() => {
                    setDraft(initial)
                    setBaseJson(initialJson)
                    setSelected(null)
                  }}
                >
                  Start again from the latest
                </button>
              </span>
            </Notice>
          )}

          <section aria-label="Flow">
            <FlowCanvas
              flow={flow}
              options={options}
              triggerText={describeTrigger(draft.trigger, options)}
              triggerNote={draft.conditions.length ? `Only if ${draft.conditions.length} ${draft.conditions.length === 1 ? 'condition holds' : 'conditions hold'}` : undefined}
              selected={selected}
              onSelect={setSelected}
              onAdd={(list, index) => setAdding({ list, index })}
              onMove={(id, by) => {
                const s = stepById(id)
                if (s) move(s, by)
              }}
              onRemove={(id) => {
                const s = stepById(id)
                if (s) void remove(s)
              }}
              canMove={canMove}
              status={
                needSetup > 0 || (dirty && !(problem ?? error)) ? (
                  <>
                    {needSetup > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const first = allSteps(flow).find((x) => stepGap(x))
                          if (first) setSelected(first.id)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-amber-600/40 bg-card px-3 py-1 text-[13px] font-medium text-amber-900 shadow-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:text-amber-200"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                        {needSetup} {needSetup === 1 ? 'step needs' : 'steps need'} setup
                      </button>
                    )}
                    {dirty && !(problem ?? error) && (
                      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-[13px] text-foreground/80 shadow-sm">
                        <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden />
                        Unsaved changes
                      </span>
                    )}
                  </>
                ) : undefined
              }
            />
            {mayHaveNobody(draft) && personal.length > 0 && (
              <Notice level="warning" className="mt-4">
                {draft.trigger.kind === 'manual'
                  ? 'Run it for a list or a contact: run for nobody, the steps that need a person are skipped.'
                  : 'This schedule runs for nobody, so the steps that need a person are skipped. Choose a list for it, or put them inside a For each.'}
              </Notice>
            )}
          </section>
        </div>

        {panel && wide && (
          <aside
            key={panel.key}
            role="dialog"
            aria-label={panel.label}
            tabIndex={-1}
            onKeyDown={(e) => e.key === 'Escape' && close()}
            className="sticky top-36 flex max-h-[calc(100dvh-10rem)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm outline-none"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
              <div className="min-w-0 flex-1">{panel.title}</div>
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="touch-target -mr-2 inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <X className="h-[18px] w-[18px]" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">{panel.body}</div>
            <p className="shrink-0 border-t border-border bg-muted/40 px-5 py-3 text-[13px] text-foreground/70 dark:bg-white/[0.025]">Press Save to keep your changes.</p>
          </aside>
        )}
      </div>

      {panel && !wide && (
        <Sheet isOpen onClose={close} side="right" clear className="!w-full sm:!w-[min(28rem,92vw)]" label={panel.label} title={panel.title} footer={done}>
          {panel.body}
        </Sheet>
      )}

      {adding && <StepPicker onPick={add} onClose={() => setAdding(null)} where={whereAdding(adding)} />}
    </form>
  )
}
