import { createFileRoute, Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Workflow } from 'lucide-react'
import { queryKeys } from '../../../queryKeys'
import { automationOptionsFn, automationsFn, setAutomationEnabledFn } from '../../../server/functions'
import { Button } from '../../../components/ui/Button'
import { Badge } from '../../../components/ui/Badge'
import { Switch } from '../../../components/ui/Switch'
import { toast } from '../../../components/ui/toast'
import { describeTrigger, when } from '../../../features/automations/describe'
import { RECIPES } from '../../../features/automations/recipes'
import { STEP_LABELS } from '../../../features/automations/types'

export const Route = createFileRoute('/sales/automations/')({
  component: AutomationsPage,
})

function AutomationsPage() {
  const queryClient = useQueryClient()
  const { data = [], isLoading, error } = useQuery({ queryKey: queryKeys.automations.list(), queryFn: () => automationsFn(), refetchInterval: 30_000 })
  const { data: options } = useQuery({ queryKey: queryKeys.automations.options(), queryFn: () => automationOptionsFn() })
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => setAutomationEnabledFn({ data: v }),
    onSuccess: (a) => {
      toast.success(a.enabled ? `“${a.name}” is on` : `“${a.name}” is off`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.automations.list() })
    },
    onError: (err) => toast.error((err as Error).message),
  })

  return (
    <div className="p-4 lg:p-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-display text-foreground mb-1">Automations</h1>
          <p className="text-sm text-muted-foreground">When something happens, do the next thing for you: add people to lists and sequences, email them, make tasks and deals, tell the team.</p>
        </div>
        <Link to="/sales/automations/new">
          <Button leftIcon={<Plus className="w-4 h-4" />}>New automation</Button>
        </Link>
      </div>

      {error ? (
        <p className="text-sm text-destructive">{error.message}</p>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          {data.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-10 text-center mb-8">
              <Workflow className="w-8 h-8 mx-auto text-muted-foreground mb-3" />
              <p className="text-sm font-medium text-foreground">No automations yet</p>
              <p className="text-sm text-muted-foreground mt-1 mb-4 max-w-md mx-auto">Start from one below, or make your own: choose what starts it, then what it does.</p>
              <Link to="/sales/automations/new">
                <Button leftIcon={<Plus className="w-4 h-4" />}>New automation</Button>
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card mb-8">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-3">Automation</th>
                    <th className="px-4 py-3">When</th>
                    <th className="px-4 py-3">Does</th>
                    <th className="px-4 py-3 text-right">Runs</th>
                    <th className="px-4 py-3">Last run</th>
                    <th className="px-4 py-3">On</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((a) => (
                    <tr key={a.id} className="border-b border-border last:border-0 hover:bg-muted/40">
                      <td className="px-4 py-3">
                        <Link to="/sales/automations/$id" params={{ id: a.id }} className="font-medium text-foreground hover:text-accent">
                          {a.name}
                        </Link>
                        <div className="flex gap-1.5 mt-1">
                          {a.failed > 0 && <Badge variant="error">{a.failed} failed lately</Badge>}
                          {a.waiting > 0 && <Badge variant="info">{a.waiting} waiting</Badge>}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground max-w-[16rem]">{describeTrigger(a.trigger, options)}</td>
                      <td className="px-4 py-3 text-muted-foreground max-w-[18rem]">
                        {a.steps.length} {a.steps.length === 1 ? 'step' : 'steps'}: {[...new Set(a.steps.map((k) => STEP_LABELS[k]))].join(', ')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{a.runs.toLocaleString()}</td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                        {a.last_run_at ? when(a.last_run_at) : '—'}
                        {a.next_run_at && <p className="text-xs">Next {when(a.next_run_at)}</p>}
                      </td>
                      <td className="px-4 py-3">
                        <Switch checked={a.enabled} onChange={(enabled) => toggle.mutate({ id: a.id, enabled })} label={`${a.name} on`} disabled={toggle.isPending} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h2 className="text-base font-medium text-foreground mb-3">Start from</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {RECIPES.map((r) => (
              <Link
                key={r.id}
                to="/sales/automations/new"
                search={{ recipe: r.id }}
                className="rounded-xl border border-border bg-card p-4 hover:border-accent transition-colors"
              >
                <p className="text-sm font-medium text-foreground">{r.title}</p>
                <p className="text-[13px] text-muted-foreground mt-1">{r.description}</p>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
