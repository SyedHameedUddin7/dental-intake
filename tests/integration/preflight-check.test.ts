/**
 * The pre-flight check in scripts/check-double-bookings.sql must agree with
 * migration 0013 exactly.
 *
 * It is a hand-written copy of the constraint's expression, and a copy can
 * drift. Drift in the dangerous direction is silent: the check reports "all
 * clear", someone runs the migration against production, and the ALTER TABLE
 * aborts — having named only ONE offending pair, because that is all Postgres
 * reports before it stops.
 *
 * So this suite plants rows that must be reported and rows that must not, then
 * asserts the check and the constraint reach the same verdict on the same data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { closeDb, makePatient, makeProfile, resetTables, sql } from '../support/db'

const CHECK_SQL = readFileSync('scripts/check-double-bookings.sql', 'utf8')
const MIGRATION_SQL = readFileSync(
  'server/db/migrations/0013_prevent_double_booking.sql', 'utf8',
)

let drA = '', drB = '', pat1 = '', pat2 = ''

/** Rows the pre-flight check reports. */
async function conflicts(): Promise<{ visit_a: string; visit_b: string }[]> {
  return await sql.unsafe(CHECK_SQL) as unknown as { visit_a: string; visit_b: string }[]
}

/** Would migration 0013 apply to the data as it stands? */
async function migrationApplies(): Promise<boolean> {
  await sql`ALTER TABLE public.visits DROP CONSTRAINT IF EXISTS visits_no_double_booking`
  try {
    await sql.unsafe(MIGRATION_SQL)
    return true
  } catch {
    return false
  }
}

async function book(provider: string | null, at: string | null, mins: number, status: string, patient = pat1) {
  const [row] = await sql`
    INSERT INTO public.visits (patient_id, provider_id, scheduled_at, duration_minutes, status)
    VALUES (${patient}, ${provider}, ${at}, ${mins}, ${status}::visit_status)
    RETURNING id`
  return row!.id as string
}

beforeAll(async () => {
  await resetTables()
  drA = await makeProfile('dentist', 'Dr Alpha')
  drB = await makeProfile('dentist', 'Dr Beta')
  pat1 = await makePatient('Ada', 'Tester')
  pat2 = await makePatient('Bo', 'Tester')
})

beforeEach(async () => {
  // The constraint has to be absent to plant conflicting rows at all — which
  // is also the state of a database that has not yet had 0013 applied.
  await sql`ALTER TABLE public.visits DROP CONSTRAINT IF EXISTS visits_no_double_booking`
  await sql`DELETE FROM public.visits`
})

afterAll(async () => {
  // Leave the database as the other suites expect to find it.
  await sql`DELETE FROM public.visits`
  await sql`ALTER TABLE public.visits DROP CONSTRAINT IF EXISTS visits_no_double_booking`
  await sql.unsafe(MIGRATION_SQL)
  await closeDb()
})

describe('the pre-flight check is read-only', () => {
  it('contains no statement that could change anything', () => {
    // Comments are stripped first: the file explains at length what it does
    // NOT do, and those words must not trip the check.
    const code = CHECK_SQL.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    expect(code).not.toMatch(/\b(insert|update|delete|drop|truncate|alter|create|grant)\b/i)
    expect(code.trim().toLowerCase().startsWith('select')).toBe(true)
  })

  it('leaves the data untouched when it runs', async () => {
    await book(drA, '2026-04-07T14:00:00Z', 30, 'scheduled')
    await book(drA, '2026-04-07T14:15:00Z', 30, 'scheduled', pat2)
    const before = await sql`SELECT id, status, scheduled_at FROM public.visits ORDER BY id`
    await conflicts()
    const after = await sql`SELECT id, status, scheduled_at FROM public.visits ORDER BY id`
    expect(after).toEqual(before)
  })
})

describe('reports genuine conflicts', () => {
  it.each([
    ['a partial overlap', '2026-04-07T14:00:00Z', 30, 'scheduled', '2026-04-07T14:15:00Z', 30, 'scheduled'],
    ['an exact duplicate', '2026-04-08T09:00:00Z', 30, 'scheduled', '2026-04-08T09:00:00Z', 30, 'scheduled'],
    ['one swallowing the other', '2026-04-09T10:00:00Z', 90, 'scheduled', '2026-04-09T10:30:00Z', 15, 'checked_in'],
    ['two occupying statuses', '2026-04-10T11:00:00Z', 60, 'in_progress', '2026-04-10T11:30:00Z', 30, 'scheduled'],
  ])('reports %s', async (_label, aAt, aMin, aStatus, bAt, bMin, bStatus) => {
    await book(drA, aAt, aMin, aStatus)
    await book(drA, bAt, bMin, bStatus, pat2)
    expect(await conflicts()).toHaveLength(1)
    // And the constraint agrees: it would refuse to be created.
    expect(await migrationApplies()).toBe(false)
  })

  it('reports each colliding pair once, not twice', async () => {
    await book(drA, '2026-04-07T14:00:00Z', 30, 'scheduled')
    await book(drA, '2026-04-07T14:15:00Z', 30, 'scheduled', pat2)
    const rows = await conflicts()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.visit_a).not.toBe(rows[0]!.visit_b)
  })
})

describe('does not report what the constraint permits', () => {
  it.each([
    ['back-to-back bookings that only touch', async () => {
      await book(drA, '2026-05-01T09:00:00Z', 30, 'scheduled')
      await book(drA, '2026-05-01T09:30:00Z', 30, 'scheduled', pat2)
    }],
    ['the same slot for different dentists', async () => {
      await book(drA, '2026-05-01T09:00:00Z', 30, 'scheduled')
      await book(drB, '2026-05-01T09:00:00Z', 30, 'scheduled', pat2)
    }],
    ['a cancelled booking in the slot', async () => {
      await book(drA, '2026-05-02T09:00:00Z', 30, 'cancelled')
      await book(drA, '2026-05-02T09:00:00Z', 30, 'scheduled', pat2)
    }],
    ['a no-show and a completed visit', async () => {
      await book(drA, '2026-05-03T09:00:00Z', 30, 'no_show')
      await book(drA, '2026-05-03T09:00:00Z', 30, 'done', pat2)
    }],
    ['two unassigned bookings at once', async () => {
      await book(null, '2026-05-04T09:00:00Z', 30, 'scheduled')
      await book(null, '2026-05-04T09:00:00Z', 30, 'scheduled', pat2)
    }],
    ['walk-ins with no scheduled time', async () => {
      await book(drA, null, 30, 'checked_in')
      await book(drA, null, 30, 'checked_in', pat2)
    }],
  ])('stays quiet about %s', async (_label, plant) => {
    await plant()
    expect(await conflicts()).toEqual([])
    // And the constraint agrees: it applies cleanly.
    expect(await migrationApplies()).toBe(true)
  })
})

describe('the check predicts the migration', () => {
  it('goes from four conflicts, to none, to a clean apply', async () => {
    // The scenario the script is written for.
    const keep1 = await book(drA, '2026-04-07T14:00:00Z', 30, 'scheduled')
    const drop1 = await book(drA, '2026-04-07T14:15:00Z', 30, 'scheduled', pat2)
    const keep2 = await book(drA, '2026-04-08T09:00:00Z', 30, 'scheduled')
    const drop2 = await book(drA, '2026-04-08T09:00:00Z', 30, 'scheduled', pat2)
    const keep3 = await book(drB, '2026-04-10T11:00:00Z', 60, 'in_progress')
    const drop3 = await book(drB, '2026-04-10T11:30:00Z', 30, 'scheduled', pat2)
    // Legitimate rows that must survive untouched.
    await book(drA, '2026-05-01T09:00:00Z', 30, 'scheduled')
    await book(drA, '2026-05-01T09:30:00Z', 30, 'scheduled', pat2)

    expect(await conflicts()).toHaveLength(3)
    expect(await migrationApplies()).toBe(false)

    // Resolve exactly what the check named — nothing else.
    await sql`ALTER TABLE public.visits DROP CONSTRAINT IF EXISTS visits_no_double_booking`
    await sql`UPDATE public.visits SET status = 'cancelled'
              WHERE id IN (${drop1}, ${drop2}, ${drop3})`

    expect(await conflicts()).toEqual([])
    expect(await migrationApplies()).toBe(true)

    // The bookings that were kept are still there and still active.
    const live = await sql`SELECT id FROM public.visits WHERE status <> 'cancelled'`
    const liveIds = live.map((r) => r.id)
    for (const id of [keep1, keep2, keep3]) expect(liveIds).toContain(id)
  })
})
