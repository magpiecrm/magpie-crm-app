import { Plus, X } from 'lucide-react'
import { Button } from '../../../components/ui/Button'
import { INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import type { AutomationOptions } from '../describe'
import { BUILTIN_FIELDS, CONDITION_ONLY_FIELDS, MAX_CONDITIONS, type AutomationCondition, type ConditionOp } from '../types'
import { ListSelect } from './TriggerFields'
import { grouped } from './ValuePicker'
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
      {conditions.map((c, i) => {
        const noValue = c.kind === 'field' && (c.op === 'is_empty' || c.op === 'is_not_empty')
        const cols = c.kind !== 'field' ? 'grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]' : noValue ? 'grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)_minmax(0,1fr)_auto]'
        const small = `${INPUT_CLASS} !px-2.5 text-[13px]`
        return (
          <div key={i} className={`grid items-center gap-1.5 rounded-lg border border-border bg-muted/30 p-2 ${cols}`}>
            <Select
              aria-label={c.kind === 'field' ? 'Value' : 'Condition'}
              value={c.kind === 'in_list' ? 'list:in' : c.kind === 'not_in_list' ? 'list:not' : c.key}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'list:in' || v === 'list:not') set(i, { kind: v === 'list:in' ? 'in_list' : 'not_in_list', listId: 'listId' in c ? c.listId : 0 })
                else if (c.kind === 'field') set(i, { ...c, key: v })
                else set(i, { kind: 'field', key: v, op: 'is', value: '' })
              }}
              className={small}
            >
              {c.kind === 'field' && !fields.some((f) => f.key === c.key) && <option value={c.key}>{c.key || 'Choose…'}</option>}
              <optgroup label="Lists">
                <option value="list:in">They’re on a list</option>
                <option value="list:not">They’re not on a list</option>
              </optgroup>
              {grouped(fields).map(([group, items]) => (
                <optgroup key={group} label={group}>
                  {items.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            {c.kind === 'field' ? (
              <>
                <Select aria-label="Comparison" value={c.op} onChange={(e) => set(i, { ...c, op: e.target.value as ConditionOp })} className={small}>
                  {(Object.keys(OPS) as ConditionOp[]).map((op) => (
                    <option key={op} value={op}>
                      {OPS[op]}
                    </option>
                  ))}
                </Select>
                {!noValue && <input aria-label="Value" value={c.value} onChange={(e) => set(i, { ...c, value: e.target.value })} className={small} maxLength={500} placeholder="Value" />}
              </>
            ) : (
              <ListSelect value={c.listId} onChange={(listId) => set(i, { ...c, listId })} options={options} />
            )}
            <Button type="button" variant="ghost" size="sm" aria-label="Remove condition" title="Remove condition" onClick={() => onChange(conditions.filter((_, j) => j !== i))}>
              <X className="w-4 h-4" />
            </Button>
          </div>
        )
      })}
      {conditions.length < MAX_CONDITIONS && (
        <Button type="button" variant="secondary" size="sm" leftIcon={<Plus className="w-4 h-4" />} onClick={() => onChange([...conditions, { kind: 'in_list', listId: 0 }])}>
          Add condition
        </Button>
      )}
    </div>
  )
}
