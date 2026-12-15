import { Dialog, DialogBody } from '../../../components/ui/Dialog'
import { ACTION_KINDS, LOGIC_KINDS, STEP_LABELS, type StepKind } from '../types'
import { STEP_HINTS, STEP_ICONS } from './stepIcons'

const GROUPS: Array<{ title: string; kinds: StepKind[] }> = [
  { title: 'Flow', kinds: [...LOGIC_KINDS, 'wait'] },
  { title: 'Actions', kinds: ACTION_KINDS.filter((k) => k !== 'wait') },
]

/** "Add a step": every kind of step, flow first, each with what it does. */
export function StepPicker({ onPick, onClose }: { onPick: (kind: StepKind) => void; onClose: () => void }) {
  return (
    <Dialog isOpen onClose={onClose} title="Add a step" className="sm:max-w-2xl">
      <DialogBody className="space-y-5">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">{g.title}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {g.kinds.map((k) => {
                const Icon = STEP_ICONS[k]
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => onPick(k)}
                    className="flex items-start gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 transition-colors"
                  >
                    <Icon className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground">{STEP_LABELS[k]}</span>
                      <span className="block text-[13px] text-muted-foreground">{STEP_HINTS[k]}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </DialogBody>
    </Dialog>
  )
}
