import { z } from 'zod'
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '../db'
import { visits, patients, profiles, providerHours } from '../db/schema'
import {
  CLINIC_CLOSE_HOUR,
  CLINIC_OPEN_HOUR,
  clinicHoursLabel,
  createAppointmentSchema,
} from '#shared/schemas/appointment'
import { WEEKDAY_LABEL, rangeLabel } from '#shared/schemas/providerHours'
import { logAudit } from '../utils/audit'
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

  // Local minutes from midnight, matching how the board and schedule derive
  // their day boundaries and how provider_hours stores its windows.
  const startMinute = startsAt.getHours() * 60 + startsAt.getMinutes()
  const endMinute = endsAt.getHours() * 60 + endsAt.getMinutes()
  const spillsPastMidnight = endsAt.getDate() !== startsAt.getDate()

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

  if (ownHours.length) {
    const who = providerName ?? 'That dentist'
    const day = ownHours.find((h) => h.weekday === startsAt.getDay())
    if (!day) {
      throw createError({
        statusCode: 400,
        statusMessage: `${who} does not work on ${WEEKDAY_LABEL[startsAt.getDay()]}s`,
      })
    }
    if (startMinute < day.startMinute || spillsPastMidnight || endMinute > day.endMinute) {
      throw createError({
        statusCode: 400,
        statusMessage: `${who} works ${rangeLabel(day.startMinute, day.endMinute)} on ${WEEKDAY_LABEL[day.weekday]}s — this one would fall outside that`,
      })
    }
  } else if (
    startMinute < CLINIC_OPEN_HOUR * 60 ||
    spillsPastMidnight ||
    endMinute > CLINIC_CLOSE_HOUR * 60
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: `Appointments run ${clinicHoursLabel()} — this one would finish outside opening hours`,
    })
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

  const [visit] = await db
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
