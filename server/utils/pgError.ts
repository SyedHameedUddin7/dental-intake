/**
 * Pull the Postgres SQLSTATE out of an error thrown by a Drizzle query.
 *
 * Drizzle wraps driver errors in a `DrizzleQueryError` and puts the real
 * `PostgresError` on `.cause`, so the obvious `(e as { code?: string }).code`
 * is always `undefined` and any handler written that way silently falls
 * through to a 500. That is not a hypothetical — it is exactly what the
 * double-booking catch in appointments.post.ts did until an integration test
 * raced two real bookings and got a 500 instead of a 409.
 *
 * Walks the cause chain rather than reading `cause.code` directly, so another
 * layer of wrapping cannot quietly break it again.
 */
export function pgErrorCode(err: unknown): string | undefined {
  let e: unknown = err
  for (let depth = 0; e && depth < 5; depth++) {
    const code = (e as { code?: unknown }).code
    // SQLSTATE is always five characters, e.g. '23P01'. Node's own errors use
    // `code` too ('ECONNREFUSED'), so the shape is worth checking.
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code
    e = (e as { cause?: unknown }).cause
  }
  return undefined
}

/** exclusion_violation — a constraint such as visits_no_double_booking refused the row. */
export const EXCLUSION_VIOLATION = '23P01'
/** unique_violation. */
export const UNIQUE_VIOLATION = '23505'
/**
 * Transient failures where the transaction was aborted through no fault of the
 * caller's input, and retrying is the right response: deadlock_detected and
 * serialization_failure.
 */
export const TRANSIENT_CODES = new Set(['40P01', '40001'])
