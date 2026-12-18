import { useState } from 'react'
import { Search } from 'lucide-react'
import { Dialog, DialogBody } from '../../../components/ui/Dialog'
import { INPUT_CLASS } from '../../../components/ui/Field'
import { ACTION_KINDS, LOGIC_KINDS, STEP_LABELS, type StepKind } from '../types'
import { STEP_HINTS, STEP_ICONS, STEP_TINTS } from './stepIcons'

const GROUPS: Array<{ title: string; kinds: StepKind[] }> = [
  { title: 'Flow', kinds: [...LOGIC_KINDS, 'wait'] },
  { title: 'Actions', kinds: ACTION_KINDS.filter((k) => k !== 'wait') },
]

/** "Add a step": every kind of step, flow first, each with what it does, and a search for the one you want. */
export function StepPicker({ onPick, onClose, where }: { onPick: (kind: StepKind) => void; onClose: () => void; where?: string }) {
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const groups = GROUPS.map((g) => ({ ...g, kinds: g.kinds.filter((k) => !needle || `${STEP_LABELS[k]} ${STEP_HINTS[k]}`.toLowerCase().includes(needle)) })).filter((g) => g.kinds.length)
  return (
    <Dialog isOpen onClose={onClose} title="Add a step" className="sm:max-w-2xl">
      <DialogBody className="space-y-5">
        {where && <p className="text-sm text-foreground/75">{where}</p>}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            autoFocus
            aria-label="Search steps"
            placeholder="Search steps"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={`${INPUT_CLASS} pl-9`}
          />
        </div>
        {!groups.length && <p className="py-6 text-center text-sm text-muted-foreground">No step matches “{q.trim()}”.</p>}
        {groups.map((g) => (
          <section key={g.title}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-foreground/70">{g.title}</h3>
            <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
              {g.kinds.map((k) => {
                const Icon = STEP_ICONS[k]
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => onPick(k)}
                    className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5 text-left transition-colors hover:border-accent focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${STEP_TINTS[k]}`}>
                      <Icon className="h-[18px] w-[18px]" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-foreground">{STEP_LABELS[k]}</span>
                      <span className="block text-[13px] leading-snug text-muted-foreground">{STEP_HINTS[k]}</span>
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
