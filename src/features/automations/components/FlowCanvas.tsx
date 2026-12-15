import { Plus, Zap } from 'lucide-react'
import { childLists, numbering, ROOT } from '../flow'
import { describeStep, type AutomationOptions } from '../describe'
import { isLogic, STEP_LABELS, type FlowStep } from '../types'
import { STEP_ICONS } from './stepIcons'

interface CanvasProps {
  flow: FlowStep[]
  options?: AutomationOptions
  /** What starts it, in words, for the top card. */
  triggerText: string
  triggerNote?: string
  selected: string | null
  onSelect: (id: string) => void
  onAdd: (list: string, index: number) => void
}

const Line = () => <div className="mx-auto h-4 w-px bg-border" aria-hidden />

/** The flow top down: the trigger, then each step, with a "+" between to add one; branches side by side, meeting again below. */
export function FlowCanvas(props: CanvasProps) {
  const n = numbering(props.flow)
  return (
    <div className="overflow-x-auto pb-2">
      <div className="mx-auto flex w-max min-w-full flex-col items-center px-2">
        <button
          type="button"
          onClick={() => props.onSelect('trigger')}
          aria-label={`When: ${props.triggerText}`}
          className={`w-72 rounded-lg border-2 bg-card px-3 py-2.5 text-left transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${props.selected === 'trigger' ? 'border-accent' : 'border-accent/40'}`}
        >
          <span className="flex items-center gap-2 text-xs font-medium text-accent">
            <Zap className="w-3.5 h-3.5" aria-hidden /> When
          </span>
          <span className="block text-sm text-foreground mt-0.5">{props.triggerText}</span>
          {props.triggerNote && <span className="block text-xs text-muted-foreground mt-0.5">{props.triggerNote}</span>}
        </button>
        <StepList steps={props.flow} listKey={ROOT} n={n} {...props} />
        <Line />
        <span className="rounded-full border border-border bg-muted px-3 py-1 text-xs text-muted-foreground">End</span>
      </div>
    </div>
  )
}

function AddHere({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <div className="flex flex-col items-center">
      <Line />
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-muted-foreground hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 transition-colors"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
      <Line />
    </div>
  )
}

function StepList({ steps, listKey, n, ...props }: CanvasProps & { steps: FlowStep[]; listKey: string; n: Map<string, number> }) {
  return (
    <div className="flex flex-col items-center">
      <AddHere onClick={() => props.onAdd(listKey, 0)} label={steps.length ? 'Add a step here' : 'Add a step'} />
      {steps.map((step, i) => (
        <div key={step.id} className="flex flex-col items-center">
          <StepNode step={step} n={n} {...props} />
          <AddHere onClick={() => props.onAdd(listKey, i + 1)} label="Add a step here" />
        </div>
      ))}
    </div>
  )
}

function StepNode({ step, n, ...props }: CanvasProps & { step: FlowStep; n: Map<string, number> }) {
  const Icon = STEP_ICONS[step.kind]
  const number = n.get(step.id)
  const card = (
    <button
      type="button"
      onClick={() => props.onSelect(step.id)}
      aria-label={`Step ${number}: ${STEP_LABELS[step.kind]}`}
      aria-pressed={props.selected === step.id}
      className={`w-72 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${props.selected === step.id ? 'border-accent ring-2 ring-accent/20' : 'border-border'}`}
    >
      <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Icon className="w-3.5 h-3.5" aria-hidden />
        <span className="tabular-nums">{number}.</span> {STEP_LABELS[step.kind]}
      </span>
      <span className="block text-sm text-foreground mt-0.5 truncate">{describeStep(step, props.flow, props.options)}</span>
    </button>
  )
  if (!isLogic(step)) return card
  const lists = childLists(step)
  return (
    <div className="flex flex-col items-center">
      {card}
      <Line />
      <div className={`rounded-xl border border-dashed border-border bg-muted/20 p-3 ${lists.length > 1 ? 'flex gap-4 items-start' : ''}`}>
        {lists.map((l) => (
          <div key={l.key} className="flex flex-col items-center">
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground max-w-[16rem] truncate">{l.label}</span>
            <StepList steps={l.steps} listKey={l.key} n={n} {...props} />
          </div>
        ))}
      </div>
      {step.kind === 'parallel' || step.kind === 'for_each' ? (
        <span className="mt-1 text-[11px] text-muted-foreground">{step.kind === 'parallel' ? 'Carries on once every path is done' : 'Carries on once everyone is done'}</span>
      ) : null}
    </div>
  )
}
