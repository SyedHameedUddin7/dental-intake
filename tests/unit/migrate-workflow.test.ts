/**
 * Safeguards on the production migration workflow.
 *
 * These assert the shape of .github/workflows/migrate.yml rather than running
 * it. That is a real limit and worth stating: nothing here proves the workflow
 * executes correctly on a runner, only that the properties which make it safe
 * to merge have not been removed. The four runtime branches of the pre-flight
 * step (unreachable DB, missing secret, clear, conflicts found) were exercised
 * by hand against the disposable Postgres.
 *
 * The specific accident being guarded against: this workflow used to run
 * automatically on every push to master that touched a migration. Merging the
 * branch that introduced 0013 would have fired an unattended migration that
 * fails partway through, because an exclusion constraint cannot be created
 * over rows that already violate it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const yml = readFileSync(
  fileURLToPath(new URL('../../.github/workflows/migrate.yml', import.meta.url)),
  'utf8',
)

/** Lines with comments stripped, so prose never satisfies an assertion. */
const code = yml
  .split('\n')
  .map((l) => (l.trimStart().startsWith('#') ? '' : l))
  .join('\n')

/**
 * The workflow's steps, split on the `- name:` / `- uses:` boundaries, so a
 * single step can be asserted about on its own. Parsing is deliberately done
 * with string handling rather than a YAML library: `yaml` is only present as a
 * transitive dependency here, and a test that guards production migrations
 * should not quietly stop running if a lockfile update drops it.
 */
const steps = code
  .slice(code.indexOf('    steps:'))
  .split(/\n(?=      - (?:name|uses):)/)
  .slice(1)

const step = (needle: string) => {
  const found = steps.find((b) => b.includes(needle))
  expect(found, `no step matching ${needle}`).toBeTruthy()
  return found!
}

/** The `if:` guard at step level, if the step has one. */
const stepCondition = (block: string) => block.match(/^[ ]{8}if:\s*(.+)$/m)?.[1]?.trim()

describe('production migration workflow', () => {
  it('is manual only — no push or pull_request trigger', () => {
    expect(code).toMatch(/^on:\s*$/m)
    expect(code).toMatch(/^[ ]{2}workflow_dispatch:/m)
    expect(code).not.toMatch(/^[ ]{2}push:/m)
    expect(code).not.toMatch(/^[ ]{2}pull_request:/m)
    expect(code).not.toMatch(/^[ ]{2}schedule:/m)
  })

  it('has workflow_dispatch as its only trigger', () => {
    // Anything at two-space indent under `on:` is a trigger. There should be
    // exactly one, so a trigger cannot be reintroduced alongside the manual one.
    const onBlock = code.slice(code.indexOf('\non:'), code.indexOf('\nconcurrency:'))
    const triggers = [...onBlock.matchAll(/^[ ]{2}([a-z_]+):/gm)].map((m) => m[1])
    expect(triggers).toEqual(['workflow_dispatch'])
  })

  it('requires a typed confirmation', () => {
    expect(code).toMatch(/confirm:/)
    expect(code).toMatch(/required:\s*true/)
    // The gate itself, not just the input.
    expect(code).toMatch(/!=\s*"APPLY"/)
  })

  it('checks the confirmation before anything touches the database', () => {
    const confirm = code.indexOf('!= "APPLY"')
    const checkout = code.indexOf('actions/checkout')
    const migrate = code.indexOf('drizzle-kit migrate')
    expect(confirm).toBeGreaterThan(-1)
    expect(confirm).toBeLessThan(checkout)
    expect(confirm).toBeLessThan(migrate)
  })

  it('offers no input that could skip the pre-flight', () => {
    // A `skip_preflight` boolean existed briefly. The one occasion anybody
    // reaches for it is the occasion it is load-bearing: a migration that
    // failed partway, under time pressure, because of the very rows this
    // check reports.
    expect(code).not.toMatch(/skip[_-]?preflight/i)
    expect(code).not.toMatch(/skip[_-]?check/i)
    const inputs = [...code.matchAll(/^[ ]{6}([a-z_]+):\s*$/gm)].map((m) => m[1])
    expect(inputs).toEqual(['confirm'])
  })

  it('runs the pre-flight unconditionally — the step carries no if: guard', () => {
    expect(stepCondition(step('check-double-bookings.sql'))).toBeUndefined()
  })

  it('does not gate the migration step on anything either', () => {
    // A condition here would let the apply run in a state the pre-flight did
    // not clear, which is the same hole from the other side.
    expect(stepCondition(step('drizzle-kit migrate'))).toBeUndefined()
  })

  it('guards only the reporting step, and only with always()', () => {
    // Reporting is the one step that legitimately has a condition: it should
    // run even after a refusal. Any other conditional step is suspect.
    const conditional = steps
      .map((b) => [b.match(/^      - name:\s*(.+)$/m)?.[1]?.trim(), stepCondition(b)] as const)
      .filter(([, cond]) => cond !== undefined)
    expect(conditional).toEqual([['Report what is now applied', 'always()']])
  })

  it('runs the read-only pre-flight before applying anything', () => {
    const preflight = code.indexOf('scripts/check-double-bookings.sql')
    const migrate = code.indexOf('drizzle-kit migrate')
    expect(preflight).toBeGreaterThan(-1)
    expect(migrate).toBeGreaterThan(-1)
    expect(preflight).toBeLessThan(migrate)
  })

  it('keeps the environment protection and serialises runs', () => {
    expect(code).toMatch(/environment:\s*production/)
    expect(code).toMatch(/concurrency:/)
    expect(code).toMatch(/cancel-in-progress:\s*false/)
  })

  it('fails safely when the database URL is absent', () => {
    expect(code).toMatch(/-z\s+"\$\{DATABASE_URL:-\}"/)
    expect(code).toMatch(/DATABASE_URL secret is not set/)
  })

  it('fails safely when psql is missing rather than erroring obscurely later', () => {
    expect(code).toMatch(/command -v psql/)
  })

  it('never enables shell tracing, which would echo the connection string', () => {
    // `set -x` would expand "$DATABASE_URL" into the log. GitHub masks
    // registered secrets, but not printing them at all is the better
    // guarantee. Comments are stripped above, so the prose explaining this
    // does not satisfy the check.
    expect(code).not.toMatch(/set\s+-[a-z]*x/)
  })

  it('stops with a non-zero exit when conflicts are found', () => {
    const block = code.slice(code.indexOf('conflicts='))
    expect(block).toMatch(/exit 1/)
    expect(block).toMatch(/Nothing was migrated/)
  })
})

describe('the pre-flight query itself', () => {
  const sql = readFileSync(
    fileURLToPath(new URL('../../scripts/check-double-bookings.sql', import.meta.url)),
    'utf8',
  )

  it('is read-only', () => {
    // This file is run against PRODUCTION. It must not be able to change it.
    const stripped = sql.replace(/--.*$/gm, '')
    for (const verb of [
      'insert', 'update', 'delete', 'alter', 'drop', 'truncate',
      'create', 'grant', 'revoke', 'copy',
    ]) {
      expect(stripped.toLowerCase(), `found a ${verb} statement`).not.toMatch(
        new RegExp(`\\b${verb}\\s`, 'i'),
      )
    }
    expect(stripped.toLowerCase()).toMatch(/\bselect\b/)
  })

  it('matches the constraint in 0013 — same range, same status filter', () => {
    // If these drift, the pre-flight either misses conflicts the migration
    // will reject, or reports ones it would not.
    const migration = readFileSync(
      fileURLToPath(
        new URL('../../server/db/migrations/0013_prevent_double_booking.sql', import.meta.url),
      ),
      'utf8',
    )
    for (const fragment of ['tsrange', "AT TIME ZONE 'UTC'", 'duration_minutes']) {
      expect(sql, `pre-flight is missing ${fragment}`).toContain(fragment)
      expect(migration, `0013 is missing ${fragment}`).toContain(fragment)
    }
    for (const status of ['scheduled', 'checked_in', 'in_progress']) {
      expect(sql, `pre-flight does not filter on ${status}`).toContain(status)
      expect(migration, `0013 does not filter on ${status}`).toContain(status)
    }
  })
})
