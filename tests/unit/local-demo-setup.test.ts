import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')

const testDb = read('scripts/test-db.mjs')
const seedLocal = read('scripts/seed-local.mjs')
const staff = read('scripts/seed-local-staff.mjs')
const bootstrap = read('tests/support/bootstrap-supabase.sql')

/**
 * Static checks on the local-demo scripts. The behaviour they describe is
 * exercised for real against a container in
 * tests/integration/local-db-lifecycle.test.ts; these are the fast guards that
 * run everywhere, including where Docker is unavailable.
 */
describe('disposable database initialisation', () => {
  it('records what it applies instead of rerunning the journal blindly', () => {
    // The bug: `up` applied every migration every time, so the second run died
    // on 0000 with `type "audit_action" already exists`.
    expect(testDb).toMatch(/CREATE TABLE IF NOT EXISTS \$\{META_SCHEMA\}\.applied/)
    expect(testDb).toMatch(/SELECT tag FROM \$\{META_SCHEMA\}\.applied/)
    expect(testDb).toMatch(/journal\.entries\.filter\(\(e\) => !applied\.has\(e\.tag\)\)/)
  })

  it('keeps its bookkeeping out of the application schema', () => {
    // resetTables() truncates the public tables between tests; the record of
    // applied migrations must not be caught by that.
    expect(testDb).toMatch(/const META_SCHEMA = 'testdb_meta'/)
    expect(testDb).not.toMatch(/CREATE TABLE IF NOT EXISTS public\.applied/)
  })

  it('applies each migration and its tracking row in one transaction', () => {
    // So a failure can never leave objects behind without a record of them,
    // which is what makes a retry safe rather than a second collision.
    const block = testDb.slice(testDb.indexOf('for (const entry of pending)'))
    const stmt = block.slice(block.indexOf('psql(`'), block.indexOf('console.log(`  ${entry.tag}`)'))
    expect(stmt).toContain('BEGIN;')
    expect(stmt).toContain('COMMIT;')
    expect(stmt).toMatch(/INSERT INTO \$\{META_SCHEMA\}\.applied/)
  })

  it('does not paper over the problem with IF NOT EXISTS in the migrations', () => {
    // The fix belongs in the runner, not in the migration SQL — weakening the
    // DDL would also weaken what production applies.
    const migrations = ['0000_freezing_next_avengers', '0001_auth_users_fk_and_profile_trigger']
    for (const tag of migrations) {
      const sql = read(`server/db/migrations/${tag}.sql`)
      expect(sql, `${tag} should not have been loosened`).not.toMatch(/CREATE TYPE IF NOT EXISTS/i)
    }
  })

  it('offers a recovery path for a half-initialised database', () => {
    expect(testDb).toMatch(/test-db\.mjs reset/)
    expect(testDb).toMatch(/partially initialised/)
    expect(testDb).toMatch(/async function reset/)
  })

  it('adopts an already-migrated database only if the last migration landed', () => {
    // Migrations apply in order, so the last one being present means they all
    // are. Anything short of that is a state the script cannot reason about.
    const block = testDb.slice(testDb.indexOf('if (applied.size === 0)'))
    expect(block).toMatch(/visits_patient_id_idx/)
    expect(block).toMatch(/if \(!lastApplied\)/)
    expect(block).toMatch(/process\.exit\(1\)/)
  })

  it('names a sentinel that the last migration actually creates', () => {
    // If 0014 is renamed or that index removed, adoption silently stops
    // working and every legacy container is told to reset.
    const journal = JSON.parse(read('server/db/migrations/meta/_journal.json'))
    const lastTag = journal.entries[journal.entries.length - 1].tag
    expect(read(`server/db/migrations/${lastTag}.sql`)).toContain('visits_patient_id_idx')
  })
})

describe('the Supabase stand-in', () => {
  it('has the auth.users columns the migrations reference', () => {
    // 0001 and 0008 read these in the sign-up trigger. 0009 drops the trigger,
    // so a fully migrated database never touches them — but one stopped
    // between 0001 and 0009 does, and fails without them.
    for (const col of ['raw_user_meta_data', 'raw_app_meta_data']) {
      expect(bootstrap, `auth.users is missing ${col}`).toContain(col)
      const referenced = ['0001_auth_users_fk_and_profile_trigger', '0008_staff_only_reads']
        .some((t) => read(`server/db/migrations/${t}.sql`).includes(col))
      expect(referenced, `${col} is no longer referenced — is it still needed?`).toBe(true)
    }
  })

  it('stays idempotent, since it is applied to live containers', () => {
    expect(bootstrap).toMatch(/CREATE SCHEMA IF NOT EXISTS auth/)
    expect(bootstrap).toMatch(/CREATE TABLE IF NOT EXISTS auth\.users/)
    expect(bootstrap).toMatch(/ADD COLUMN IF NOT EXISTS raw_user_meta_data/)
    expect(bootstrap).toMatch(/CREATE OR REPLACE FUNCTION auth\.uid/)
  })
})

describe('local staff accounts', () => {
  it('creates both halves, because no trigger makes profiles any more', () => {
    // 0009 dropped the sign-up trigger: a profile exists only because
    // something inserted it. Inserting only the auth user would leave the
    // demo seed unable to find a dentist.
    expect(staff).toMatch(/insert into auth\.users/)
    expect(staff).toMatch(/insert into public\.profiles/)
  })

  it('is idempotent', () => {
    expect(staff).toMatch(/on conflict \(id\) do update/)
  })

  it('covers every role the demo needs', () => {
    const roles = [...staff.matchAll(/role: '(\w+)'/g)].map((m) => m[1])
    expect(roles).toContain('admin')
    expect(roles).toContain('front_desk')
    expect(roles.filter((r) => r === 'dentist')).toHaveLength(2)
  })

  it('includes the dentist name seed-demo.mjs looks for', () => {
    // seed-demo.mjs picks the full-time week with /riya/i. Renaming this
    // person changes which working hours the demo shows, silently.
    const names = [...staff.matchAll(/name: '([^']+)'/g)].map((m) => m[1])
    expect(names.some((n) => /riya/i.test(n)), 'no dentist matches /riya/i').toBe(true)
    expect(read('scripts/seed-demo.mjs')).toMatch(/\/riya\/i/)
  })

  it('uses fixed ids, so a re-run updates rather than accumulates', () => {
    const ids = [...staff.matchAll(/id: '([0-9a-f-]{36})'/g)].map((m) => m[1])
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
  })
})

describe('production isolation', () => {
  it('refuses to create staff anywhere but a local database', () => {
    // Deliberately stricter than the demo seed: there is no acknowledgement
    // that unlocks a remote host here.
    expect(staff).toMatch(/if \(!target\.local\)/)
    expect(staff).toMatch(/Refusing to create staff accounts on a remote host/)
    expect(staff).not.toMatch(/DEMO_DB_ACK/)
  })

  it('strips DATABASE_URL from every child process', () => {
    expect(seedLocal).toMatch(/delete env\.DATABASE_URL/)
    expect(seedLocal).not.toMatch(/process\.env\.DATABASE_URL/)
  })

  it('points the seed at the container, not at whatever the shell holds', () => {
    expect(seedLocal).toMatch(/DEMO_DATABASE_URL: TEST_DATABASE_URL/)
  })

  it('only ever targets 127.0.0.1', () => {
    expect(testDb).toMatch(/postgresql:\/\/postgres:postgres@127\.0\.0\.1:\$\{PORT\}/)
  })

  it('runs its steps in an order that cannot seed an unmigrated database', () => {
    const calls = seedLocal.slice(seedLocal.indexOf("step(1,"))
    const up = calls.indexOf("'test-db.mjs'")
    const clear = calls.indexOf('clearPreviousData()')
    const staffStep = calls.indexOf("'seed-local-staff.mjs'")
    const seedStep = calls.indexOf("'seed-demo.mjs'")
    expect(up).toBeGreaterThan(-1)
    expect(up).toBeLessThan(clear)
    expect(clear).toBeLessThan(staffStep)
    expect(staffStep).toBeLessThan(seedStep)
  })

  it('clears leftovers from the container, not from a URL in the environment', () => {
    // The truncate is the most destructive thing in this pipeline. Its
    // connection string must come from test-db.mjs and nowhere else.
    const fn = seedLocal.slice(
      seedLocal.indexOf('async function clearPreviousData'),
      seedLocal.indexOf('step(1,'),
    )
    expect(fn).toContain('postgres(TEST_DATABASE_URL')
    expect(fn).not.toMatch(/process\.env/)
    expect(fn).toContain('TRUNCATE TABLE')
  })
})
