import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '../../../components/ui/Button'
import { Dialog, DialogBody, DialogFooter } from '../../../components/ui/Dialog'
import { Field, INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import { runAutomationFn } from '../../../server/functions'
import type { AutomationOptions } from '../describe'

type Who = 'list' | 'contact' | 'nobody'

/** Runs an automation now, whatever its trigger: for a list, one contact, or once for nobody. */
export function RunNowDialog({
  id,
  name,
  options,
  oncePerContact,
  onClose,
  onDone,
}: {
  id: string
  name: string
  options?: AutomationOptions
  oncePerContact: boolean
  onClose: () => void
  onDone: (result: { queued: number; leftOut: number }) => void
}) {
  const [who, setWho] = useState<Who>('list')
  const [listId, setListId] = useState('')
  const [email, setEmail] = useState('')
  // A second click before the first has shown as running would start the run twice.
  const started = useRef(false)
  const run = useMutation({
    mutationFn: () =>
      runAutomationFn({ data: { id, ...(who === 'list' ? { listId: Number(listId) } : who === 'contact' ? { email: email.trim() } : {}) } }),
    onSuccess: (r) => onDone(r),
    onError: () => {
      started.current = false
    },
  })
  const ready = who === 'nobody' || (who === 'list' ? Boolean(listId) : /\S+@\S+/.test(email))
  return (
    <Dialog isOpen onClose={onClose} title={`Run “${name}” now`} description="Its trigger isn't needed: it runs straight away, even while it's switched off." className="sm:max-w-md">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready || started.current) return
          started.current = true
          run.mutate()
        }}
        className="flex min-h-0 flex-col"
      >
        <DialogBody className="space-y-4">
          <Field label="Run it for">
            <Select id="run-who" value={who} onChange={(e) => setWho(e.target.value as Who)} className={INPUT_CLASS}>
              <option value="list">Everyone on a list</option>
              <option value="contact">One contact</option>
              <option value="nobody">Nobody: run once</option>
            </Select>
          </Field>
          {who === 'list' && (
            <Field label="List" hint={oncePerContact ? 'Anyone it has already run for is left out: it runs once for each person.' : undefined}>
              <Select id="run-list" value={listId} onChange={(e) => setListId(e.target.value)} className={INPUT_CLASS}>
                <option value="">Choose a list…</option>
                {options?.lists.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    {l.name} ({l.people.toLocaleString()})
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {who === 'contact' && (
            <Field label="Their email">
              <input id="run-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT_CLASS} autoFocus />
            </Field>
          )}
        </DialogBody>
        <DialogFooter>
          {run.error && <p className="text-[13px] text-destructive sm:mr-auto">{(run.error as Error).message}</p>}
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={run.isPending} disabled={!ready}>
            Run now
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
