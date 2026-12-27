import { db } from '../db'
import { sales } from '../sales'

/** What the editor, and the copilot, offer an automation to choose from: names and ids only. */
export async function automationOptions() {
  const count = new Map<number, number>()
  for (const lc of db.data.list_contacts) count.set(Number(lc.list_id), (count.get(Number(lc.list_id)) ?? 0) + 1)
  return {
    lists: db.data.lists.map((l) => ({ id: Number(l.id), name: l.name, people: count.get(Number(l.id)) ?? 0 })),
    forms: db.getForms().map((f) => ({ id: f.id, name: f.name })),
    surveys: db.getSurveys().map((s) => ({ id: s.id, name: s.name })),
    sequences: (db.data.sequences ?? []).filter((s) => s.status !== 'archived').map((s) => ({ id: s.id, name: s.name, status: s.status })),
    pipelines: sales.listPipelines().map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name })) })),
    templates: db.getEmailTemplates().map((t) => ({ id: t.id, name: t.name })),
    senders: db.data.senders.map((s) => ({ id: s.id, name: s.name, email: s.email })),
    personas: (db.data.personas ?? []).map((p) => ({ id: p.id, name: p.name })),
    fields: db.getContactFields().map((f) => ({ key: `custom.${f.key}`, label: f.label })),
  }
}
