/**
 * Keyset pagination over the audit trail.
 *
 * The case worth testing is the one OFFSET gets wrong and a naive cursor also
 * gets wrong: ties. `logAudit` writes several rows inside a single request, so
 * identical `created_at` values are normal rather than exotic, and a page
 * boundary landing inside a tie will silently drop or repeat entries. The
 * tie-break on `id` is what prevents that, and the tests below are built from
 * rows that deliberately share a timestamp.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import handler from '../../server/api/audit.get'
import { AUDIT_PAGE_SIZE, decodeAuditCursor, type AuditPage } from '#shared/schemas/audit'
import { callHandler } from '../support/api'
import { actAs } from '../support/stubs/supabase-server'
import { closeDb, makeProfile, resetTables, sql } from '../support/db'

let admin = ''
let frontDesk = ''

const page = (query: Record<string, string> = {}) =>
  callHandler<AuditPage>(handler, { route: '/api/audit', query })

/** `n` entries, all sharing ONE timestamp, so every boundary lands in a tie. */
async function seedTied(n: number, at = '2026-01-01T00:00:00Z') {
  await sql`DELETE FROM public.audit_log`
  await sql`
    INSERT INTO public.audit_log (actor_id, action, entity_type, entity_id, created_at, metadata)
    SELECT ${admin}, 'view'::audit_action, 'patient', gen_random_uuid(), ${at}::timestamptz,
           jsonb_build_object('n', g)
    FROM generate_series(1, ${n}) g`
}

/** `n` entries one second apart — the ordinary case. */
async function seedSpread(n: number) {
  await sql`DELETE FROM public.audit_log`
  await sql`
    INSERT INTO public.audit_log (actor_id, action, entity_type, entity_id, created_at, metadata)
    SELECT ${admin}, 'view'::audit_action, 'patient', gen_random_uuid(),
           timestamptz '2026-01-01 00:00:00Z' + (g || ' seconds')::interval,
           jsonb_build_object('n', g)
    FROM generate_series(1, ${n}) g`
}

/** Walk every page and collect the ids, as a client clicking "Load more" would. */
async function walkAll(limit: number) {
  const ids: string[] = []
  let cursor: string | null = null
  for (let guard = 0; guard < 50; guard++) {
    const res: { body: AuditPage } = await page({
      limit: String(limit),
      ...(cursor ? { cursor } : {}),
    })
    ids.push(...res.body.entries.map((e) => e.id))
    cursor = res.body.nextCursor
    if (!cursor) return ids
  }
  throw new Error('pagination did not terminate')
}

beforeAll(async () => {
  await resetTables()
  admin = await makeProfile('admin', 'Test Admin')
  frontDesk = await makeProfile('front_desk', 'Test Front Desk')
})

beforeEach(() => actAs(admin))

afterAll(closeDb)

describe('GET /api/audit — paging', () => {
  it('returns a page and a cursor when more remain', async () => {
    await seedSpread(10)
    const res = await page({ limit: '4' })
    expect(res.body.entries).toHaveLength(4)
    expect(res.body.nextCursor).toBeTruthy()
  })

  it('returns a null cursor on the last page', async () => {
    await seedSpread(3)
    const res = await page({ limit: '10' })
    expect(res.body.entries).toHaveLength(3)
    expect(res.body.nextCursor).toBeNull()
  })

  it('returns a null cursor when the page is exactly full', async () => {
    // The off-by-one that `limit + 1` exists to get right: 4 rows and a page
    // size of 4 is the LAST page, not a full page with more behind it.
    await seedSpread(4)
    const res = await page({ limit: '4' })
    expect(res.body.entries).toHaveLength(4)
    expect(res.body.nextCursor).toBeNull()
  })

  it('is empty, with no cursor, when there is nothing to show', async () => {
    await sql`DELETE FROM public.audit_log`
    const res = await page()
    expect(res.body.entries).toEqual([])
    expect(res.body.nextCursor).toBeNull()
  })

  it('walks every row exactly once, with no gaps or repeats', async () => {
    await seedSpread(23)
    const ids = await walkAll(5)
    expect(ids).toHaveLength(23)
    expect(new Set(ids).size).toBe(23)
  })

  it('newest first', async () => {
    await seedSpread(5)
    const res = await page()
    const times = res.body.entries.map((e) => Date.parse(e.createdAt))
    expect(times).toEqual([...times].sort((a, b) => b - a))
  })
})

describe('GET /api/audit — ties on created_at', () => {
  // Without the id tie-break every one of these fails: the boundary row is
  // either returned twice or skipped entirely.
  it('walks rows that all share one timestamp, exactly once each', async () => {
    await seedTied(20)
    const ids = await walkAll(6)
    expect(ids).toHaveLength(20)
    expect(new Set(ids).size).toBe(20)
  })

  it('does not repeat the boundary row across two pages', async () => {
    await seedTied(10)
    const first = await page({ limit: '5' })
    const second = await page({ limit: '5', cursor: first.body.nextCursor! })
    const overlap = first.body.entries
      .map((e) => e.id)
      .filter((id) => second.body.entries.some((e) => e.id === id))
    expect(overlap).toEqual([])
  })

  it('still terminates when every row is tied', async () => {
    await seedTied(7)
    expect(await walkAll(2)).toHaveLength(7)
  })
})

describe('GET /api/audit — cursor validation', () => {
  it.each([
    ['garbage', 'not a cursor at all'],
    ['2026-01-01T00:00:00Z', 'a timestamp with no id'],
    ['not-a-date|00000000-0000-4000-8000-000000000001', 'an unparseable timestamp'],
    ['2026-01-01T00:00:00Z|not-a-uuid', 'a malformed id'],
    ["2026-01-01T00:00:00Z|' OR 1=1 --", 'an injection attempt'],
  ])('ignores %s (%s) rather than failing', async (cursor) => {
    await seedSpread(5)
    const res = await page({ limit: '3', cursor })
    // A bad cursor reads as "no cursor": the first page, not a 500 and not
    // an unfiltered dump.
    expect(res.status).toBe(200)
    expect(res.body.entries).toHaveLength(3)
  })

  it('round-trips through decode', async () => {
    await seedSpread(5)
    const res = await page({ limit: '2' })
    const decoded = decodeAuditCursor(res.body.nextCursor)
    expect(decoded).toBeTruthy()
    expect(decoded!.id).toBe(res.body.entries.at(-1)!.id)
  })
})

describe('GET /api/audit — limits and filters', () => {
  it('defaults to the shared page size', async () => {
    await seedSpread(AUDIT_PAGE_SIZE + 10)
    expect((await page()).body.entries).toHaveLength(AUDIT_PAGE_SIZE)
  })

  it('clamps an absurd limit instead of honouring it', async () => {
    await seedSpread(10)
    const res = await page({ limit: '99999' })
    // Falls back to the default rather than letting a caller ask for the
    // whole table in one request.
    expect(res.body.entries.length).toBeLessThanOrEqual(AUDIT_PAGE_SIZE)
  })

  it('carries a filter across pages', async () => {
    await seedSpread(10)
    await sql`UPDATE public.audit_log SET action = 'create'::audit_action
              WHERE id IN (SELECT id FROM public.audit_log ORDER BY created_at DESC LIMIT 4)`

    let cursor: string | null = null
    const seen: string[] = []
    for (let i = 0; i < 10; i++) {
      const res: { body: AuditPage } = await page({
        action: 'create', limit: '2', ...(cursor ? { cursor } : {}),
      })
      seen.push(...res.body.entries.map((e) => e.action))
      cursor = res.body.nextCursor
      if (!cursor) break
    }
    expect(seen).toHaveLength(4)
    expect(seen.every((a) => a === 'create')).toBe(true)
  })

  it('stays admin-only', async () => {
    actAs(frontDesk)
    expect((await page()).status).toBe(403)
  })
})
