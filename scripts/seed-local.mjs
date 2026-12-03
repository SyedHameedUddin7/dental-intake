#!/usr/bin/env node
/**
 * One command for a working local demo database.
 *
 *   npm run seed:local
 *
 * Runs, in order:
 *
 *   1. start the disposable Postgres container        (test-db.mjs up)
 *   2. apply the Supabase stand-ins, once             (test-db.mjs up)
 *   3. apply the migration history, exactly once      (test-db.mjs up)
 *   4. clear rows left behind by the test suite
 *   5. create synthetic staff profiles, local only    (seed-local-staff.mjs)
 *   6. run the guarded demo seed against it           (seed-demo.mjs)
 *
 * Every step is idempotent, so running this twice is not an error and the
 * second run reports what was already there rather than failing. Steps 1–3
 * used to be a blind re-run of the whole journal, which failed the second time
 * with `type "audit_action" already exists`.
 *
 * The target is always the local container. DEMO_DATABASE_URL is set from
 * test-db.mjs rather than read from the environment, and DATABASE_URL is
 * removed from every child's environment, so nothing downstream can reach the
 * Supabase project even if a shell happens to hold its credentials.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import postgres from 'postgres'
import { TEST_DATABASE_URL } from './test-db.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

// Same precaution as scripts/with-test-db.mjs: the app's own connection string
// is stripped, not merely overridden, so there is no value for anything
// downstream to fall back to.
const env = { ...process.env, DEMO_DATABASE_URL: TEST_DATABASE_URL }
delete env.DATABASE_URL

function step(n, label, script, args = []) {
  console.log(`\n── ${n}. ${label} ${'─'.repeat(Math.max(0, 56 - label.length))}`)
  const r = spawnSync(process.execPath, [join(HERE, script), ...args], { stdio: 'inherit', env })
  if (r.status !== 0) {
    console.error(`\nFailed at step ${n} (${label}).`)
    if (script === 'test-db.mjs') {
      console.error('If the database is in a state this script cannot repair:\n\n    node scripts/test-db.mjs reset\n')
    }
    process.exit(r.status ?? 1)
  }
}

/**
 * Clear what the integration suite leaves behind.
 *
 * The container is shared between `npm run test:all` and the demo, and the
 * tests create their own staff fixtures. Without this, a seed run straight
 * after a test run picks up a leftover dentist — the demo was attributed to
 * "Dr Alpha" rather than the two dentists this pipeline creates, and which one
 * it chose depended on row order. "Reproducible" has to mean the same result
 * every time, not usually.
 *
 * Only ever the local container: the connection string comes from
 * test-db.mjs, never from the environment. `audit_log` is included for the
 * same reason tests/support/db.ts includes it, and for no other — this
 * database is disposable. The real audit trail is append-only and nothing in
 * this repository deletes from it.
 */
async function clearPreviousData() {
  console.log(`\n── 2. clearing rows from previous runs ${'─'.repeat(25)}`)
  const sql = postgres(TEST_DATABASE_URL, { prepare: false })
  try {
    const [{ n }] = await sql`select count(*)::int as n from public.profiles`
    await sql`TRUNCATE TABLE
      public.ai_summaries, public.audit_log, public.consents,
      public.intake_submissions, public.visits, public.provider_hours,
      public.patients, public.profiles, auth.users
    RESTART IDENTITY CASCADE`
    console.log(`Cleared ${n} existing profile(s) and all demo/test rows.`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

step(1, 'disposable database, bootstrap and migrations', 'test-db.mjs', ['up'])
await clearPreviousData()
step(3, 'synthetic staff accounts (local only)', 'seed-local-staff.mjs')
step(4, 'demo data', 'seed-demo.mjs')

console.log(`
── ready ${'─'.repeat(56)}

Local demo database: ${TEST_DATABASE_URL}

This database is disposable and is NOT what the deployed site uses. It also has
migrations 0013 and 0014 applied, which production does not — so double-booking
is enforced here by the database and in production only by the handler's own
check. Don't demo this one and describe it as the deployed site.

    node scripts/test-db.mjs status    what is applied
    node scripts/test-db.mjs reset     start over
    node scripts/test-db.mjs down      remove it
`)
