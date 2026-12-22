export interface DraftRow {
  projectId: number | null
  taskId: number | null
  matched: boolean
  billable?: boolean
  skip: boolean
  ticket?: { id: number; subject: string }
}

export type RowStatus = 'held' | 'confirmed'
export type Receipt = { kind: 'created' | 'confirmed' | 'not-sent' | 'held'; message?: string }

function item(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function id(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function readDraft(storage: Storage, key: string): Map<string, DraftRow> {
  const value = item(JSON.parse(storage.getItem(key) || '{}'))
  return new Map(Object.entries(value ?? {}).flatMap(([identity, raw]) => {
    const row = item(raw)
    if (!row || !(row.projectId === null || id(row.projectId)) || !(row.taskId === null || id(row.taskId))) return []
    const ticket = item(row.ticket)
    return [[identity, {
      projectId: row.projectId, taskId: row.taskId, matched: row.matched === true,
      skip: row.skip === true, billable: typeof row.billable === 'boolean' ? row.billable : undefined,
      ticket: ticket && id(ticket.id) && typeof ticket.subject === 'string' ? { id: ticket.id, subject: ticket.subject } : undefined,
    }] as const]
  }))
}

export function writeDraft(storage: Storage, key: string, rows: Map<string, DraftRow>) {
  storage.setItem(key, JSON.stringify(Object.fromEntries(rows)))
}

const legacyNotSent = new Set([
  'Batch time limit reached; no Teamwork write sent for this entry.',
  'Task not verified for the selected project; no Teamwork write sent.',
])

export function classifyReceipt(eventId: string, raw: unknown): Receipt {
  const held: Receipt = { kind: 'held' }
  const payload = item(raw)
  if (!payload || !['ok', 'partial'].includes(String(payload.status))) return held
  const { created, skipped, errors } = payload
  if (!Array.isArray(created) || !Array.isArray(skipped) || !Array.isArray(errors) || created.length + skipped.length + errors.length !== 1) return held
  const row = item([...created, ...skipped, ...errors][0])
  if (!row || row.eventId !== eventId) return held
  if (created.length && payload.status === 'ok') return { kind: 'created' }
  if (skipped.length && payload.status === 'ok' && row.reason === 'already submitted') return { kind: 'confirmed' }
  if (errors.length && payload.status === 'partial') {
    const message = typeof row.error === 'string' ? row.error.slice(0, 500) : undefined
    if (row.delivery === 'not-sent' || (row.delivery === undefined && typeof row.error === 'string' && legacyNotSent.has(row.error))) return { kind: 'not-sent', message }
    return { kind: 'held', message }
  }
  // Other explicit skips are no-write outcomes, not confirmation that time exists.
  if (skipped.length && payload.status === 'ok' && ['zero duration', 'already linked in Teamwork'].includes(String(row.reason))) return { kind: 'not-sent', message: String(row.reason) }
  return held
}
