export const AUDIT_ACTIONS = ['view', 'create', 'update', 'delete'] as const
export type AuditActionType = (typeof AUDIT_ACTIONS)[number]

// One row in the audit trail, as shown to admins.
export type AuditEntry = {
  id: string
  actorId: string | null
  actorName: string | null
  action: AuditActionType
  entityType: string
  entityId: string | null
  metadata: Record<string, unknown> | null
  createdAt: string
}

// --- Pagination ---
//
// Keyset ("cursor") pagination, not OFFSET. The audit trail is append-only and
// is the fastest-growing table in the schema, and OFFSET makes the database
// walk and discard every skipped row — page 50 costs fifty times page 1. A
// cursor costs the same for every page.
//
// It is also correct under writes, which OFFSET is not: new entries arrive at
// the top of a DESC ordering while someone is paging, which shifts every
// offset and makes rows repeat or vanish. The cursor names a fixed position in
// the ordering instead.

export const AUDIT_PAGE_SIZE = 50
export const AUDIT_MAX_PAGE_SIZE = 200

/**
 * Position in the `(created_at DESC, id DESC)` ordering. `id` is the
 * tie-breaker: timestamps collide (`logAudit` writes several rows in the same
 * millisecond during one request), and without it a page boundary landing
 * inside a tie would skip or repeat rows.
 */
export type AuditCursor = { createdAt: string; id: string }

/**
 * Serialised for the query string as `<iso>|<uuid>`.
 *
 * Deliberately not base64: this module is imported by the browser as well as
 * the server, and `Buffer` does not exist in the client bundle. Neither half
 * of the cursor needs escaping in a query value, so plain text is both
 * isomorphic and readable in a network log.
 */
export function encodeAuditCursor(c: AuditCursor): string {
  return `${c.createdAt}|${c.id}`
}

/**
 * Returns undefined for anything malformed rather than throwing. A cursor
 * arrives from the query string, so it is user input: it is validated here
 * and never interpolated into SQL unchecked.
 */
export function decodeAuditCursor(raw: unknown): AuditCursor | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  const sep = raw.lastIndexOf('|')
  if (sep <= 0) return undefined
  const createdAt = raw.slice(0, sep)
  const id = raw.slice(sep + 1)
  if (Number.isNaN(Date.parse(createdAt))) return undefined
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return undefined
  return { createdAt, id }
}

export type AuditPage = {
  entries: AuditEntry[]
  /** Pass back as `?cursor=` for the next page. `null` when there are none. */
  nextCursor: string | null
}
