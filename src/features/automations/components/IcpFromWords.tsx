import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { INPUT_CLASS } from '../../../components/ui/Field'
import { queryKeys } from '../../../queryKeys'
import { personaFromWordsFn } from '../../../server/functions'

/**
 * "Describe them in words": the AI turns a description of who to reach into a persona (its search
 * filters), saved on Personas, and the step uses it. Done once here, not on every run, so every
 * run searches with the same filters and a search carries on from where the last one stopped.
 */
export function IcpFromWords({ onMade }: { onMade: (personaId: string) => void }) {
  const [text, setText] = useState('')
  const qc = useQueryClient()
  const make = useMutation({
    mutationFn: () => personaFromWordsFn({ data: { description: text } }),
    onSuccess: async (made) => {
      // The step's list of personas has to hold the new one before the step points at it.
      await qc.invalidateQueries({ queryKey: queryKeys.automations.options() })
      qc.invalidateQueries({ queryKey: queryKeys.prospects.personas() })
      onMade(made.id)
      setText('')
    },
  })
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
      <label htmlFor="icp-words" className="block text-[13px] font-medium text-foreground">
        Or describe who you want, and the AI makes a persona
      </label>
      <textarea
        id="icp-words"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        maxLength={1000}
        className={`${INPUT_CLASS} resize-y`}
        placeholder="e.g. Heads of operations at UK logistics firms with 50 to 200 staff"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" size="sm" leftIcon={<Sparkles className="h-4 w-4" />} isLoading={make.isPending} disabled={!text.trim()} onClick={() => make.mutate()}>
          Make a persona
        </Button>
        <span className="text-[13px] text-foreground/70">Saved on Personas, so every run searches the same way.</span>
      </div>
      {make.isError && <p className="text-[13px] text-destructive">{(make.error as Error).message}</p>}
    </div>
  )
}
