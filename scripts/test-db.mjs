#!/usr/bin/env node
/**
 * Disposable Postgres for integration tests.
 *
 *   node scripts/test-db.mjs up      start a container, bootstrap it, migrate
 *   node scripts/test-db.mjs down    remove it
 *   node scripts/test-db.mjs reset   remove and recreate it from scratch
 *   node scripts/test-db.mjs status  show which migrations are applied
 *   node scripts/test-db.mjs url     print the connection string
 *
 * `up` is idempotent. It records every migration it applies in a tracking
 * table and applies only what is missing, so running it against a container
 * that is already initialised does nothing and succeeds. It used to rerun the
 * whole journal unconditionally, which failed on `0000` with
 * `type "audit_action" already exists` the second time anybody ran it.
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
// Overridable so a test can drive a container of its own without disturbing
// the shared one developers and the integration suite are using.
const NAME = process.env.TEST_DB_NAME ?? 'dental-intake-testdb'
const PORT = process.env.TEST_DB_PORT ?? '55432'
const IMAGE = 'postgres:16-alpine'
export const TEST_DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`

// Where this script records what it has applied. A schema of its own, so it
// is obviously not part of the application schema and a TRUNCATE of the public
// tables between tests cannot touch it.
const META_SCHEMA = 'testdb_meta'
const BOOTSTRAP_TAG = '@bootstrap'

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: 'pipe', encoding: 'utf8', ...opts })

const quiet = (cmd, args) => {
  try { return run(cmd, args) } catch { return null }
}

/** Run SQL and return stdout. Throws on error. */
function psql(sqlText, { quiet: q = true } = {}) {
  return execSync(
    `docker exec -i ${NAME} psql -U postgres -d postgres -h 127.0.0.1 -v ON_ERROR_STOP=1 -tA${q ? ' -q' : ''}`,
    { input: sqlText, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' },
  )
}

/** Run SQL, returning null instead of throwing. */
function psqlQuiet(sqlText) {
  try { return psql(sqlText) } catch { return null }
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

  // --- work out what this database already has -------------------------
  //
  // Three states are possible and they need different handling:
  //
  //   fresh      nothing at all          -> bootstrap, apply the whole journal
  //   tracked    our tracking table      -> apply only the tags it is missing
  //   legacy     app objects, no table   -> initialised by an older version of
  //                                         this script, which kept no record
  //
  psql(`CREATE SCHEMA IF NOT EXISTS ${META_SCHEMA};
        CREATE TABLE IF NOT EXISTS ${META_SCHEMA}.applied (
          tag        text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        );`)

  const journal = JSON.parse(
    readFileSync(join(ROOT, 'server/db/migrations/meta/_journal.json'), 'utf8'),
  )
  const tags = journal.entries.map((e) => e.tag)

  const applied = new Set(
    (psql(`SELECT tag FROM ${META_SCHEMA}.applied`) || '')
      .split('\n').map((l) => l.trim()).filter(Boolean),
  )

  // An application object that predates the tracking table means this database
  // was initialised before `up` kept records. Adopt it rather than failing, but
  // only if the LAST migration's objects are present — migrations are applied
  // in order, so the last one landing means they all did. Anything short of
  // that is a partial state this script cannot reason about, and the honest
  // answer is to recreate a disposable database rather than guess.
  if (applied.size === 0) {
    const hasAppObjects = psqlQuiet(`SELECT to_regclass('public.profiles') IS NOT NULL`)?.trim() === 't'
    if (hasAppObjects) {
      const lastApplied = psqlQuiet(
        `SELECT to_regclass('public.visits_patient_id_idx') IS NOT NULL`,
      )?.trim() === 't'

      if (!lastApplied) {
        console.error(`
${NAME} is partially initialised: it has application tables but not the full
migration history, and no record of how far it got.

It is a disposable database, so the fix is to recreate it:

    node scripts/test-db.mjs reset
`.trim())
        process.exit(1)
      }

      console.log('adopting an already-migrated database (no tracking table yet)')
      psql(
        `INSERT INTO ${META_SCHEMA}.applied (tag) VALUES ${[BOOTSTRAP_TAG, ...tags]
          .map((t) => `('${t}')`).join(',')} ON CONFLICT DO NOTHING;`,
      )
      for (const t of [BOOTSTRAP_TAG, ...tags]) applied.add(t)
    }
  }

  // --- bootstrap --------------------------------------------------------
  // Idempotent in its own right (IF NOT EXISTS / OR REPLACE / duplicate_object
  // handlers), so re-running is harmless — but it is still recorded, so a
  // normal `up` on an initialised database touches nothing at all.
  if (!applied.has(BOOTSTRAP_TAG)) {
    console.log('applying Supabase bootstrap')
    psql(readFileSync(join(ROOT, 'tests/support/bootstrap-supabase.sql'), 'utf8'))
    psql(`INSERT INTO ${META_SCHEMA}.applied (tag) VALUES ('${BOOTSTRAP_TAG}') ON CONFLICT DO NOTHING`)
  }

  // --- migrations -------------------------------------------------------
  //
  // Applied file by file, in journal order, rather than via `drizzle-kit
  // migrate`: drizzle wraps the whole run in ONE transaction, so a failure
  // anywhere rolls back everything and reports almost nothing. One file at a
  // time names the migration that broke.
  //
  // Each file runs inside its own transaction together with the row recording
  // it, so the two cannot disagree: a migration that fails leaves neither its
  // objects nor its tracking row behind, and retrying is always safe. None of
  // the migrations contain a statement that cannot run in a transaction —
  // 0014 says in as many words why it does not use CREATE INDEX CONCURRENTLY.
  const pending = journal.entries.filter((e) => !applied.has(e.tag))

  if (!pending.length) {
    console.log(`migrations: all ${tags.length} already applied`)
  } else {
    console.log(`migrations: ${applied.size ? `${tags.length - pending.length} already applied, ` : ''}applying ${pending.length}`)
    for (const entry of pending) {
      const file = join(ROOT, 'server/db/migrations', `${entry.tag}.sql`)
      // drizzle writes `--> statement-breakpoint` between statements; psql does
      // not need it, and it is a comment, so the file runs as-is.
      try {
        psql(`BEGIN;
${readFileSync(file, 'utf8')}
INSERT INTO ${META_SCHEMA}.applied (tag) VALUES ('${entry.tag}');
COMMIT;`)
        console.log(`  ${entry.tag}`)
      } catch (e) {
        console.error(`\nmigration failed: ${entry.tag}`)
        console.error(String(e.stderr || e.stdout || e.message).trim())
        console.error(`
Nothing from this migration was applied — it ran inside a transaction, so the
database is exactly as it was before this step, and nothing was recorded for it.
Fix the cause and run \`node scripts/test-db.mjs up\` again, or start over with
\`node scripts/test-db.mjs reset\`.

\`node scripts/test-db.mjs status\` shows what is applied.`.trim())
        process.exit(1)
      }
    }
  }

  console.log(`\nready: ${TEST_DATABASE_URL}`)
}

function status() {
  if (containerState() !== 'running') { console.log(`${NAME} is not running`); return }
  const journal = JSON.parse(
    readFileSync(join(ROOT, 'server/db/migrations/meta/_journal.json'), 'utf8'),
  )
  const applied = new Set(
    (psqlQuiet(`SELECT tag FROM ${META_SCHEMA}.applied`) || '')
      .split('\n').map((l) => l.trim()).filter(Boolean),
  )
  console.log(`${NAME} on :${PORT}`)
  console.log(`bootstrap: ${applied.has(BOOTSTRAP_TAG) ? 'applied' : 'MISSING'}`)
  for (const e of journal.entries) {
    console.log(`  ${applied.has(e.tag) ? '✓' : ' '} ${e.tag}`)
  }
  const missing = journal.entries.filter((e) => !applied.has(e.tag)).length
  console.log(missing ? `${missing} migration(s) pending — run \`up\`` : 'fully migrated')
}

async function reset() {
  down()
  await up()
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
else if (cmd === 'reset') await reset()
else if (cmd === 'status') status()
else if (cmd === 'url') console.log(TEST_DATABASE_URL)
else { console.error('usage: test-db.mjs up|down|reset|status|url'); process.exit(1) }
