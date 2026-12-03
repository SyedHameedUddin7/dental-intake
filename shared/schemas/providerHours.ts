import { z } from 'zod'

// Weekdays as JS `Date#getDay()` numbers, so a booking's weekday maps straight
// onto a stored row with no conversion step to get wrong.
export const WEEKDAYS = [
  { value: 0, label: 'Sunday', short: 'Sun' },
  { value: 1, label: 'Monday', short: 'Mon' },
  { value: 2, label: 'Tuesday', short: 'Tue' },
  { value: 3, label: 'Wednesday', short: 'Wed' },
  { value: 4, label: 'Thursday', short: 'Thu' },
  { value: 5, label: 'Friday', short: 'Fri' },
  { value: 6, label: 'Saturday', short: 'Sat' },
] as const

export const WEEKDAY_LABEL: Record<number, string> = Object.fromEntries(
  WEEKDAYS.map((d) => [d.value, d.label]),
)

// Times are stored as minutes from local midnight. No timezone, no date, and a
// plain integer comparison is all the booking check needs — the same reason the
// board builds its day boundaries from local date parts rather than UTC.
export const SLOT_MINUTES = 15
export const DAY_START_MINUTE = 6 * 60
export const DAY_END_MINUTE = 21 * 60

export function minutesToLabel(m: number) {
  const h = Math.floor(m / 60)
  const mm = String(m % 60).padStart(2, '0')
  const suffix = h < 12 ? 'am' : 'pm'
  const h12 = ((h + 11) % 12) + 1
  return `${h12}:${mm}${suffix}`
}

export function rangeLabel(startMinute: number, endMinute: number) {
  return `${minutesToLabel(startMinute)}–${minutesToLabel(endMinute)}`
}

export function minuteOptions() {
  const out: { label: string; value: number }[] = []
  for (let m = DAY_START_MINUTE; m <= DAY_END_MINUTE; m += SLOT_MINUTES) {
    out.push({ label: minutesToLabel(m), value: m })
  }
  return out
}

const daySchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    startMinute: z.number().int().min(0).max(24 * 60),
    endMinute: z.number().int().min(0).max(24 * 60),
  })
  .refine((d) => d.endMinute > d.startMinute, {
    message: 'End time must be after the start time',
    path: ['endMinute'],
  })

// A dentist's whole week is replaced in one call, so a weekday left out of the
// list means "not working that day" without needing a separate delete.
export const providerHoursWeekSchema = z.object({
  days: z
    .array(daySchema)
    .max(7)
    .refine(
      (ds) => new Set(ds.map((d) => d.weekday)).size === ds.length,
      'Each weekday may appear only once',
    ),
})
export type ProviderHoursWeekInput = z.infer<typeof providerHoursWeekSchema>

export type ProviderHoursDay = {
  weekday: number
  startMinute: number
  endMinute: number
}

// One dentist's working week. An empty `days` means nothing is configured,
// which the booking check reads as "fall back to practice-wide clinic hours" —
// so a dentist nobody has set hours for stays bookable exactly as before.
export type ProviderHours = {
  providerId: string
  fullName: string
  days: ProviderHoursDay[]
}
