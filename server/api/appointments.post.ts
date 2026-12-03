import { z } from 'zod'
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '../db'
import { visits, patients, profiles, providerHours } from '../db/schema'
import { checkWorkingHours, createAppointmentSchema } from '#shared/schemas/appointment'
import { WEEKDAY_LABEL, rangeLabel } from '#shared/schemas/providerHours'
import { logAudit } from '../utils/audit'
import { EXCLUSION_VIOLATION, TRANSIENT_CODES, pgErrorCode } from '../utils/pgError'
import { serverSupabaseUser } from '#supabase/server'

const CAN_BOOK = ['admin', 'front_desk']

// Statuses that occupy a dentist's chair. A cancelled or no-show booking frees
// the slot; a completed one is in the past and cannot clash with a new booking.
const OCCUPIES_CHAIR = ['scheduled', 'checked_in', 'in_progress'] as const

export default defineEventHandler(async (event) => {
  const claims = await serverSupabaseUser(event)
  const userId = claims?.sub
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (!CAN_BOOK.includes(profile.role)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })

  const parsed = createAppointmentSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Validation failed',
      data: z.flattenError(parsed.error),
    })
  }
  const input = parsed.data

  const [patient] = await db.select({ id: patients.id }).from(patients).where(eq(patients.id, input.patientId)).limit(1)
  if (!patient) throw createError({ statusCode: 404, statusMessage: 'Patient not found' })

  const startsAt = new Date(input.scheduledAt)
  const endsAt = new Date(startsAt.getTime() + input.durationMinutes * 60_000)

  // A named dentist is held to their own working hours when any are configured.
  // With none, and for the unassigned pool, the practice-wide window applies —
  // that fallback is what keeps every dentist bookable before an admin has
  // filled anything in.
  let providerName: string | null = null
  let ownHours: { weekday: number; startMinute: number; endMinute: number }[] = []
  if (input.providerId) {
    const [prov] = await db
      .select({ fullName: profiles.fullName })
      .from(profiles)
      .where(eq(profiles.id, input.providerId))
      .limit(1)
    providerName = prov?.fullName ?? null
    ownHours = await db
      .select({
        weekday: providerHours.weekday,
        startMinute: providerHours.startMinute,
        endMinute: providerHours.endMinute,
      })
      .from(providerHours)
      .where(eq(providerHours.providerId, input.providerId))
  }

  // The rule itself lives in #shared/schemas/appointment so it can be unit
  // tested without a database; this handler only supplies the looked-up data.
  const timeCheck = checkWorkingHours({
    startsAt,
    durationMinutes: input.durationMinutes,
    providerHours: ownHours,
    providerName,
    weekdayLabel: (w) => WEEKDAY_LABEL[w]!,
    rangeLabel,
  })
  if (!timeCheck.ok) {
    throw createError({ statusCode: 400, statusMessage: timeCheck.reason })
  }

  // Double-booking check. Only a named dentist is a bookable resource; leaving
  // the appointment unassigned puts it in the pool, which has no single chair
  // to clash over.
  if (input.providerId) {
    const other = alias(patients, 'other_patient')
    const clashProvider = alias(profiles, 'clash_provider')
    const [clash] = await db
      .select({
        scheduledAt: visits.scheduledAt,
        durationMinutes: visits.durationMinutes,
        patientFirstName: other.firstName,
        patientLastName: other.lastName,
        providerName: clashProvider.fullName,
      })
      .from(visits)
      .innerJoin(other, eq(visits.patientId, other.id))
      .leftJoin(clashProvider, eq(visits.providerId, clashProvider.id))
      .where(
        and(
          eq(visits.providerId, input.providerId),
          inArray(visits.status, [...OCCUPIES_CHAIR]),
          isNotNull(visits.scheduledAt),
          // Two ranges overlap when each starts before the other ends.
          // toISOString(): a bare Date in a raw sql fragment has no column type
          // mapper attached and postgres.js would reject it.
          lt(visits.scheduledAt, endsAt),
          sql`${visits.scheduledAt} + make_interval(mins => ${visits.durationMinutes}) > ${startsAt.toISOString()}`,
        ),
      )
      .limit(1)

    if (clash) {
      throw createError({
        statusCode: 409,
        statusMessage: 'That dentist is already booked at this time',
        data: {
          conflict: {
            scheduledAt: clash.scheduledAt ? new Date(clash.scheduledAt).toISOString() : '',
            durationMinutes: clash.durationMinutes,
            patientName: `${clash.patientFirstName} ${clash.patientLastName}`,
            providerName: clash.providerName,
          },
        },
      })
    }
  }

  // Postgres raises one of two things when two bookings race for the same
  // chair, and which one is largely luck:
  //
  //   23P01 exclusion_violation — the other transaction had already committed.
  //   40P01 deadlock_detected   — both inserted, then each waited on the
  //                               other's xid to evaluate the exclusion check,
  //                               and the server broke the cycle by killing
  //                               one of them.
  //
  // Measured on the real constraint, the deadlock is the COMMON case: two
  // concurrent inserts produced 40P01 in ~95% of races and 23P01 in the rest
  // (tests/integration/double-booking.test.ts). Catching only 23P01 would
  // therefore hand the front desk a 500 on almost every genuine collision.
  //
  // A deadlock is transient by definition — the winner has committed by the
  // time we are rolled back — so the retry below re-runs the insert, which
  // then either succeeds (the other side really did roll back) or returns a
  // clean 23P01 we can report as a conflict.
  let visit: { id: string } | undefined
  let lastError: unknown

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      ;[visit] = await db
        .insert(visits)
        .values({
          patientId: input.patientId,
          status: 'scheduled',
          scheduledAt: startsAt,
          durationMinutes: input.durationMinutes,
          providerId: input.providerId || null,
          reason: input.reason || null,
        })
        .returning({ id: visits.id })
      break
    } catch (e) {
      // pgErrorCode, not `e.code`: Drizzle wraps driver errors and the
      // SQLSTATE sits on `.cause`. Reading it directly silently yields
      // undefined and turns every conflict into a 500.
      const code = pgErrorCode(e)
      if (code === EXCLUSION_VIOLATION) {
        // The database refused it. The SELECT above and this INSERT are two
        // statements with no lock between them, so a concurrent booking can
        // pass that check; the constraint is what actually makes it impossible.
        throw createError({
          statusCode: 409,
          statusMessage: 'That dentist was just booked for this time — pick another slot',
        })
      }
      if (!code || !TRANSIENT_CODES.has(code)) throw e
      lastError = e
    }
  }

  if (!visit) {
    // Three deadlocks in a row means the slot is genuinely being fought over,
    // which is a conflict from the caller's point of view, not a server fault.
    console.error('booking gave up after repeated deadlocks:', lastError)
    throw createError({
      statusCode: 409,
      statusMessage: 'That slot is being booked by someone else right now — try again',
    })
  }

  // Typed as an array by `.returning()`, so optional to the compiler.
  if (!visit) throw createError({ statusCode: 500, statusMessage: 'Failed to book appointment' })

  await logAudit({
    actorId: userId,
    action: 'create',
    entityType: 'visit',
    entityId: visit.id,
    metadata: {
      patientId: input.patientId,
      scheduledAt: input.scheduledAt,
      durationMinutes: input.durationMinutes,
      kind: 'appointment',
    },
  })

  setResponseStatus(event, 201)
  return { id: visit.id }
})
