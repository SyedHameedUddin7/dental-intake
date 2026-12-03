/**
 * The safety rail, kept in its own module so it can be imported without
 * opening a connection (tests/support/db.ts connects at import time).
 *
 * This is not ceremony: the integration tests TRUNCATE tables, and the
 * Supabase project holds the records the demo runs on. A mistyped env var
 * must fail the run, never empty a real schedule.
 */
export function assertDisposable(u: string | undefined): string {
  if (!u) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Run `npm run test:db:up` first — '
      + 'integration tests never fall back to DATABASE_URL.',
    )
  }
  const { hostname, port } = new URL(u)
  const local = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
  if (!local) throw new Error(`refusing to test against a non-local host: ${hostname}`)
  if (/supabase|rds\.amazonaws|neon\.tech|pooler/i.test(u)) {
    throw new Error('refusing: TEST_DATABASE_URL looks like a managed/production database')
  }
  if (!port) throw new Error('refusing: TEST_DATABASE_URL has no explicit port')
  return u
}
