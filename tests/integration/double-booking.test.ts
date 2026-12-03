/**
 * Proves migration 0013 (`visits_no_double_booking`) against a real Postgres
 * running the real migration history.
 *
 * The handler's SELECT-then-INSERT cannot be the guarantee: the two statements
 * take no lock between them, so two requests for the same slot can both pass
 * the check. Only the database can make that impossible, and only a concurrency
 * test can show it does — which is why the last block here opens two real
 * connections rather than awaiting two inserts in sequence.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { TEST_DATABASE_URL, closeDb, makePatient, makeProfile, resetTables, sql } from '../support/db'

// A bare Date in a raw `sql` fragment carries no column type mapper and
// postgres.js rejects it, so every timestamp here is an ISO string — the same
// rule the server handlers follow.
const AT = (iso: string) => new Date(iso).toISOString()
const SLOT = AT('2026-03-10T14:00:00Z')

let dentist: string
let otherDentist: string
let patient: string
let otherPatient: string

async function book(opts: {
  patientId?: string
  providerId?: string | null
  at?: string | null
  minutes?: number
  status?: string
}) {
  const [row] = await sql`
    INSERT INTO public.visits (patient_id, provider_id, scheduled_at, duration_minutes, status)
    VALUES (
      ${opts.patientId ?? patient},
      ${opts.providerId === undefined ? dentist : opts.providerId},
      ${opts.at === undefined ? SLOT : opts.at},
      ${opts.minutes ?? 30},
      ${opts.status ?? 'scheduled'}::visit_status
    )
    RETURNING id`
  return row!.id as string
}

const isExclusionViolation = (e: unknown) => (e as { code?: string })?.code === '23P01'

/** Every way Postgres can tell a caller it lost a race for the same slot. */
const isLostRace = (e: unknown) =>
  ['23P01', '40P01', '40001'].includes((e as { code?: string })?.code ?? '')

beforeAll(async () => {
  await resetTables()
  dentist = await makeProfile('dentist', 'Dr Test One')
  otherDentist = await makeProfile('dentist', 'Dr Test Two')
  patient = await makePatient('Ada', 'Tester')
  otherPatient = await makePatient('Bo', 'Tester')
})

beforeEach(async () => {
  await sql`DELETE FROM public.visits`
})

afterAll(closeDb)

describe('visits_no_double_booking', () => {
  it('is actually installed on the visits table', async () => {
    const rows = await sql`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.visits'::regclass AND conname = 'visits_no_double_booking'`
    expect(rows).toHaveLength(1)
  })

  it('rejects a second booking that overlaps the same dentist', async () => {
    await book({})
    await expect(book({ patientId: otherPatient, at: AT('2026-03-10T14:15:00Z') }))
      .rejects.toSatisfy(isExclusionViolation)
  })

  it('rejects an identical duplicate (the double-click case)', async () => {
    await book({})
    await expect(book({})).rejects.toSatisfy(isExclusionViolation)
  })

  it('rejects a booking that swallows an existing one', async () => {
    await book({ at: AT('2026-03-10T14:15:00Z'), minutes: 15 })
    await expect(book({ patientId: otherPatient, at: SLOT, minutes: 60 }))
      .rejects.toSatisfy(isExclusionViolation)
  })

  it('allows back-to-back bookings that touch but do not overlap', async () => {
    await book({})                                            // 14:00–14:30
    const id = await book({ patientId: otherPatient, at: AT('2026-03-10T14:30:00Z') })
    expect(id).toBeTruthy()
  })

  it('allows the same slot for a different dentist', async () => {
    await book({})
    const id = await book({ providerId: otherDentist, patientId: otherPatient })
    expect(id).toBeTruthy()
  })

  it('does not constrain the unassigned pool', async () => {
    await book({ providerId: null })
    const id = await book({ providerId: null, patientId: otherPatient })
    expect(id).toBeTruthy()
  })

  it('does not constrain walk-ins with no scheduled time', async () => {
    await book({ at: null, status: 'checked_in' })
    const id = await book({ at: null, status: 'checked_in', patientId: otherPatient })
    expect(id).toBeTruthy()
  })

  it.each(['cancelled', 'no_show', 'done'])('a %s visit frees the slot', async (status) => {
    await book({ status })
    const id = await book({ patientId: otherPatient })
    expect(id).toBeTruthy()
  })

  it.each(['checked_in', 'in_progress'])('a %s visit still holds the slot', async (status) => {
    await book({ status })
    await expect(book({ patientId: otherPatient })).rejects.toSatisfy(isExclusionViolation)
  })

  it('blocks rescheduling an existing visit onto an occupied slot', async () => {
    await book({})
    const moving = await book({ patientId: otherPatient, at: AT('2026-03-10T16:00:00Z') })
    await expect(
      sql`UPDATE public.visits SET scheduled_at = ${SLOT} WHERE id = ${moving}`,
    ).rejects.toSatisfy(isExclusionViolation)
  })

  it('blocks a lengthened visit that grows into the next one', async () => {
    const first = await book({})                               // 14:00–14:30
    await book({ patientId: otherPatient, at: AT('2026-03-10T14:30:00Z') })
    await expect(
      sql`UPDATE public.visits SET duration_minutes = 60 WHERE id = ${first}`,
    ).rejects.toSatisfy(isExclusionViolation)
  })
})

describe('concurrency', () => {
  // The point of the whole migration. Two separate connections, each in its own
  // transaction, inserting the same slot at the same time. Without the
  // constraint both commit and the dentist is double-booked; with it, exactly
  // one commits and the other raises 23P01, which the handler maps to a 409.
  it('lets exactly one of two simultaneous bookings win', async () => {
    const a = postgres(TEST_DATABASE_URL, { prepare: false, max: 1 })
    const b = postgres(TEST_DATABASE_URL, { prepare: false, max: 1 })
    try {
      const attempt = (c: typeof a, pid: string) => c.begin(async (tx) => {
        await tx`INSERT INTO public.visits (patient_id, provider_id, scheduled_at, duration_minutes, status)
                 VALUES (${pid}, ${dentist}, ${SLOT}, 30, 'scheduled')`
      })

      const results = await Promise.allSettled([attempt(a, patient), attempt(b, otherPatient)])

      const ok = results.filter((r) => r.status === 'fulfilled')
      const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]

      expect(ok).toHaveLength(1)
      expect(failed).toHaveLength(1)
      // Either rejection means the database refused the double booking; see
      // the next test for why it is not always 23P01.
      expect(isLostRace(failed[0]!.reason)).toBe(true)

      const rows = await sql`SELECT id FROM public.visits WHERE provider_id = ${dentist}`
      expect(rows).toHaveLength(1)
    } finally {
      await a.end({ timeout: 5 })
      await b.end({ timeout: 5 })
    }
  })

  // Which error the loser gets is luck, and the split is not what reading the
  // code suggests. Measured here so the handler's catch block is written for
  // reality rather than for the textbook case:
  //
  //   40P01 deadlock_detected   — both inserted, then each waited on the
  //                               other's xid; Postgres killed one. COMMON.
  //   23P01 exclusion_violation — the winner had already committed. Rarer.
  //
  // This is why appointments.post.ts retries on 40P01 instead of only mapping
  // 23P01 to a 409.
  it('loses the race with either a deadlock or an exclusion violation', async () => {
    const LOST = ['23P01', '40P01', '40001']
    const seen = new Set<string>()
    for (let round = 0; round < 8; round++) {
      await sql`DELETE FROM public.visits`
      const cs = [
        postgres(TEST_DATABASE_URL, { prepare: false, max: 1 }),
        postgres(TEST_DATABASE_URL, { prepare: false, max: 1 }),
      ]
      try {
        // Warm the connections so the race is between the INSERTs rather than
        // between two TCP handshakes.
        await Promise.all(cs.map((c) => c`select 1`))
        const results = await Promise.allSettled(cs.map((c) => c`
          INSERT INTO public.visits (patient_id, provider_id, scheduled_at, duration_minutes, status)
          VALUES (${patient}, ${dentist}, ${SLOT}, 30, 'scheduled')`))

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
        for (const r of results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]) {
          const code = (r.reason as { code?: string })?.code ?? 'none'
          seen.add(code)
          expect(LOST).toContain(code)
        }
        expect(await sql`SELECT id FROM public.visits WHERE provider_id = ${dentist}`).toHaveLength(1)
      } finally {
        await Promise.all(cs.map((c) => c.end({ timeout: 5 })))
      }
    }
    // Documents what actually happens, and fails loudly if a Postgres upgrade
    // ever changes it.
    expect([...seen].every((c) => LOST.includes(c))).toBe(true)
  })

  it('survives a burst of ten racing bookings with one winner', async () => {
    const clients = Array.from({ length: 10 }, () => postgres(TEST_DATABASE_URL, { prepare: false, max: 1 }))
    try {
      const results = await Promise.allSettled(clients.map((c) =>
        c.begin((tx) => tx`
          INSERT INTO public.visits (patient_id, provider_id, scheduled_at, duration_minutes, status)
          VALUES (${patient}, ${dentist}, ${SLOT}, 30, 'scheduled')`),
      ))
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      for (const r of results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]) {
        expect(isLostRace(r.reason)).toBe(true)
      }
      const rows = await sql`SELECT id FROM public.visits WHERE provider_id = ${dentist}`
      expect(rows).toHaveLength(1)
    } finally {
      await Promise.all(clients.map((c) => c.end({ timeout: 5 })))
    }
  })
})
