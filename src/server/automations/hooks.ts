// What db.ts tells automations about, without importing them (they import
// db). Automations listen once the server starts (automations/events.ts);
// until then, and in a script that never starts them, nothing listens.

export type ContactChange =
  | { kind: 'contact_added'; email: string }
  | { kind: 'added_to_list'; email: string; listId: number }

type Listener = (change: ContactChange) => void
let listener: Listener | null = null

export function onContactChange(fn: Listener | null) {
  listener = fn
}

/** Never throws: an automation can't break the write that set it off. */
export function contactChanged(change: ContactChange) {
  if (!listener) return
  try {
    listener(change)
  } catch (err) {
    console.error('[Automations] Noting a contact change failed:', err)
  }
}
