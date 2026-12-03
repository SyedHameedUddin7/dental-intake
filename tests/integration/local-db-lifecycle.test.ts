/**
 * The disposable database's own lifecycle, driven for real.
 *
 * This is the one suite that starts and destroys a container rather than using
 * the shared one, because what it is testing *is* the start-up path. It runs on
 * its own name and port so it cannot disturb the database the rest of the
 * integration suite is using.
 *
 * Opt-in: it costs about a minute and needs a working Docker daemon, so it is
 * skipped unless DB_LIFECYCLE=1. `npm run test:db:lifecycle` sets that.
 *
 * The bug it exists for: `test-db.mjs up` reran the entire migration journal
 * every time, so the second `npm run seed:local` on the same container died
 * with `type "audit_action" already exists`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')

// Point dotenv at an empty file. The scripts under test call
// `import 'dotenv/config'`, and a developer's .env may well define
// DEMO_DATABASE_URL — which would make the refusal cases below pass or fail
// depending on whose machine they run on.
const EMPTY_ENV = join(mkdtempSync(join(tmpdir(), 'lifecycle-')), 'empty.env')
writeFileSync(EMPTY_ENV, '')
const NAME = 'dental-intake-lifecycle-test'
const PORT = '55433'
const URL_ = `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`

const env: Record<string, string | undefined> = {
  ...process.env,
  TEST_DB_NAME: NAME,
  TEST_DB_PORT: PORT,
  DOTENV_CONFIG_PATH: EMPTY_ENV,
}
delete env.DATABASE_URL
delete env.DEMO_DATABASE_URL
delete env.DEMO_DB_ACK

const enabled = process.env.DB_LIFECYCLE === '1'

const script = (name: string, args: string[] = [], extraEnv: Record<string, string> = {}) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts', name), ...args], {
    encoding: 'utf8',
    env: { ...env, ...extraEnv },
  })

/** Run SQL inside the lifecycle container. */
const sql = (text: string) =>
  execFileSync(
    'docker',
    ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-h', '127.0.0.1', '-tA', '-c', text],
    { encoding: 'utf8' },
  ).trim()

const removeContainer = () => {
  try {
    execFileSync('docker', ['rm', '-f', NAME], { stdio: 'pipe' })
  } catch { /* not present */ }
}

describe.skipIf(!enabled)('disposable database lifecycle', () => {
  beforeAll(() => removeContainer(), 60_000)
  afterAll(() => removeContainer(), 60_000)

  it('initialises a fresh database from nothing', () => {
    const r = script('test-db.mjs', ['up'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('applying Supabase bootstrap')
    expect(r.stdout).toMatch(/migrations: applying \d+/)

    // The real schema is there, not a hand-maintained copy.
    expect(sql(`select to_regclass('public.visits') is not null`)).toBe('t')
    expect(sql(`select count(*)::int from pg_type where typname = 'audit_action'`)).toBe('1')
    // ...including the pieces only the later migrations add.
    expect(sql(`select count(*)::int from pg_constraint where conname = 'visits_no_double_booking'`)).toBe('1')
  }, 180_000)

  it('is a no-op when run again — the original bug', () => {
    const r = script('test-db.mjs', ['up'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/migrations: all \d+ already applied/)
    // The exact failure this replaces.
    expect(r.stderr).not.toContain('already exists')
    expect(r.stdout).not.toContain('applying Supabase bootstrap')
  }, 120_000)

  it('reports status without changing anything', () => {
    const r = script('test-db.mjs', ['status'])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('fully migrated')
    expect(r.stdout).not.toContain('pending')
  }, 60_000)

  it('adopts a database migrated before tracking existed', () => {
    // Exactly the state every developer's container was already in: fully
    // migrated by the old script, with no record of it.
    sql('drop schema testdb_meta cascade')

    const r = script('test-db.mjs', ['up'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('adopting an already-migrated database')
    expect(r.stdout).toMatch(/migrations: all \d+ already applied/)
    expect(sql(`select count(*)::int from testdb_meta.applied`)).not.toBe('0')
  }, 120_000)

  it('refuses a half-initialised database instead of guessing', () => {
    // Tracking gone AND the last migration's objects gone: the script cannot
    // tell how far it got, so it must stop and say so.
    sql('drop schema testdb_meta cascade')
    sql('drop index if exists public.visits_patient_id_idx')

    const r = script('test-db.mjs', ['up'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('partially initialised')
    expect(r.stderr).toContain('test-db.mjs reset')
  }, 120_000)

  it('recovers from that state with reset', () => {
    const r = script('test-db.mjs', ['reset'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/migrations: applying \d+/)
    expect(sql(`select to_regclass('public.visits_patient_id_idx') is not null`)).toBe('t')
    expect(sql(`select count(*)::int from testdb_meta.applied`)).not.toBe('0')
  }, 180_000)

  it('creates synthetic staff the demo seed can attribute to', () => {
    const r = script('seed-local-staff.mjs', [], { DEMO_DATABASE_URL: URL_ })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('4 created')

    // seed-demo.mjs needs at least one dentist and one front_desk/admin.
    expect(sql(`select count(*)::int from public.profiles where role = 'dentist'`)).toBe('2')
    expect(sql(`select count(*)::int from public.profiles where role in ('front_desk','admin')`)).toBe('2')
    // The FK to auth.users means a profile cannot exist without its user.
    expect(sql('select count(*)::int from auth.users')).toBe('4')
  }, 120_000)

  it('creates staff idempotently', () => {
    const r = script('seed-local-staff.mjs', [], { DEMO_DATABASE_URL: URL_ })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('0 created, 4 already present')
    expect(sql('select count(*)::int from public.profiles')).toBe('4')
  }, 120_000)

  it('seeds the demo data', () => {
    const r = script('seed-demo.mjs', [], { DEMO_DATABASE_URL: URL_ })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('Seeded 12 patients')
    expect(sql('select count(*)::int from public.patients')).toBe('12')
    expect(sql('select count(*)::int from public.visits')).toBe('14')
  }, 120_000)

  it('seeds again without duplicating anything', () => {
    const r = script('seed-demo.mjs', [], { DEMO_DATABASE_URL: URL_ })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('Replaced 12 patient(s)')
    expect(sql('select count(*)::int from public.patients')).toBe('12')
    expect(sql('select count(*)::int from public.visits')).toBe('14')
  }, 120_000)

  it('records a current model against the seeded summary, not a retired one', () => {
    expect(sql('select model from public.ai_summaries limit 1')).not.toBe('llama-3.3-70b-versatile')
  }, 60_000)

  it('refuses to create staff against a non-local host', () => {
    const r = script('seed-local-staff.mjs', [], {
      DEMO_DATABASE_URL: 'postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres',
      DEMO_DB_ACK: 'i-understand-this-is-not-a-throwaway-database',
    })
    // Even with the acknowledgement that unlocks the demo seed.
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Refusing to create staff accounts on a remote host')
    expect(sql('select count(*)::int from public.profiles')).toBe('4')
  }, 60_000)

  it('refuses to seed with no DEMO_DATABASE_URL, rather than using DATABASE_URL', () => {
    const r = script('seed-demo.mjs', [], { DATABASE_URL: URL_ })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('DEMO_DATABASE_URL is not set')
    // Untouched: nothing fell back.
    expect(sql('select count(*)::int from public.patients')).toBe('12')
  }, 60_000)
})
