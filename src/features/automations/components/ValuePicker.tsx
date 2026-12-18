import { INPUT_CLASS } from '../../../components/ui/Field'
import { Select } from '../../../components/ui/Select'
import type { ValueOption } from '../flow'

/** Options grouped as the picker shows them: their details, the trigger, then each earlier step. */
export function grouped(values: ValueOption[]) {
  const groups = new Map<string, ValueOption[]>()
  for (const v of values) groups.set(v.group, [...(groups.get(v.group) ?? []), v])
  return [...groups]
}

/** Chooses a value: a field, the trigger, or what an earlier step gave. */
export function ValueSelect({ value, onChange, values, id, label }: { value: string; onChange: (key: string) => void; values: ValueOption[]; id?: string; label?: string }) {
  const known = values.some((v) => v.key === value)
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS}>
      {!known && <option value={value}>{value || 'Choose…'}</option>}
      {grouped(values).map(([group, items]) => (
        <optgroup key={group} label={group}>
          {items.map((v) => (
            <option key={v.key} value={v.key}>
              {v.label}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  )
}

/** "Insert a value…": puts a value's token at the end of a text. */
export function InsertValue({ values, onPick, label = 'Insert a value' }: { values: ValueOption[]; onPick: (key: string) => void; label?: string }) {
  if (!values.length) return null
  return (
    <div className="-mt-1 flex justify-end">
      <Select aria-label={label} value="" onChange={(e) => e.target.value && onPick(e.target.value)} className={`${INPUT_CLASS} !min-h-[32px] !w-auto !border-dashed !py-1 text-[13px] text-foreground/75`}>
        <option value="">{`{ } Insert a value…`}</option>
        {grouped(values).map(([group, items]) => (
          <optgroup key={group} label={group}>
            {items.map((v) => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
    </div>
  )
}
