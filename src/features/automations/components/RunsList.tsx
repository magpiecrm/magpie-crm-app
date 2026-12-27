import { Fragment, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '../../../components/ui/Badge'
import { RUN_STATUS, stepLabel, when } from '../describe'
import type { AutomationRun } from '../types'

const OUTCOME_CLASS = { done: 'text-foreground', skipped: 'text-muted-foreground', failed: 'text-destructive' } as const

/** What each run did, newest first; a row opens to show its steps. */
export function RunsList({ runs }: { runs: AutomationRun[] }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!runs.length) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center">
        <p className="text-sm font-medium text-foreground">No runs yet</p>
        <p className="text-sm text-muted-foreground mt-1">Each time it runs, what it did shows here, step by step.</p>
      </div>
    )
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs font-medium text-muted-foreground">
            <th className="px-4 py-3 w-8" />
            <th className="px-4 py-3">When</th>
            <th className="px-4 py-3">Who</th>
            <th className="px-4 py-3">What happened</th>
            <th className="px-4 py-3">Result</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const status = RUN_STATUS[r.status]
            const expanded = open === r.id
            const last = r.steps.at(-1)
            return (
              <Fragment key={r.id}>
                <tr className="border-b border-border last:border-0 hover:bg-muted/40 cursor-pointer" onClick={() => setOpen(expanded ? null : r.id)}>
                  <td className="px-4 py-3 text-muted-foreground">
                    <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Hide steps' : 'Show steps'} className="align-middle">
                      {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap tabular-nums">{when(r.started_at)}</td>
                  <td className="px-4 py-3 max-w-[16rem] truncate">
                    {r.contact_email ? (
                      <Link to="/marketing/contacts" search={{ contact: r.contact_email }} onClick={(e) => e.stopPropagation()} className="hover:text-accent">
                        {r.contact_email}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">Nobody</span>
                    )}
                  </td>
                  <td className="px-4 py-3 max-w-[18rem] truncate text-muted-foreground">{r.trigger}</td>
                  <td className="px-4 py-3">
                    <Badge variant={status.variant}>{status.label}</Badge>
                    {r.status === 'waiting' && r.resumes_at && <span className="ml-2 text-xs text-muted-foreground">until {when(r.resumes_at)}</span>}
                    {(r.status === 'failed' || r.status === 'skipped') && last && <p className="text-xs text-muted-foreground mt-1 max-w-xs truncate">{last.detail}</p>}
                  </td>
                </tr>
                {expanded && (
                  <tr className="border-b border-border last:border-0 bg-muted/30">
                    <td />
                    <td colSpan={4} className="px-4 py-3">
                      {r.steps.length ? (
                        <ol className="space-y-1.5">
                          {r.steps.map((s, i) => (
                            <li key={i} className="text-[13px] flex gap-3">
                              <span className="tabular-nums text-muted-foreground whitespace-nowrap">{when(s.at)}</span>
                              <span className={OUTCOME_CLASS[s.outcome]}>
                                <span className="font-medium">{stepLabel(s.action)}</span>
                                {s.contact && <span className="text-muted-foreground"> for {s.contact}</span>}
                                {s.outcome !== 'done' && ` (${s.outcome})`}
                                {s.detail && `: ${s.detail}`}
                              </span>
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      {r.more_steps ? <p className="text-[13px] text-muted-foreground mt-2">And {r.more_steps.toLocaleString()} more lines, not kept.</p> : null}
                      {r.steps.length ? null : (
                        <p className="text-[13px] text-muted-foreground">Nothing done yet.</p>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
