/**
 * Date helpers for day-scoped UI.
 *
 * The trap this exists to prevent: `toISOString().slice(0, 10)` looks like it
 * gives you "the date", but it gives you the date *in UTC*. West of Greenwich
 * an evening appointment lands on tomorrow; east of it, an early-morning one
 * lands on yesterday. The board, the schedule and the booking rules all scope
 * by the practice's local day, so the local getters are the correct source.
 */

/** `YYYY-MM-DD` from local date parts — never from `toISOString()`. */
export function toLocalDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Local midnight that starts the given day, and the midnight that ends it. */
export function localDayBounds(dateStr: string): { start: Date; end: Date } {
  const [y, m, d] = dateStr.split('-').map(Number)
  const start = new Date(y!, (m! - 1), d!, 0, 0, 0, 0)
  const end = new Date(y!, (m! - 1), d! + 1, 0, 0, 0, 0)
  return { start, end }
}

/* ------------------------------------------------------------------------ *
 * Practice-timezone helpers.
 *
 * The local-date helpers above are only correct when the process runs in the
 * practice's timezone. A browser in Boston does; a Vercel function does not —
 * it runs in UTC, and Vercel reserves the TZ variable, so it can't be changed.
 * Anything that decides "which day" or "what time of day" on the server must
 * go through these instead, so the answer is the same whatever TZ the process
 * has. They also give SSR and the browser the same idea of "today".
 * ------------------------------------------------------------------------ */

export const PRACTICE_TIME_ZONE = 'America/New_York'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const formatters = new Map<string, Intl.DateTimeFormat>()

/** Wall-clock parts of an instant as read on a clock in `timeZone`. */
export function zonedParts(d: Date, timeZone: string = PRACTICE_TIME_ZONE) {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    })
    formatters.set(timeZone, fmt)
  }
  const p: Record<string, string> = {}
  for (const part of fmt.formatToParts(d)) p[part.type] = part.value
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WEEKDAYS.indexOf(p.weekday!), // 0 = Sunday, same as Date#getDay()
  }
}

/** The instant at which a clock in `timeZone` reads y-m-d hh:mm. Day overflow is allowed. */
export function zonedInstant(y: number, m: number, d: number, hh = 0, mm = 0, timeZone: string = PRACTICE_TIME_ZONE) {
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  const offsetAt = (t: number) => {
    const p = zonedParts(new Date(t), timeZone)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t
  }
  // Two passes so a guess that lands across a DST change still converges.
  let t = wall - offsetAt(wall)
  t = wall - offsetAt(t)
  return new Date(t)
}

/** `YYYY-MM-DD` of an instant on the practice's calendar. */
export function practiceDateStr(d: Date = new Date()): string {
  const p = zonedParts(d)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** Practice midnight that starts the given day, and the one that ends it. */
export function practiceDayBounds(dateStr: string): { start: Date; end: Date } {
  const [y, m, d] = dateStr.split('-').map(Number)
  return { start: zonedInstant(y!, m!, d!), end: zonedInstant(y!, m!, d! + 1) }
}
