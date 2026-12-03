/**
 * The booking endpoint end to end: real handler, real validation, real SQL,
 * real audit write. The unit tests in tests/unit/booking-rules.test.ts cover
 * the decision logic in isolation; this covers the wiring around it, which is
 * where the decision is actually reached.
 *
 * Times are built from LOCAL parts, not `new Date('...Z')`. The working-hours
 * rule is expressed in the practice's local time, and vitest.config.ts pins
 * TZ to America/New_York so these assertions mean the same thing everywhere.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import handler from '../../server/api/appointments.post'
import { callHandler } from '../support/api'
import { actAs } from '../support/stubs/supabase-server'
import { closeDb, makePatient, makeProfile, resetTables, sql } from '../support/db'

/** A local wall-clock time on a known weekday, as the ISO string the API takes. */
function localAt(year: number, month: number, day: number, hour: number, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString()
}

// 2026-03-10 is a Tuesday; 2026-03-15 is a Sunday.
const TUE_10AM = localAt(2026, 3, 10, 10)
const TUE_1030 = localAt(2026, 3, 10, 10, 30)
const TUE_7AM = localAt(2026, 3, 10, 7)
const TUE_6PM = localAt(2026, 3, 10, 18)

let admin = ''
let frontDesk = ''
let dentist = ''
let patient = ''

const book = (body: unknown) =>
  callHandler<{ id?: string; conflict?: unknown }>(handler, {
    route: '/api/appointments', method: 'post', body,
  })

beforeAll(async () => {
  await resetTables()
  admin = await makeProfile('admin', 'Test Admin')
  frontDesk = await makeProfile('front_desk', 'Test Front Desk')
  dentist = await makeProfile('dentist', 'Dr Booking')
  patient = await makePatient('Book', 'Tester')
})

beforeEach(async () => {
  await sql`DELETE FROM public.visits`
  await sql`DELETE FROM public.audit_log`
  await sql`DELETE FROM public.provider_hours`
  actAs(frontDesk)
})

afterAll(closeDb)

describe('POST /api/appointments — validation', () => {
  it('400s on an empty body', async () => {
    expect((await book({})).status).toBe(400)
  })

  it('400s on a patientId that is not a uuid', async () => {
    const res = await book({ patientId: 'not-a-uuid', scheduledAt: TUE_10AM, durationMinutes: 30 })
    expect(res.status).toBe(400)
  })

  it('400s on a duration the practice does not offer', async () => {
    const res = await book({ patientId: patient, scheduledAt: TUE_10AM, durationMinutes: 37 })
    expect(res.status).toBe(400)
  })

  it('404s for a patient that does not exist', async () => {
    const res = await book({
      patientId: '00000000-0000-4000-8000-00000000dead',
      scheduledAt: TUE_10AM, durationMinutes: 30,
    })
    expect(res.status).toBe(404)
    expect(res.statusMessage).toBe('Patient not found')
  })
})

describe('POST /api/appointments — working hours', () => {
  it('books inside the practice-wide window', async () => {
    const res = await book({ patientId: patient, scheduledAt: TUE_10AM, durationMinutes: 30 })
    expect(res.status).toBe(201)
    expect(res.body.id).toBeTruthy()
  })

  it('refuses a slot before the practice opens', async () => {
    const res = await book({ patientId: patient, scheduledAt: TUE_7AM, durationMinutes: 30 })
    expect(res.status).toBe(400)
    expect(res.statusMessage).toMatch(/9am|open|hours/i)
  })

  it('refuses a slot after the practice closes', async () => {
    expect((await book({ patientId: patient, scheduledAt: TUE_6PM, durationMinutes: 30 })).status).toBe(400)
  })

  it('refuses an appointment that starts inside the window but runs past the end', async () => {
    const res = await book({
      patientId: patient, scheduledAt: localAt(2026, 3, 10, 16, 30), durationMinutes: 60,
    })
    expect(res.status).toBe(400)
  })

  it("holds a dentist to their OWN hours once configured", async () => {
    // Tuesday (weekday 2) 13:00–15:00 only.
    await sql`INSERT INTO public.provider_hours (provider_id, weekday, start_minute, end_minute)
              VALUES (${dentist}, 2, ${13 * 60}, ${15 * 60})`

    const tooEarly = await book({
      patientId: patient, providerId: dentist, scheduledAt: TUE_10AM, durationMinutes: 30,
    })
    expect(tooEarly.status).toBe(400)
    expect(tooEarly.statusMessage).toContain('Dr Booking')

    const inHours = await book({
      patientId: patient, providerId: dentist,
      scheduledAt: localAt(2026, 3, 10, 13, 30), durationMinutes: 30,
    })
    expect(inHours.status).toBe(201)
  })

  it('refuses a weekday the dentist does not work at all', async () => {
    await sql`INSERT INTO public.provider_hours (provider_id, weekday, start_minute, end_minute)
              VALUES (${dentist}, 2, ${9 * 60}, ${17 * 60})`
    // Wednesday — configured hours exist, but none for this day.
    const res = await book({
      patientId: patient, providerId: dentist,
      scheduledAt: localAt(2026, 3, 11, 10), durationMinutes: 30,
    })
    expect(res.status).toBe(400)
  })

  it('still books an unassigned appointment against the practice window', async () => {
    await sql`INSERT INTO public.provider_hours (provider_id, weekday, start_minute, end_minute)
              VALUES (${dentist}, 2, ${13 * 60}, ${15 * 60})`
    // No providerId: the pool, so the dentist's narrower hours do not apply.
    expect((await book({ patientId: patient, scheduledAt: TUE_10AM, durationMinutes: 30 })).status).toBe(201)
  })
})

describe('POST /api/appointments — conflicts', () => {
  const slot = { patientId: '', providerId: '', scheduledAt: TUE_10AM, durationMinutes: 30 }

  beforeEach(() => { slot.patientId = patient; slot.providerId = dentist })

  it('409s with a described conflict when the dentist is taken', async () => {
    expect((await book(slot)).status).toBe(201)
    const res = await book(slot)
    expect(res.status).toBe(409)
    const conflict = (res.body as { data?: { conflict?: { patientName: string; providerName: string } } })
      .data?.conflict
    expect(conflict?.patientName).toBe('Book Tester')
    expect(conflict?.providerName).toBe('Dr Booking')
  })

  it('allows a back-to-back booking that only touches', async () => {
    expect((await book(slot)).status).toBe(201)
    expect((await book({ ...slot, scheduledAt: TUE_1030 })).status).toBe(201)
  })

  it('does not treat a cancelled visit as a conflict', async () => {
    const first = await book(slot)
    await sql`UPDATE public.visits SET status = 'cancelled' WHERE id = ${first.body.id!}`
    expect((await book(slot)).status).toBe(201)
  })

  it('does not constrain the unassigned pool', async () => {
    const pooled = { patientId: patient, scheduledAt: TUE_10AM, durationMinutes: 30 }
    expect((await book(pooled)).status).toBe(201)
    expect((await book(pooled)).status).toBe(201)
  })
})

describe('POST /api/appointments — audit trail', () => {
  it('records every booking against the acting user', async () => {
    actAs(admin)
    const res = await book({ patientId: patient, scheduledAt: TUE_10AM, durationMinutes: 30 })
    expect(res.status).toBe(201)

    const rows = await sql`SELECT actor_id, action, entity_type, entity_id, metadata
                           FROM public.audit_log`
    expect(rows).toHaveLength(1)
    expect(rows[0]!.actor_id).toBe(admin)
    expect(rows[0]!.action).toBe('create')
    expect(rows[0]!.entity_type).toBe('visit')
    expect(rows[0]!.entity_id).toBe(res.body.id)
    expect((rows[0]!.metadata as { patientId: string }).patientId).toBe(patient)
  })

  it('records nothing when the booking is refused', async () => {
    await book({ patientId: patient, scheduledAt: TUE_7AM, durationMinutes: 30 })
    expect(await sql`SELECT 1 FROM public.audit_log`).toHaveLength(0)
  })
})

describe('POST /api/appointments — the race, through the handler', () => {
  // The point of the retry in appointments.post.ts. Before it existed, the
  // loser of a race got a 500, because the handler only mapped 23P01 and the
  // database raises 40P01 (deadlock) in the large majority of real collisions.
  //
  // What the front desk must never see is a 500: either the booking is made,
  // or it is told the slot is taken.
  it('never 500s when two bookings collide, however the database refuses', async () => {
    const slot = { patientId: patient, providerId: dentist, scheduledAt: TUE_10AM, durationMinutes: 30 }

    for (let round = 0; round < 8; round++) {
      await sql`DELETE FROM public.visits`
      const [a, b] = await Promise.all([book(slot), book(slot)])

      const statuses = [a!.status, b!.status].sort()
      expect(statuses).toEqual([201, 409])
      expect(await sql`SELECT id FROM public.visits WHERE provider_id = ${dentist}`).toHaveLength(1)
    }
  })

  it('survives five simultaneous bookings with exactly one winner', async () => {
    await sql`DELETE FROM public.visits`
    const slot = { patientId: patient, providerId: dentist, scheduledAt: TUE_10AM, durationMinutes: 30 }
    const results = await Promise.all(Array.from({ length: 5 }, () => book(slot)))

    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    for (const r of results.filter((r) => r.status !== 201)) {
      expect(r.status).toBe(409)
    }
    expect(await sql`SELECT id FROM public.visits WHERE provider_id = ${dentist}`).toHaveLength(1)
  })
})
