import { Fragment, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Check, Minus, Plus, Trash2, X, Zap } from 'lucide-react'
import { ActionMenu } from '../../../components/ui/ActionMenu'
import { childLists, numbering, ROOT } from '../flow'
import { describeStep, type AutomationOptions } from '../describe'
import { stepGap } from '../setup'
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
  onMove: (id: string, by: -1 | 1) => void
  onRemove: (id: string) => void
  canMove: (id: string) => { up: boolean; down: boolean }
  /** Shown over the canvas's top left: what's unsaved, what needs setup. */
  status?: React.ReactNode
}

/** A card's width: 20rem, or what a phone has. */
const CARD = 'w-[min(17.5rem,calc(100vw-5rem))]'
/** One lane of a branch: a card and its gutters. */
const LANE = 'sm:w-[19.5rem]'
const LINE = 'bg-muted-foreground/55'
const EDGE = 'border-muted-foreground/55'
const CARD_BASE =
  'rounded-xl border bg-card dark:bg-[#1b1e22] text-left shadow-sm transition-colors focus-within:ring-2 focus-within:ring-ring/50 hover:border-accent'
const cardTone = (on: boolean) => (on ? 'border-accent bg-accent/[0.06] ring-2 ring-accent/40' : 'border-border dark:border-white/25')

const Line = ({ short = false }: { short?: boolean }) => <div className={`mx-auto w-0.5 rounded-full ${LINE} ${short ? 'h-2' : 'h-3.5'}`} aria-hidden />

const DOTS = 'sm:[background-image:radial-gradient(color-mix(in_srgb,currentColor_30%,transparent)_1px,transparent_1px)] sm:[background-size:18px_18px]'

/** The flow top down: the trigger, then each step, with a "+" between to add one; branches side by side, meeting again below. */
export function FlowCanvas(props: CanvasProps) {
  const n = numbering(props.flow)
  const selected = props.selected === 'trigger'
  const [zoom, setZoom] = useState(1)
  const scroller = useRef<HTMLDivElement>(null)

  const autoFitted = useRef(false)

  // A panel opening beside the flow narrows it: shrink it to fit rather than hide a branch, and
  // put it back when the panel closes. Bring what's being edited into view either way.
  useEffect(() => {
    if (!props.selected) {
      if (autoFitted.current) {
        autoFitted.current = false
        setZoom(1)
      }
      return
    }
    const el = scroller.current?.querySelector<HTMLElement>(`[data-step="${props.selected}"]`)
    if (zoom === 1 && scroller.current && scroller.current.scrollWidth > scroller.current.clientWidth + 2) {
      autoFitted.current = true
      fit()
    } else el?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selected])

  const fit = () => {
    setZoom(1)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = scroller.current
        if (el && el.scrollWidth > el.clientWidth) setZoom(Math.max(0.5, Math.floor((el.clientWidth / el.scrollWidth) * 20) / 20))
      }),
    )
  }
  const step = (by: number) => setZoom((z) => Math.min(1.25, Math.max(0.5, Math.round((z + by) * 100) / 100)))

  return (
    <div className="relative">
      {props.status && <div className="pointer-events-none absolute left-3 top-3 z-10 hidden flex-wrap items-center gap-2 sm:flex [&>*]:pointer-events-auto">{props.status}</div>}
      <div
        ref={scroller}
        className={`overflow-x-auto py-4 text-muted-foreground max-sm:-mx-1 sm:rounded-xl sm:border sm:border-border sm:bg-muted/50 sm:min-h-[max(28rem,calc(100dvh-17rem))] sm:px-3 sm:pb-14 ${props.status ? 'sm:pt-16' : 'sm:pt-6'} dark:sm:bg-black/60 ${DOTS}`}
      >
        <div style={zoom === 1 ? undefined : { zoom }} className="mx-auto flex w-max min-w-full flex-col items-center text-foreground">
          <div data-step="trigger" className={`${CARD} ${CARD_BASE} ${cardTone(selected)}`}>
            <button
              type="button"
              onClick={() => props.onSelect('trigger')}
              aria-label={`When: ${props.triggerText}`}
              aria-pressed={selected}
              className="flex w-full items-center gap-3 rounded-xl p-3 text-left focus-visible:outline-none"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
                <Zap className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="block text-[15px] font-semibold leading-5 text-foreground">When</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground/80">Trigger</span>
                </span>
                <span className="block truncate text-[13px] text-foreground/70">{props.triggerText}</span>
                {props.triggerNote && <span className="block text-[13px] text-foreground/70">{props.triggerNote}</span>}
              </span>
            </button>
          </div>
          <StepList steps={props.flow} listKey={ROOT} n={n} {...props} />
          <Line />
          <span className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-[13px] font-medium text-foreground/70">
            <span className="h-2 w-2 rounded-full bg-muted-foreground/50" aria-hidden />
            End
          </span>
        </div>
      </div>
      <div role="group" aria-label="Zoom" className="absolute bottom-3 left-3 hidden items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 text-foreground shadow-sm sm:flex">
        <ZoomButton label="Zoom out" onClick={() => step(-0.1)} disabled={zoom <= 0.5}>
          <Minus className="h-4 w-4" aria-hidden />
        </ZoomButton>
        <span className="w-11 text-center text-xs tabular-nums text-foreground/70" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <ZoomButton label="Zoom in" onClick={() => step(0.1)} disabled={zoom >= 1.25}>
          <Plus className="h-4 w-4" aria-hidden />
        </ZoomButton>
        <button
          type="button"
          onClick={fit}
          className="ml-0.5 h-8 rounded-md px-2 text-xs font-medium text-foreground/80 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          Fit
        </button>
      </div>
    </div>
  )
}

function ZoomButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="grid h-8 w-8 place-items-center rounded-md text-foreground/80 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
    >
      {children}
    </button>
  )
}

function AddHere({ onClick, label, arrow = true }: { onClick: () => void; label: string; arrow?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <Line />
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        className="touch-target flex h-8 w-8 items-center justify-center rounded-full border border-muted-foreground/45 bg-card text-foreground/70 shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Plus className="h-4 w-4" />
      </button>
      <Line short />
      {arrow && <Arrowhead />}
    </div>
  )
}

/** Which way the flow goes: a small head on the line into each step. */
const Arrowhead = () => <span className="-mt-px block h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-muted-foreground/70" aria-hidden />

/** A list with nothing in it yet: the first step's place. The flow's own is a roomy invitation, a path's a small chip. */
function EmptyLane({ onClick, root = false }: { onClick: () => void; root?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <Line />
      <button
        type="button"
        onClick={onClick}
        aria-label="Add a step"
        className="touch-target flex h-9 items-center gap-1.5 rounded-full border border-dashed border-muted-foreground/50 bg-card px-4 text-[13px] font-medium text-foreground/75 transition-colors hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden /> {root ? 'Add the first step' : 'Nothing happens · Add a step'}
      </button>
      <Line short />
    </div>
  )
}

function StepList({ steps, listKey, n, ...props }: CanvasProps & { steps: FlowStep[]; listKey: string; n: Map<string, number> }) {
  if (!steps.length) return <EmptyLane root={listKey === ROOT} onClick={() => props.onAdd(listKey, 0)} />
  return (
    <div className="flex flex-col items-center">
      <AddHere onClick={() => props.onAdd(listKey, 0)} label="Add a step here" />
      {steps.map((step, i) => (
        <div key={step.id} className="flex flex-col items-center">
          <StepNode step={step} n={n} {...props} />
          <AddHere onClick={() => props.onAdd(listKey, i + 1)} label="Add a step here" arrow={listKey === ROOT || i < steps.length - 1} />
        </div>
      ))}
    </div>
  )
}

/** A lane's name, the same weight in every lane: Yes and No add an icon and a tint to the words. */
function LanePill({ step, label, index }: { step: FlowStep; label: string; index: number }) {
  const yes = step.kind === 'branch' && index === 0
  const no = step.kind === 'branch' && index === 1
  const tone = yes
    ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-900 dark:border-emerald-400/50 dark:bg-emerald-400/15 dark:text-emerald-200'
    : no
      ? 'border-rose-600/50 bg-rose-500/12 text-rose-900 dark:border-rose-400/50 dark:bg-rose-400/15 dark:text-rose-200'
      : 'border-muted-foreground/40 bg-card text-foreground'
  return (
    <span className={`inline-flex max-w-[16rem] items-center gap-1.5 truncate rounded-full border px-3.5 py-1 text-sm font-semibold shadow-sm ${tone}`}>
      {yes && <Check className="h-4 w-4 shrink-0" aria-hidden />}
      {no && <X className="h-4 w-4 shrink-0" aria-hidden />}
      <span className="truncate">{label}</span>
    </span>
  )
}

function StepNode({ step, n, ...props }: CanvasProps & { step: FlowStep; n: Map<string, number> }) {
  const Icon = STEP_ICONS[step.kind]
  const number = n.get(step.id)
  const on = props.selected === step.id
  const gap = stepGap(step)
  const can = props.canMove(step.id)
  const card = (
    <div data-step={step.id} className={`relative ${CARD} ${CARD_BASE} ${cardTone(on)}`}>
      <button
        type="button"
        onClick={() => props.onSelect(step.id)}
        aria-label={`Step ${number}: ${STEP_LABELS[step.kind]}`}
        aria-pressed={on}
        className="flex w-full items-center gap-3 rounded-xl p-3 pr-11 text-left focus-visible:outline-none"
      >
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${STEP_TINTS[step.kind]}`}>
          <Icon className="h-[18px] w-[18px]" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold leading-5 text-foreground">
            <span className="tabular-nums">{number}.</span> {STEP_LABELS[step.kind]}
          </span>
          <span className="block text-sm leading-5 text-foreground/75 line-clamp-2">{describeStep(step, props.flow, props.options)}</span>
          {gap && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
              {gap}
            </span>
          )}
        </span>
      </button>
      <div className="absolute right-1 top-1.5">
        <ActionMenu
          triggerClassName="touch-target relative inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-muted aria-expanded:text-foreground"
          label={`Actions for step ${number}`}
          items={[
            { label: 'Move up', icon: ArrowUp, disabled: !can.up, onSelect: () => props.onMove(step.id, -1) },
            { label: 'Move down', icon: ArrowDown, disabled: !can.down, onSelect: () => props.onMove(step.id, 1) },
            'separator',
            { label: 'Delete step', icon: Trash2, tone: 'danger', onSelect: () => props.onRemove(step.id) },
          ]}
        />
      </div>
    </div>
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
          const orDivider = fork && i > 0 ? <span className="text-[13px] font-medium text-foreground/60 sm:hidden" aria-hidden>or</span> : null
          const first = i === 0
          const last = i === lists.length - 1
          // Each outer lane bends from the bar into its own line, the middle ones just cross it.
          const top = first ? `left-[calc(50%-1px)] right-0 rounded-tl-xl border-l-2 border-t-2` : last ? `left-0 right-[calc(50%-1px)] rounded-tr-xl border-r-2 border-t-2` : 'left-0 right-0 border-t-2'
          const bottom = first ? `left-[calc(50%-1px)] right-0 rounded-bl-xl border-b-2 border-l-2` : last ? `left-0 right-[calc(50%-1px)] rounded-br-xl border-b-2 border-r-2` : 'left-0 right-0 border-b-2'
          const middle = !first && !last
          return (
            <Fragment key={l.key}>
            {orDivider}
            <div className={`relative flex flex-col items-center ${fork ? `${LANE} max-sm:w-full max-sm:rounded-xl max-sm:border max-sm:border-dashed max-sm:border-border max-sm:bg-card/40 max-sm:p-3 sm:px-3` : ''}`}>
              {fork && <span className={`absolute top-0 hidden h-4 sm:block ${EDGE} ${top}`} aria-hidden />}
              {fork && <span className={`hidden h-4 w-0.5 sm:block ${middle ? `rounded-full ${LINE}` : ''}`} aria-hidden />}
              <LanePill step={step} label={l.label} index={i} />
              <StepList steps={l.steps} listKey={l.key} n={n} {...props} />
              {fork && <span className={`hidden min-h-[1rem] w-0.5 flex-1 rounded-full sm:block ${LINE}`} aria-hidden />}
              {fork && <span className={`hidden h-4 w-0.5 sm:block ${middle ? `rounded-full ${LINE}` : ''}`} aria-hidden />}
              {fork && <span className={`absolute bottom-0 hidden h-4 sm:block ${EDGE} ${bottom}`} aria-hidden />}
            </div>
            </Fragment>
          )
        })}
      </div>
      <Line />
      <span className="mb-1 rounded-full border border-border bg-card px-3 py-0.5 text-[13px] text-foreground/80">
        {step.kind === 'parallel' ? 'Carries on once every path is done' : step.kind === 'for_each' ? 'Carries on once everyone is done' : step.kind === 'branch' ? 'Both paths continue' : 'Every path continues'}
      </span>
    </div>
  )
}
