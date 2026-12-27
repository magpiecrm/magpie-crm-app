import { useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { queryKeys } from '../../../queryKeys'
import { automationOptionsFn, createAutomationFn } from '../../../server/functions'
import type { AutomationInputData } from '../../../server/functions/automations'
import { AutomationEditor } from '../../../features/automations/components/AutomationEditor'
import { RECIPES } from '../../../features/automations/recipes'

export const Route = createFileRoute('/sales/automations/new')({
  validateSearch: (search: Record<string, unknown>): { recipe?: string } => ({
    recipe: typeof search.recipe === 'string' && RECIPES.some((r) => r.id === search.recipe) ? search.recipe : undefined,
  }),
  component: NewAutomationPage,
})

const blank = (): AutomationInputData => ({ name: '', trigger: { kind: 'contact_added' }, conditions: [], flow: [], once_per_contact: true })

function NewAutomationPage() {
  const { recipe } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: options, isLoading } = useQuery({ queryKey: queryKeys.automations.options(), queryFn: () => automationOptionsFn() })
  // Worked out once: the time zone is the browser's, so not on the server's first render.
  const [initial] = useState(() => RECIPES.find((r) => r.id === recipe)?.draft(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? blank())
  const create = useMutation({
    mutationFn: (draft: AutomationInputData) => createAutomationFn({ data: draft }),
    onSuccess: (a) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.automations.list() })
      navigate({ to: '/sales/automations/$id', params: { id: a.id }, search: { created: true } })
    },
  })

  return (
    <div className="p-4 lg:p-8 max-w-6xl mx-auto">
      <Link to="/sales/automations" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Automations
      </Link>
      <h1 className="text-2xl font-display text-foreground mb-1">New automation</h1>
      <p className="text-sm text-muted-foreground mb-6">It's saved switched off, so you can look it over and try it on one contact before it runs by itself.</p>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <AutomationEditor
          initial={initial}
          options={options}
          saving={create.isPending}
          error={create.error ? (create.error as Error).message : null}
          submitLabel="Save automation"
          onSubmit={(draft) => create.mutate(draft)}
          onCancel={() => navigate({ to: '/sales/automations' })}
        />
      )}
    </div>
  )
}
