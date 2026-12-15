import { Plus, X } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import type { AutomationOptions } from '../describe'
import { BUILTIN_FIELDS, CONDITION_ONLY_FIELDS, MAX_CONDITIONS, type AutomationCondition, type ConditionOp } from '../types'
import { ListSelect } from './TriggerFields'
import { ValueSelect } from './ValuePicker'
import type { ValueOption } from '../flow'

const OPS: Record<ConditionOp, string> = { is: 'is', is_not: "isn't", contains: 'contains', is_empty: 'is empty', is_not_empty: "isn't empty" }

/** `values`: what a field condition can look at (their details, the trigger, earlier steps); their details alone when left out. */
export function ConditionsEditor({
  conditions,
  onChange,
  options,
  values,
  emptyText = 'Runs for everyone the trigger brings. Add a condition to narrow it down.',
}: {
  conditions: AutomationCondition[]
  onChange: (c: AutomationCondition[]) => void
  options?: AutomationOptions
  values?: ValueOption[]
  emptyText?: string
}) {
  const set = (i: number, c: AutomationCondition) => onChange(conditions.map((x, j) => (j === i ? c : x)))
  const fields: ValueOption[] = values ?? [...BUILTIN_FIELDS, ...CONDITION_ONLY_FIELDS, ...(options?.fields ?? [])].map((f) => ({ key: f.key, label: f.label, group: 'Their details' }))
  return (
    <div className="space-y-3">
      {conditions.length === 0 && <p className="text-[13px] text-muted-foreground">{emptyText}</p>}
      {conditions.map((c, i) => (
        <div key={i} className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
          <div className="flex items-center gap-2">
            <Select
              aria-label="Condition"
              value={c.kind}
              onChange={(e) => {
                const kind = e.target.value as AutomationCondition['kind']
                set(i, kind === 'field' ? { kind, key: 'job_title', op: 'contains', value: '' } : { kind, listId: 'listId' in c ? c.listId : 0 })
              }}
              className={`${INPUT_CLASS} flex-1`}
            >
              <option value="in_list">They're on a list</option>
              <option value="not_in_list">They're not on a list</option>
              <option value="field">A value</option>
            </Select>
            <Button type="button" variant="ghost" size="sm" aria-label="Remove condition" onClick={() => onChange(conditions.filter((_, j) => j !== i))}>
              <X className="w-4 h-4" />
            </Button>
          </div>
          {c.kind === 'field' ? (
            <>
              <ValueSelect label="Value" value={c.key} onChange={(key) => set(i, { ...c, key })} values={fields} />
              <div className={`grid gap-2 ${c.op === 'is_empty' || c.op === 'is_not_empty' ? 'grid-cols-1' : 'grid-cols-[minmax(7.5rem,10rem)_1fr]'}`}>
                <Select aria-label="Comparison" value={c.op} onChange={(e) => set(i, { ...c, op: e.target.value as ConditionOp })} className={INPUT_CLASS}>
                  {(Object.keys(OPS) as ConditionOp[]).map((op) => (
                    <option key={op} value={op}>
                      {OPS[op]}
                    </option>
                  ))}
                </Select>
                {c.op !== 'is_empty' && c.op !== 'is_not_empty' && (
                  <input aria-label="Value" value={c.value} onChange={(e) => set(i, { ...c, value: e.target.value })} className={INPUT_CLASS} maxLength={500} placeholder="Value" />
                )}
              </div>
            </>
          ) : (
            <ListSelect value={c.listId} onChange={(listId) => set(i, { ...c, listId })} options={options} />
          )}
        </div>
      ))}
      {conditions.length < MAX_CONDITIONS && (
        <Button type="button" variant="secondary" size="sm" leftIcon={<Plus className="w-4 h-4" />} onClick={() => onChange([...conditions, { kind: 'in_list', listId: 0 }])}>
          Add condition
        </Button>
      )}
    </div>
  )
}
