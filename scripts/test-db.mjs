#!/usr/bin/env node
/**
 * Disposable Postgres for integration tests.
 *
 *   node scripts/test-db.mjs up     start a container, bootstrap it, migrate
 *   node scripts/test-db.mjs down   remove it
 *   node scripts/test-db.mjs url    print the connection string
 *
 * Deliberately NOT the app's database. Integration tests must never reach the
 * Supabase project — it holds the (synthetic, but real-to-the-app) patient
 * records the demo depends on, and tests delete and recreate rows freely.
 *
 * The container runs the real migration history, so the schema under test is
 * the schema that ships, including the RLS policies and the exclusion
 * constraint. A hand-maintained copy would drift and quietly stop proving
 * anything.
 */
import { execFileSync, execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const NAME = 'dental-intake-testdb'
const PORT = process.env.TEST_DB_PORT ?? '55432'
const IMAGE = 'postgres:16-alpine'
export const TEST_DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: 'pipe', encoding: 'utf8', ...opts })

const quiet = (cmd, args) => {
  try { return run(cmd, args) } catch { return null }
}

function containerState() {
  const out = quiet('docker', ['ps', '-a', '--filter', `name=^/${NAME}$`, '--format', '{{.State}}'])
  return out?.trim() || null
}

async function up() {
  const state = containerState()
  if (state === 'running') {
    console.log(`${NAME} already running on :${PORT}`)
  } else {
    if (state) {
      console.log(`removing previous ${NAME} (${state})`)
      quiet('docker', ['rm', '-f', NAME])
    }
    console.log(`starting ${IMAGE} as ${NAME} on :${PORT}`)
    run('docker', [
      'run', '-d', '--name', NAME,
      '-e', 'POSTGRES_PASSWORD=postgres',
      '-e', 'POSTGRES_DB=postgres',
      '-p', `${PORT}:5432`,
      IMAGE,
    ])
  }

  // NOT pg_isready: the official image starts a temporary socket-only server
  // to run its init scripts, and pg_isready answers for that one. Probing over
  // TCP with a real query is the only signal that the actual server is up.
  process.stdout.write('waiting for postgres')
  let ready = false
  for (let i = 0; i < 90; i++) {
    const ok = quiet('docker', [
      'exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres',
      '-h', '127.0.0.1', '-tAc', 'select 1',
    ])
    if (ok?.trim() === '1') { ready = true; console.log(' ready'); break }
    process.stdout.write('.')
    await new Promise((r) => setTimeout(r, 500))
  }
  if (!ready) { console.error('\npostgres did not become ready'); process.exit(1) }

  console.log('applying Supabase bootstrap')
  execSync(`docker exec -i ${NAME} psql -U postgres -d postgres -h 127.0.0.1 -v ON_ERROR_STOP=1 -q`, {
    input: run('cat', [join(ROOT, 'tests/support/bootstrap-supabase.sql')]),
    stdio: ['pipe', 'inherit', 'inherit'],
  })

  // Applied file by file, in journal order, rather than via `drizzle-kit
  // migrate`: drizzle wraps the whole run in ONE transaction, so a failure
  // anywhere rolls back everything and reports almost nothing. One file at a
  // time names the migration that broke.
  console.log('running migrations')
  const journal = JSON.parse(
    readFileSync(join(ROOT, 'server/db/migrations/meta/_journal.json'), 'utf8'),
  )
  for (const entry of journal.entries) {
    const file = join(ROOT, 'server/db/migrations', `${entry.tag}.sql`)
    // drizzle writes `--> statement-breakpoint` between statements; psql does
    // not need it, and it is a comment, so the file runs as-is.
    try {
      execSync(
        `docker exec -i ${NAME} psql -U postgres -d postgres -h 127.0.0.1 -v ON_ERROR_STOP=1 -q`,
        { input: readFileSync(file, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'] },
      )
      console.log(`  ${entry.tag}`)
    } catch (e) {
      console.error(`\nmigration failed: ${entry.tag}`)
      console.error(String(e.stderr || e.stdout || e.message).trim())
      process.exit(1)
    }
  }

  console.log(`\nready: ${TEST_DATABASE_URL}`)
}

function down() {
  if (!containerState()) { console.log(`${NAME} not present`); return }
  quiet('docker', ['rm', '-f', NAME])
  console.log(`removed ${NAME}`)
}

// Guarded so the module can be imported for TEST_DATABASE_URL (see
// with-test-db.mjs) without running the CLI as a side effect.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
const cmd = isMain ? process.argv[2] : null
if (!isMain) { /* imported: export only */ }
else if (cmd === 'up') await up()
else if (cmd === 'down') down()
else if (cmd === 'url') console.log(TEST_DATABASE_URL)
else { console.error('usage: test-db.mjs up|down|url'); process.exit(1) }
