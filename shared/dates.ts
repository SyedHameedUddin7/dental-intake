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
