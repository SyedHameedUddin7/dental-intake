/**
 * The booking rules and day boundaries, asserted in the zone Vercel runs in.
 *
 * Everything here passed before the fix *only* because vitest.config.ts pins
 * TZ to America/New_York. Run in UTC — the deployed configuration — the old
 * code refused a 1pm Boston booking, accepted an 8am one, and shifted the
 * board's idea of "today" by the UTC offset.
 *
 * The first assertion in this file is therefore that the process really is in
 * UTC. Without it, a config change could quietly return this suite to
 * proving nothing, which is exactly how the bug survived in the first place.
 */
import { describe, expect, it } from 'vitest'
import {
  PRACTICE_TIME_ZONE,
  practiceDateStr,
  practiceDayBounds,
  zonedInstant,
  zonedParts,
} from '#shared/dates'
import {
  checkWorkingHours,
  minutesFromMidnight,
  type WorkingHoursDay,
} from '#shared/schemas/appointment'
import { WEEKDAY_LABEL, rangeLabel } from '#shared/schemas/providerHours'

const weekdayLabel = (w: number) => WEEKDAY_LABEL[w] ?? String(w)

/** Book at a wall-clock time on the practice's clock, as the front desk would. */
const bookAt = (
  y: number, m: number, d: number, hh: number, mm = 0,
  { durationMinutes = 30, providerHours = [] as WorkingHoursDay[] } = {},
) =>
  checkWorkingHours({
    startsAt: zonedInstant(y, m, d, hh, mm),
    durationMinutes,
    providerHours,
    weekdayLabel,
    rangeLabel,
  })

describe('the test process', () => {
  it('is running in UTC, not the practice zone', () => {
    // If this fails the rest of the file proves nothing.
    expect(process.env.TZ).toBe('UTC')
    expect(new Date().getTimezoneOffset()).toBe(0)
  })
})

describe('practice-wide hours under TZ=UTC', () => {
  // 2026-12-03 is a Thursday. Clinic hours are 09:00–17:00 on the practice's
  // clock; in December New York is UTC-5, so 1pm Boston is 18:00 UTC.
  it('accepts a 1pm booking', () => {
    expect(bookAt(2026, 12, 3, 13)).toEqual({ ok: true })
  })

  it('refuses a 6pm booking', () => {
    const r = bookAt(2026, 12, 3, 18)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/opening hours/)
  })

  it('refuses an 8am booking', () => {
    const r = bookAt(2026, 12, 3, 8)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/opening hours/)
  })

  it('accepts the first and last bookable slots exactly', () => {
    expect(bookAt(2026, 12, 3, 9)).toEqual({ ok: true })
    // Finishes at 17:00 on the dot.
    expect(bookAt(2026, 12, 3, 16, 30)).toEqual({ ok: true })
    // Finishes one minute late.
    expect(bookAt(2026, 12, 3, 16, 31).ok).toBe(false)
  })

  it('reads minutes from midnight on the practice clock', () => {
    // 13:00 in New York is 18:00 UTC. The old implementation used
    // getHours(), which returns 18 here and put the booking after closing.
    expect(minutesFromMidnight(zonedInstant(2026, 12, 3, 13))).toBe(13 * 60)
    expect(minutesFromMidnight(zonedInstant(2026, 12, 3, 8, 30))).toBe(8 * 60 + 30)
  })

  it('still holds in summer, when the offset is different', () => {
    // July is UTC-4 rather than UTC-5. A fix that hard-coded the offset
    // instead of consulting the zone would pass December and fail here.
    expect(bookAt(2026, 7, 2, 13)).toEqual({ ok: true })
    expect(bookAt(2026, 7, 2, 18).ok).toBe(false)
    expect(bookAt(2026, 7, 2, 8).ok).toBe(false)
  })
})

describe('per-dentist hours under TZ=UTC', () => {
  // Thursday, 11:00–19:00 on the practice's clock.
  const hours: WorkingHoursDay[] = [{ weekday: 4, startMinute: 11 * 60, endMinute: 19 * 60 }]

  it('uses the practice weekday, not the UTC one', () => {
    // 2026-12-03 20:00 New York is 2026-12-04 01:00 UTC — a Friday by the
    // server's reckoning. getDay() would look for Friday hours and report
    // "does not work on Fridays" for a Thursday evening booking.
    const r = bookAt(2026, 12, 3, 20, 0, { providerHours: hours })
    expect(r.ok).toBe(false)
    // Refused for being outside the window, not for being the wrong day.
    expect(r.ok === false && r.reason).not.toMatch(/does not work on/)
  })

  it('accepts an evening booking inside the dentist’s own hours', () => {
    expect(bookAt(2026, 12, 3, 18, 0, { providerHours: hours })).toEqual({ ok: true })
  })

  it('refuses a morning booking before the dentist starts', () => {
    const r = bookAt(2026, 12, 3, 9, 0, { providerHours: hours })
    expect(r.ok).toBe(false)
  })

  it('refuses a day the dentist does not work', () => {
    // Friday.
    const r = bookAt(2026, 12, 4, 12, 0, { providerHours: hours })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/does not work on/)
  })
})

describe('practiceDayBounds under TZ=UTC', () => {
  it('spans New York midnight to New York midnight', () => {
    const { start, end } = practiceDayBounds('2026-12-03')

    // December: UTC-5, so the practice day starts at 05:00 UTC.
    expect(start.toISOString()).toBe('2026-12-03T05:00:00.000Z')
    expect(end.toISOString()).toBe('2026-12-04T05:00:00.000Z')

    // Stated the other way round: both ends read as midnight on the clock
    // that matters, which is the property the board depends on.
    for (const edge of [start, end]) {
      const p = zonedParts(edge, PRACTICE_TIME_ZONE)
      expect(p.hour).toBe(0)
      expect(p.minute).toBe(0)
    }
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000)
  })

  it('covers a 7pm visit on the right day', () => {
    // The case that broke the board: 7pm Boston is midnight UTC, so a
    // UTC-built day range pushed the evening's visits onto tomorrow.
    const evening = zonedInstant(2026, 12, 3, 19, 30)
    const { start, end } = practiceDayBounds('2026-12-03')
    expect(evening >= start && evening < end).toBe(true)

    const tomorrow = practiceDayBounds('2026-12-04')
    expect(evening >= tomorrow.start).toBe(false)
  })

  it('handles the spring-forward day, which is 23 hours long', () => {
    // 2026-03-08: clocks jump 02:00 -> 03:00 in New York.
    const { start, end } = practiceDayBounds('2026-03-08')
    expect(end.getTime() - start.getTime()).toBe(23 * 60 * 60 * 1000)
    expect(zonedParts(start, PRACTICE_TIME_ZONE).hour).toBe(0)
    expect(zonedParts(end, PRACTICE_TIME_ZONE).hour).toBe(0)
  })

  it('handles the fall-back day, which is 25 hours long', () => {
    // 2026-11-01: clocks go back 02:00 -> 01:00.
    const { start, end } = practiceDayBounds('2026-11-01')
    expect(end.getTime() - start.getTime()).toBe(25 * 60 * 60 * 1000)
    expect(zonedParts(start, PRACTICE_TIME_ZONE).hour).toBe(0)
    expect(zonedParts(end, PRACTICE_TIME_ZONE).hour).toBe(0)
  })
})

describe('practiceDateStr under TZ=UTC', () => {
  it('calls 7pm Boston today, not tomorrow', () => {
    // 2026-12-03 19:30 New York is 2026-12-04 00:30 UTC. The board's "today"
    // used to flip over at 7pm for exactly this reason.
    expect(practiceDateStr(zonedInstant(2026, 12, 3, 19, 30))).toBe('2026-12-03')
  })

  it('calls 11pm Boston today', () => {
    expect(practiceDateStr(zonedInstant(2026, 12, 3, 23, 0))).toBe('2026-12-03')
  })

  it('rolls over at practice midnight, not UTC midnight', () => {
    expect(practiceDateStr(zonedInstant(2026, 12, 3, 23, 59))).toBe('2026-12-03')
    expect(practiceDateStr(zonedInstant(2026, 12, 4, 0, 1))).toBe('2026-12-04')
  })

  it('agrees with the bounds it pairs with', () => {
    const d = practiceDateStr(zonedInstant(2026, 12, 3, 19, 30))
    const { start, end } = practiceDayBounds(d)
    const instant = zonedInstant(2026, 12, 3, 19, 30)
    expect(instant >= start && instant < end).toBe(true)
  })
})
