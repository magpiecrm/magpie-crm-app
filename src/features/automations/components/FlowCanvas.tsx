import { Check, ChevronDown, Plus, X, Zap } from 'lucide-react'
import { childLists, numbering, ROOT } from '../flow'
import { describeStep, type AutomationOptions } from '../describe'
import { isLogic, STEP_LABELS, type FlowStep } from '../types'
import { STEP_ICONS, STEP_TINTS } from './stepIcons'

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

/** A card's width: 20rem, or what a phone has. */
const CARD = 'w-[min(20rem,calc(100vw-7.5rem))]'
/** One lane of a branch: a card and its gutters. */
const LANE = 'sm:w-[22rem]'
const LINE = 'bg-muted-foreground/40'

const Line = ({ short = false }: { short?: boolean }) => <div className={`mx-auto w-0.5 rounded-full ${LINE} ${short ? 'h-2' : 'h-3.5'}`} aria-hidden />

/** The flow top down: the trigger, then each step, with a "+" between to add one; branches side by side, meeting again below. */
export function FlowCanvas(props: CanvasProps) {
  const n = numbering(props.flow)
  const selected = props.selected === 'trigger'
  return (
    <div className="overflow-x-auto rounded-lg border border-border/70 bg-muted/30 px-3 py-6">
      <div className="mx-auto flex w-max min-w-full flex-col items-center">
        <button
          type="button"
          onClick={() => props.onSelect('trigger')}
          aria-label={`When: ${props.triggerText}`}
          aria-pressed={selected}
          className={`${CARD} flex items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${selected ? 'border-accent ring-2 ring-accent/25' : 'border-accent/50'}`}
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
            <Zap className="h-[18px] w-[18px]" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold text-foreground">When</span>
            <span className="block truncate text-[13px] text-muted-foreground">{props.triggerText}</span>
            {props.triggerNote && <span className="block text-[13px] text-muted-foreground">{props.triggerNote}</span>}
          </span>
          <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-xs font-medium text-accent">Trigger</span>
        </button>
        <StepList steps={props.flow} listKey={ROOT} n={n} {...props} />
        <Line />
        <span className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
          <span className="h-2 w-2 rounded-full bg-muted-foreground/50" aria-hidden />
          End
        </span>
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
        className="touch-target flex h-7 w-7 items-center justify-center rounded-full border border-muted-foreground/45 bg-card text-muted-foreground shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Plus className="h-4 w-4" />
      </button>
      <Line short />
      <ChevronDown className="-mt-1 h-3.5 w-3.5 text-muted-foreground/70" aria-hidden />
    </div>
  )
}

/** A lane with nothing in it yet: a place to put the first step, not a stray "+". */
function EmptyLane({ onClick, first = false }: { onClick: () => void; first?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <Line />
      <button
        type="button"
        onClick={onClick}
        aria-label="Add a step"
        className={`${CARD} flex h-14 items-center justify-center gap-2 rounded-xl border border-dashed border-muted-foreground/50 bg-card/60 text-[13px] font-medium text-muted-foreground transition-colors hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
      >
        <Plus className="h-4 w-4" aria-hidden /> {first ? 'Add the first step' : 'Add a step'}
      </button>
      <Line short />
    </div>
  )
}

function StepList({ steps, listKey, n, ...props }: CanvasProps & { steps: FlowStep[]; listKey: string; n: Map<string, number> }) {
  if (!steps.length) return <EmptyLane first={listKey === ROOT} onClick={() => props.onAdd(listKey, 0)} />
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

/** A lane's name: Yes and No say it with an icon as well as a colour. */
function LanePill({ step, label, index }: { step: FlowStep; label: string; index: number }) {
  const yes = step.kind === 'branch' && index === 0
  const no = step.kind === 'branch' && index === 1
  const tone = yes
    ? 'bg-emerald-500/15 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300'
    : no
      ? 'bg-rose-500/12 text-rose-800 dark:bg-rose-400/15 dark:text-rose-300'
      : 'bg-muted text-foreground'
  return (
    <span className={`inline-flex max-w-[16rem] items-center gap-1 truncate rounded-full border border-border/60 px-3 py-1 text-xs font-semibold ${tone}`}>
      {yes && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
      {no && <X className="h-3.5 w-3.5 shrink-0" aria-hidden />}
      <span className="truncate">{label}</span>
    </span>
  )
}

function StepNode({ step, n, ...props }: CanvasProps & { step: FlowStep; n: Map<string, number> }) {
  const Icon = STEP_ICONS[step.kind]
  const number = n.get(step.id)
  const on = props.selected === step.id
  const card = (
    <button
      type="button"
      onClick={() => props.onSelect(step.id)}
      aria-label={`Step ${number}: ${STEP_LABELS[step.kind]}`}
      aria-pressed={on}
      className={`${CARD} flex items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${on ? 'border-accent ring-2 ring-accent/25' : 'border-border'}`}
    >
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${STEP_TINTS[step.kind]}`}>
        <Icon className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-foreground">{STEP_LABELS[step.kind]}</span>
        <span className="block truncate text-[13px] text-muted-foreground">{describeStep(step, props.flow, props.options)}</span>
      </span>
      <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{number}</span>
    </button>
  )
  if (!isLogic(step)) return card
  const lists = childLists(step)
  const fork = lists.length > 1
  return (
    <div className="flex flex-col items-center">
      {card}
      <Line />
      <div className={`flex ${fork ? 'w-full flex-col items-center gap-3 sm:w-auto sm:flex-row sm:items-stretch sm:gap-0' : 'flex-col items-center rounded-xl border border-dashed border-border bg-card/40 p-3'}`}>
        {lists.map((l, i) => {
          const edge = lists.length === 1 ? '' : i === 0 ? 'sm:left-1/2 sm:right-0' : i === lists.length - 1 ? 'sm:left-0 sm:right-1/2' : 'sm:left-0 sm:right-0'
          return (
            <div key={l.key} className={`relative flex flex-col items-center ${fork ? `${LANE} max-sm:w-full max-sm:rounded-xl max-sm:border max-sm:border-dashed max-sm:border-border max-sm:bg-card/40 max-sm:p-3 sm:px-3` : ''}`}>
              {fork && <span className={`absolute top-0 hidden h-0.5 sm:block ${LINE} ${edge}`} aria-hidden />}
              {fork && <span className={`hidden h-4 w-0.5 rounded-full sm:block ${LINE}`} aria-hidden />}
              <LanePill step={step} label={l.label} index={i} />
              <StepList steps={l.steps} listKey={l.key} n={n} {...props} />
              {fork && <span className={`hidden min-h-[1rem] w-0.5 flex-1 rounded-full sm:block ${LINE}`} aria-hidden />}
              {fork && <span className={`absolute bottom-0 hidden h-0.5 sm:block ${LINE} ${edge}`} aria-hidden />}
            </div>
          )
        })}
      </div>
      <Line />
      {step.kind === 'parallel' || step.kind === 'for_each' ? (
        <span className="mb-1 text-xs text-muted-foreground">{step.kind === 'parallel' ? 'Carries on once every path is done' : 'Carries on once everyone is done'}</span>
      ) : null}
    </div>
  )
}
