/**
 * Connection + fixtures for integration tests.
 *
 * Everything here runs against the disposable container from
 * `scripts/test-db.mjs`, never the app's database. The guard below is not
 * ceremony: these tests TRUNCATE tables, and the Supabase project holds the
 * records the demo depends on. A mistyped env var should fail the run, not
 * empty a schedule.
 */
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../../server/db/schema'
import { assertDisposable } from './db-guard'

export const TEST_DATABASE_URL = assertDisposable(process.env.TEST_DATABASE_URL)

export const sql = postgres(TEST_DATABASE_URL, { prepare: false, max: 10 })
export const testDb = drizzle(sql, { schema })

/**
 * Wipes the tables these tests write to. `audit_log` is included here, and
 * ONLY here, because this database is disposable — the real audit trail is
 * append-only and is never deleted by anything in this repo.
 */
export async function resetTables() {
  await sql`TRUNCATE TABLE
    public.ai_summaries,
    public.audit_log,
    public.consents,
    public.intake_submissions,
    public.visits,
    public.provider_hours,
    public.patients,
    public.profiles,
    auth.users
  RESTART IDENTITY CASCADE`
}

// Random, not a counter. Vitest gives each test file its own worker and so its
// own module registry, which would restart a counter at zero in every file and
// collide on auth.users.id the moment two files ran together.
let seq = 0
const uid = () => (seq++, randomUUID())

/** Synthetic staff member. No real person's details appear in any fixture. */
export async function makeProfile(role: 'admin' | 'front_desk' | 'dentist', fullName?: string) {
  const id = uid()
  await sql`INSERT INTO auth.users (id, email) VALUES (${id}, ${`${role}-${seq}@example.test`})`
  await sql`INSERT INTO public.profiles (id, full_name, role)
            VALUES (${id}, ${fullName ?? `Test ${role} ${seq}`}, ${role}::user_role)`
  return id
}

/** Synthetic patient. Names are obviously fake on purpose. */
export async function makePatient(first = 'Test', last = `Patient${seq + 1}`) {
  const id = uid()
  await sql`INSERT INTO public.patients (id, first_name, last_name, date_of_birth)
            VALUES (${id}, ${first}, ${last}, '1990-01-01')`
  return id
}

export async function closeDb() {
  await sql.end({ timeout: 5 })
}
