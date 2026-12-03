import { describe, it, expect } from 'vitest'
import {
  appointmentWindow,
  rangesOverlap,
  minutesFromMidnight,
  checkWorkingHours,
  CLINIC_OPEN_HOUR,
  CLINIC_CLOSE_HOUR,
  type WorkingHoursDay,
} from '#shared/schemas/appointment'
import { WEEKDAY_LABEL, rangeLabel } from '#shared/schemas/providerHours'

// Local-time constructor: these rules are defined in the practice's local day,
// and vitest.config.ts pins TZ so this is stable everywhere.
const at = (y: number, m: number, d: number, hh: number, mm = 0) => new Date(y, m - 1, d, hh, mm, 0, 0)

// 2026-12-07 is a Monday, 2026-12-10 a Thursday.
const MONDAY = (hh: number, mm = 0) => at(2026, 12, 7, hh, mm)
const THURSDAY = (hh: number, mm = 0) => at(2026, 12, 10, hh, mm)

const labels = { weekdayLabel: (w: number) => WEEKDAY_LABEL[w]!, rangeLabel }
const MON_TO_WED_9_TO_1: WorkingHoursDay[] = [
  { weekday: 1, startMinute: 9 * 60, endMinute: 13 * 60 },
  { weekday: 2, startMinute: 9 * 60, endMinute: 13 * 60 },
  { weekday: 3, startMinute: 9 * 60, endMinute: 13 * 60 },
]

describe('appointmentWindow', () => {
  it('ends durationMinutes after it starts', () => {
    const { start, end } = appointmentWindow(MONDAY(9), 45)
    expect(start).toEqual(MONDAY(9))
    expect(end).toEqual(MONDAY(9, 45))
  })

  it('rolls over the hour correctly', () => {
    expect(appointmentWindow(MONDAY(9, 45), 30).end).toEqual(MONDAY(10, 15))
  })
})

describe('rangesOverlap', () => {
  const a = { start: MONDAY(10), end: MONDAY(10, 45) }

  it('detects an overlap starting inside an existing appointment', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(10, 15), MONDAY(10, 45))).toBe(true)
  })

  it('detects an overlap from the earlier side', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(9, 45), MONDAY(10, 15))).toBe(true)
  })

  it('detects one appointment fully containing another', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(9), MONDAY(12))).toBe(true)
  })

  // The boundary case worth protecting: refusing back-to-back bookings would
  // be a bug, not caution.
  it('does NOT treat touching slots as an overlap (new starts as old ends)', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(10, 45), MONDAY(11, 30))).toBe(false)
  })

  it('does NOT treat touching slots as an overlap (new ends as old starts)', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(9, 15), MONDAY(10))).toBe(false)
  })

  it('returns false for clearly separate slots', () => {
    expect(rangesOverlap(a.start, a.end, MONDAY(14), MONDAY(15))).toBe(false)
  })
})

describe('minutesFromMidnight', () => {
  it('counts from local midnight', () => {
    expect(minutesFromMidnight(MONDAY(0))).toBe(0)
    expect(minutesFromMidnight(MONDAY(9, 30))).toBe(570)
    expect(minutesFromMidnight(MONDAY(23, 59))).toBe(1439)
  })
})

describe('checkWorkingHours — practice-wide fallback (no configured hours)', () => {
  const noHours: WorkingHoursDay[] = []

  it('accepts a booking inside clinic hours', () => {
    const r = checkWorkingHours({ startsAt: MONDAY(10), durationMinutes: 30, providerHours: noHours, ...labels })
    expect(r.ok).toBe(true)
  })

  it('refuses a booking before opening', () => {
    const r = checkWorkingHours({ startsAt: MONDAY(7), durationMinutes: 30, providerHours: noHours, ...labels })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/Appointments run/)
  })

  it('refuses a booking whose END falls after closing, even though it starts inside', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(CLINIC_CLOSE_HOUR - 1, 45),
      durationMinutes: 30,
      providerHours: noHours,
      ...labels,
    })
    expect(r.ok).toBe(false)
  })

  it('accepts a booking ending exactly at closing time', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(CLINIC_CLOSE_HOUR - 1, 30),
      durationMinutes: 30,
      providerHours: noHours,
      ...labels,
    })
    expect(r.ok).toBe(true)
  })

  it('accepts a booking starting exactly at opening time', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(CLINIC_OPEN_HOUR),
      durationMinutes: 30,
      providerHours: noHours,
      ...labels,
    })
    expect(r.ok).toBe(true)
  })

  it('applies the fallback on any weekday, including one a dentist might not work', () => {
    const r = checkWorkingHours({ startsAt: THURSDAY(10), durationMinutes: 30, providerHours: noHours, ...labels })
    expect(r.ok).toBe(true)
  })
})

describe('checkWorkingHours — per-dentist hours', () => {
  it('accepts a booking inside the configured window', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(9, 30),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: 'Dr. Riya Shah',
      ...labels,
    })
    expect(r.ok).toBe(true)
  })

  it('refuses a weekday with no configured row, naming the dentist and the day', () => {
    const r = checkWorkingHours({
      startsAt: THURSDAY(10),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: 'Dr. Riya Shah',
      ...labels,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('Dr. Riya Shah does not work on Thursdays')
  })

  it('refuses a time after their window even though the clinic is still open', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(14),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: 'Dr. Riya Shah',
      ...labels,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/works 9:00am–1:00pm on Mondays/)
  })

  it('refuses a booking whose END spills past their window', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(12, 45),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: 'Dr. Riya Shah',
      ...labels,
    })
    expect(r.ok).toBe(false)
  })

  it('accepts a booking ending exactly when their window closes', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(12, 30),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: 'Dr. Riya Shah',
      ...labels,
    })
    expect(r.ok).toBe(true)
  })

  it('refuses a booking before their window even though the clinic is open', () => {
    const early: WorkingHoursDay[] = [{ weekday: 1, startMinute: 11 * 60, endMinute: 15 * 60 }]
    const r = checkWorkingHours({
      startsAt: MONDAY(10),
      durationMinutes: 30,
      providerHours: early,
      providerName: 'Dr. Sam',
      ...labels,
    })
    expect(r.ok).toBe(false)
  })

  it('falls back to a generic subject when the dentist name is unknown', () => {
    const r = checkWorkingHours({
      startsAt: THURSDAY(10),
      durationMinutes: 30,
      providerHours: MON_TO_WED_9_TO_1,
      providerName: null,
      ...labels,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('That dentist does not work on Thursdays')
  })

  it('honours hours that extend beyond practice-wide clinic hours', () => {
    // A dentist configured 7am–9am is bookable then, even though the practice
    // window starts at 9 — their own hours are authoritative once set.
    const earlyBird: WorkingHoursDay[] = [{ weekday: 1, startMinute: 7 * 60, endMinute: 9 * 60 }]
    const r = checkWorkingHours({
      startsAt: MONDAY(7, 30),
      durationMinutes: 30,
      providerHours: earlyBird,
      providerName: 'Dr. Early',
      ...labels,
    })
    expect(r.ok).toBe(true)
  })
})

describe('checkWorkingHours — appointments that spill past midnight', () => {
  // Minute-of-day comparison alone would wrap and read as "early", so this is
  // guarded explicitly. Reaching it needs hours that run to the end of the day.
  const lateShift: WorkingHoursDay[] = [{ weekday: 1, startMinute: 20 * 60, endMinute: 24 * 60 }]

  it('refuses an appointment that crosses into the next day', () => {
    const r = checkWorkingHours({
      startsAt: MONDAY(23, 45),
      durationMinutes: 60,
      providerHours: lateShift,
      providerName: 'Dr. Night',
      ...labels,
    })
    expect(r.ok).toBe(false)
  })
})
