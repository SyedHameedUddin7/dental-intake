import { z } from 'zod'
import { zonedParts } from '../dates'

// Appointment lengths the front desk can pick, in minutes.
export const APPOINTMENT_DURATIONS = [15, 30, 45, 60, 90] as const
export type AppointmentDuration = (typeof APPOINTMENT_DURATIONS)[number]
export const DEFAULT_DURATION_MINUTES: AppointmentDuration = 30

// When the practice is open, as whole hours on a 24h clock. One window for the
// whole practice: per-dentist working hours would need their own table, and
// this is enough to keep bookings inside the working day.
//
// These are hours on the practice's clock (PRACTICE_TIME_ZONE in shared/dates),
// read the same way whatever timezone the server process runs in.
export const CLINIC_OPEN_HOUR = 9
export const CLINIC_CLOSE_HOUR = 17

export function clinicHoursLabel() {
  const fmt = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`
  return `${fmt(CLINIC_OPEN_HOUR)}–${fmt(CLINIC_CLOSE_HOUR)}`
}

// --- Booking rules, as pure functions ---
//
// These live here rather than inside the request handler so they can be unit
// tested without a database. The handler does the auth, the lookups and the
// SQL; everything below is the decision itself, and takes only plain data.

/** Start and end of an appointment, as instants. */
export function appointmentWindow(startsAt: Date, durationMinutes: number) {
  return { start: startsAt, end: new Date(startsAt.getTime() + durationMinutes * 60_000) }
}

/**
 * Half-open overlap: two appointments collide only if each starts strictly
 * before the other ends. Touching slots (one ends exactly as the next begins)
 * do NOT overlap — refusing those would be a bug, not caution. Mirrors the SQL
 * predicate in appointments.post.ts.
 */
export function rangesOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) {
  return aStart < bEnd && bStart < aEnd
}

/** Minutes from midnight on the practice's clock, not the server's. */
export function minutesFromMidnight(d: Date) {
  const p = zonedParts(d)
  return p.hour * 60 + p.minute
}

export type WorkingHoursDay = { weekday: number; startMinute: number; endMinute: number }

export type BookingTimeCheck = { ok: true } | { ok: false; reason: string }

/**
 * Is this appointment inside the hours it has to respect?
 *
 * `providerHours` empty means nothing is configured for this dentist — or there
 * is no dentist at all (the unassigned pool) — and the practice-wide window
 * applies. That fallback is what keeps every dentist bookable before an admin
 * has filled anything in, and it is why adding per-dentist hours was additive.
 */
export function checkWorkingHours(params: {
  startsAt: Date
  durationMinutes: number
  providerHours: WorkingHoursDay[]
  providerName?: string | null
  weekdayLabel: (weekday: number) => string
  rangeLabel: (startMinute: number, endMinute: number) => string
}): BookingTimeCheck {
  const { startsAt, durationMinutes, providerHours, weekdayLabel, rangeLabel } = params
  const { end } = appointmentWindow(startsAt, durationMinutes)

  const startMinute = minutesFromMidnight(startsAt)
  const endMinute = minutesFromMidnight(end)
  // An appointment that runs past midnight can't be judged by minute-of-day
  // alone — its end minute wraps and would compare as "early".
  const startDay = zonedParts(startsAt)
  const endDay = zonedParts(end)
  const spillsPastMidnight = endDay.day !== startDay.day || endDay.month !== startDay.month
  const weekday = startDay.weekday

  if (providerHours.length) {
    const who = params.providerName ?? 'That dentist'
    const day = providerHours.find((h) => h.weekday === weekday)
    if (!day) {
      return { ok: false, reason: `${who} does not work on ${weekdayLabel(weekday)}s` }
    }
    if (startMinute < day.startMinute || spillsPastMidnight || endMinute > day.endMinute) {
      return {
        ok: false,
        reason: `${who} works ${rangeLabel(day.startMinute, day.endMinute)} on ${weekdayLabel(day.weekday)}s — this one would fall outside that`,
      }
    }
    return { ok: true }
  }

  if (
    startMinute < CLINIC_OPEN_HOUR * 60 ||
    spillsPastMidnight ||
    endMinute > CLINIC_CLOSE_HOUR * 60
  ) {
    return {
      ok: false,
      reason: `Appointments run ${clinicHoursLabel()} — this one would finish outside opening hours`,
    }
  }
  return { ok: true }
}

const durationSchema = z.coerce
  .number()
  .int()
  .refine(
    (n) => (APPOINTMENT_DURATIONS as readonly number[]).includes(n),
    `Pick one of: ${APPOINTMENT_DURATIONS.join(', ')} minutes`,
  )

// Book a future visit. scheduledAt is a full ISO datetime (the client converts
// its datetime-local input via toISOString()).
export const createAppointmentSchema = z.object({
  patientId: z.uuid(),
  scheduledAt: z.iso.datetime(),
  durationMinutes: durationSchema.default(DEFAULT_DURATION_MINUTES),
  providerId: z.union([z.literal(''), z.uuid()]).optional(),
  reason: z.string().trim().max(2000).optional(),
})
export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>

// Returned with a 409 when the chosen dentist is already busy, so the UI can
// name the clash instead of just refusing.
export type BookingConflict = {
  scheduledAt: string
  durationMinutes: number
  patientName: string
  providerName: string | null
}

// A booked appointment as shown on the schedule.
export type Appointment = {
  id: string
  patientId: string
  patientName: string
  scheduledAt: string
  durationMinutes: number
  reason: string | null
  providerName: string | null
  status: string
}
