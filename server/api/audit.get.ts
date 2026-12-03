import { z } from 'zod'
import { and, eq, desc, lt, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { auditLog, profiles } from '../db/schema'
import {
  AUDIT_MAX_PAGE_SIZE, AUDIT_PAGE_SIZE, decodeAuditCursor, encodeAuditCursor,
  type AuditPage,
} from '#shared/schemas/audit'
import { serverSupabaseUser } from '#supabase/server'

// The audit trail is admin-only.
export default defineEventHandler(async (event): Promise<AuditPage> => {
  const claims = await serverSupabaseUser(event)
  const userId = claims?.sub
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (profile.role !== 'admin') throw createError({ statusCode: 403, statusMessage: 'Forbidden' })

  const q = getQuery(event)
  const entityId = z.uuid().optional().catch(undefined).parse(q.entityId)
  const entityType = z.string().max(50).optional().catch(undefined).parse(q.entityType)
  const action = z.enum(['view', 'create', 'update', 'delete']).optional().catch(undefined).parse(q.action)
  const limit = z.coerce.number().int().min(1).max(AUDIT_MAX_PAGE_SIZE)
    .catch(AUDIT_PAGE_SIZE).parse(q.limit)
  const cursor = decodeAuditCursor(q.cursor)

  const conds = [
    entityId ? eq(auditLog.entityId, entityId) : undefined,
    entityType ? eq(auditLog.entityType, entityType) : undefined,
    action ? eq(auditLog.action, action) : undefined,
    // Keyset: "strictly after this position in (created_at DESC, id DESC)".
    // The id tie-break matters — logAudit writes several rows inside one
    // request, so identical timestamps are normal, and a page boundary landing
    // in a tie would otherwise drop or repeat rows.
    //
    // toISOString(): a bare Date in a raw sql fragment carries no column type
    // mapper and postgres.js rejects it.
    cursor
      ? or(
          lt(auditLog.createdAt, new Date(cursor.createdAt)),
          and(
            sql`${auditLog.createdAt} = ${new Date(cursor.createdAt).toISOString()}`,
            lt(auditLog.id, cursor.id),
          ),
        )
      : undefined,
  ].filter(Boolean)

  const rows = await db
    .select({
      id: auditLog.id,
      actorId: auditLog.actorId,
      actorName: profiles.fullName,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      metadata: auditLog.metadata,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(profiles, eq(auditLog.actorId, profiles.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    // One more than asked for: if it comes back, there is another page. This
    // avoids a second COUNT(*) over a table that only grows.
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page.at(-1)

  return {
    entries: page.map((r) => ({
      ...r,
      metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    nextCursor: hasMore && last
      ? encodeAuditCursor({ createdAt: new Date(last.createdAt).toISOString(), id: last.id })
      : null,
  }
})
