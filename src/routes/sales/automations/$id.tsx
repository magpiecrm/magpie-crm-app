import { useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, Play, Trash2 } from 'lucide-react'
import { queryKeys } from '../../../queryKeys'
import {
  automationFn,
  automationOptionsFn,
  automationRunsFn,
  deleteAutomationFn,
  duplicateAutomationFn,
  setAutomationEnabledFn,
  updateAutomationFn,
} from '../../../server/functions'
import type { AutomationInputData } from '../../../server/functions/automations'
import { Badge } from '../../../components/ui/Badge'
import { Button } from '../../../components/ui/Button'
import { Notice } from '../../../components/ui/Notice'
import { Switch } from '../../../components/ui/Switch'
import { confirmDialog } from '../../../components/ui/confirm'
import { toast } from '../../../components/ui/toast'
import { AutomationEditor } from '../../../features/automations/components/AutomationEditor'
import { RunNowDialog } from '../../../features/automations/components/RunNowDialog'
import { RunsList } from '../../../features/automations/components/RunsList'
import { describeTrigger, when } from '../../../features/automations/describe'

type Tab = 'runs' | 'edit'

export const Route = createFileRoute('/sales/automations/$id')({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab; created?: boolean } => ({
    tab: search.tab === 'edit' ? 'edit' : undefined,
    created: search.created === true || search.created === 'true' ? true : undefined,
  }),
  component: AutomationPage,
})

function AutomationPage() {
  const { id } = Route.useParams()
  const { tab = 'runs', created } = Route.useSearch()
  const navigate = useNavigate({ from: '/sales/automations/$id' })
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useQuery({ queryKey: queryKeys.automations.automation(id), queryFn: () => automationFn({ data: { id } }) })
  const { data: runs = [] } = useQuery({ queryKey: queryKeys.automations.runs(id), queryFn: () => automationRunsFn({ data: { id } }), refetchInterval: 10_000 })
  const { data: options } = useQuery({ queryKey: queryKeys.automations.options(), queryFn: () => automationOptionsFn() })
  const [running, setRunning] = useState(false)
  // The editor's draft starts again from what's saved each time it's saved.
  const [editorKey, setEditorKey] = useState(0)

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.automations.automation(id) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.automations.runs(id) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.automations.list(), exact: true })
  }
  const setEnabled = useMutation({
    mutationFn: (enabled: boolean) => setAutomationEnabledFn({ data: { id, enabled } }),
    onSuccess: (a) => {
      toast.success(a.enabled ? 'Switched on' : 'Switched off', { description: a.enabled ? undefined : 'Runs waiting to carry on were stopped.' })
      refresh()
    },
    onError: (err) => toast.error((err as Error).message),
  })
  const save = useMutation({
    mutationFn: (draft: AutomationInputData) => updateAutomationFn({ data: { id, automation: draft } }),
    onSuccess: () => {
      toast.success('Saved')
      setEditorKey((k) => k + 1)
      refresh()
      navigate({ search: {} })
    },
  })
  const duplicate = useMutation({
    mutationFn: () => duplicateAutomationFn({ data: { id } }),
    onSuccess: (a) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.automations.list(), exact: true })
      navigate({ to: '/sales/automations/$id', params: { id: a.id }, search: { tab: 'edit' } })
    },
    onError: (err) => toast.error((err as Error).message),
  })
  const remove = useMutation({
    mutationFn: () => deleteAutomationFn({ data: { id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.automations.list(), exact: true })
      navigate({ to: '/sales/automations' })
    },
    onError: (err) => toast.error((err as Error).message),
  })

  if (isLoading) return <div className="p-8 text-sm text-muted-foreground">Loading…</div>
  if (error || !data) return <div className="p-8 text-sm text-destructive">{error?.message ?? 'Automation not found'}</div>
  const a = data.automation
  const draft: AutomationInputData = { name: a.name, trigger: a.trigger, conditions: a.conditions, flow: a.flow, once_per_contact: a.once_per_contact }

  return (
    <div className="p-4 lg:p-8 max-w-5xl mx-auto">
      <Link to="/sales/automations" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Automations
      </Link>
      <header className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <h1 className="text-2xl font-display text-foreground break-words">{a.name}</h1>
            <Badge variant={a.enabled ? 'success' : 'default'}>{a.enabled ? 'On' : 'Off'}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {describeTrigger(a.trigger, options)}
            {a.next_run_at && ` · next ${when(a.next_run_at)}`}
            {' · '}
            {(a.runs ?? 0).toLocaleString()} {a.runs === 1 ? 'run' : 'runs'}
            {data.waiting > 0 && ` · ${data.waiting} waiting`}
            {a.once_per_contact && ` · once for each person (${data.ranFor.toLocaleString()} so far)`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-2 text-sm text-foreground mr-2">
            <Switch checked={a.enabled} onChange={(on) => setEnabled.mutate(on)} label="Switched on" disabled={setEnabled.isPending} />
            {a.enabled ? 'On' : 'Off'}
          </label>
          <Button variant="secondary" leftIcon={<Play className="w-4 h-4" />} onClick={() => setRunning(true)}>
            Run now
          </Button>
          <Button variant="secondary" leftIcon={<Copy className="w-4 h-4" />} onClick={() => duplicate.mutate()} isLoading={duplicate.isPending}>
            Duplicate
          </Button>
          <Button
            variant="ghost"
            aria-label="Delete automation"
            onClick={async () => {
              const ok = await confirmDialog({
                title: `Delete “${a.name}”?`,
                message: 'It stops, runs waiting to carry on are dropped, and its run log goes. What it already did stays done.',
                confirmLabel: 'Delete automation',
                tone: 'danger',
              })
              if (ok) remove.mutate()
            }}
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      </header>

      {created && !a.enabled && (
        <Notice level="info" className="mb-5">
          Saved, and switched off. Try it with Run now on one contact, then switch it on to run by itself.
        </Notice>
      )}

      <div role="tablist" className="flex gap-1 border-b border-border mb-5">
        {(
          [
            ['runs', 'Runs'],
            ['edit', 'Edit'],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => navigate({ search: t === 'runs' ? {} : { tab: t }, replace: true })}
            className={`px-3 py-2 text-sm -mb-px border-b-2 transition-colors ${tab === t ? 'border-accent text-foreground font-medium' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'runs' ? (
        <RunsList runs={runs} />
      ) : (
        <AutomationEditor
          key={editorKey}
          initial={draft}
          options={options}
          saving={save.isPending}
          error={save.error ? (save.error as Error).message : null}
          submitLabel="Save changes"
          onSubmit={(d) => save.mutate(d)}
          onCancel={() => navigate({ search: {}, replace: true })}
        />
      )}

      {running && (
        <RunNowDialog
          id={id}
          name={a.name}
          options={options}
          oncePerContact={a.once_per_contact}
          onClose={() => setRunning(false)}
          onDone={({ queued, leftOut }) => {
            setRunning(false)
            toast.success(queued ? `Running for ${queued === 1 ? 'one' : queued.toLocaleString()}` : 'Nothing to run', {
              description: leftOut ? `${leftOut.toLocaleString()} left out: it has already run for them.` : undefined,
            })
            refresh()
            navigate({ search: {}, replace: true })
          }}
        />
      )}
    </div>
  )
}
