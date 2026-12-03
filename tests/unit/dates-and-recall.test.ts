import { describe, it, expect } from 'vitest'
import { toLocalDateStr, localDayBounds } from '#shared/dates'
import { recallCutoff, isRecallDue, RECALL_MONTHS } from '#shared/schemas/recall'

// vitest.config.ts pins TZ=America/New_York, which is behind UTC. That offset
// is the whole point of these tests.
describe('toLocalDateStr', () => {
  it('uses local date parts, not UTC', () => {
    // 2026-12-07 20:00 local is 2026-12-08 01:00 UTC. The board must call this
    // the 7th — the day the patient actually walked in.
    const evening = new Date(2026, 11, 7, 20, 0, 0)
    expect(toLocalDateStr(evening)).toBe('2026-12-07')
    expect(evening.toISOString().slice(0, 10)).toBe('2026-12-08')
  })

  it('pads single-digit months and days', () => {
    expect(toLocalDateStr(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('handles the last instant of a local day without rolling over', () => {
    expect(toLocalDateStr(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31')
  })

  it('handles the first instant of a local day', () => {
    expect(toLocalDateStr(new Date(2026, 11, 7, 0, 0, 0))).toBe('2026-12-07')
  })
})

describe('localDayBounds', () => {
  it('spans local midnight to the next local midnight', () => {
    const { start, end } = localDayBounds('2026-12-07')
    expect(start.getFullYear()).toBe(2026)
    expect(start.getMonth()).toBe(11)
    expect(start.getDate()).toBe(7)
    expect(start.getHours()).toBe(0)
    expect(end.getDate()).toBe(8)
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000)
  })

  it('rolls correctly across a month boundary', () => {
    const { end } = localDayBounds('2026-12-31')
    expect(end.getFullYear()).toBe(2027)
    expect(end.getMonth()).toBe(0)
    expect(end.getDate()).toBe(1)
  })

  it('round-trips with toLocalDateStr', () => {
    const { start } = localDayBounds('2026-07-04')
    expect(toLocalDateStr(start)).toBe('2026-07-04')
  })
})

describe('recallCutoff', () => {
  it('goes back the recall window in months', () => {
    const cutoff = recallCutoff(new Date(2026, 11, 3))
    expect(cutoff.getMonth()).toBe(5) // December minus 6 months = June
    expect(cutoff.getFullYear()).toBe(2026)
  })

  it('crosses a year boundary correctly', () => {
    const cutoff = recallCutoff(new Date(2026, 2, 15)) // March 2026
    expect(cutoff.getFullYear()).toBe(2025)
    expect(cutoff.getMonth()).toBe(8) // September 2025
  })

  it('defaults to the shared RECALL_MONTHS constant', () => {
    const now = new Date(2026, 11, 3)
    expect(recallCutoff(now).getTime()).toBe(recallCutoff(now, RECALL_MONTHS).getTime())
  })
})

describe('isRecallDue', () => {
  const cutoff = recallCutoff(new Date(2026, 11, 3))
  const longAgo = new Date(2025, 0, 10)
  const recent = new Date(2026, 10, 20)

  it('is due when the last visit predates the cutoff and nothing is booked', () => {
    expect(isRecallDue({ lastVisitAt: longAgo, hasUpcomingAppointment: false, cutoff })).toBe(true)
  })

  // This is what makes a recall disappear the moment the front desk books them.
  it('is NOT due when an appointment is already booked ahead', () => {
    expect(isRecallDue({ lastVisitAt: longAgo, hasUpcomingAppointment: true, cutoff })).toBe(false)
  })

  it('is NOT due when the last visit is inside the window', () => {
    expect(isRecallDue({ lastVisitAt: recent, hasUpcomingAppointment: false, cutoff })).toBe(false)
  })

  it('is NOT due for a patient who has never been seen', () => {
    expect(isRecallDue({ lastVisitAt: null, hasUpcomingAppointment: false, cutoff })).toBe(false)
  })

  it('is NOT due for a visit exactly on the cutoff (strictly older is required)', () => {
    expect(isRecallDue({ lastVisitAt: cutoff, hasUpcomingAppointment: false, cutoff })).toBe(false)
  })
})
