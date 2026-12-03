/**
 * Properties of the CI workflow that are easy to lose by accident.
 *
 * Specifically the smoke suite. It asserts that no server-side secret reaches
 * the browser in a production build, and it spent a while gated behind a
 * `smoke` label — which meant the check only ran when somebody remembered to
 * apply it, and showed as "Skipped" on every pull request otherwise.
 *
 * As with the migrate workflow, this asserts the file's shape rather than
 * running it; a workflow's real behaviour can only be observed on GitHub.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const yml = readFileSync(
  fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)),
  'utf8',
)

/** Comments stripped, so the prose explaining a rule cannot satisfy it. */
const code = yml
  .split('\n')
  .map((l) => (l.trimStart().startsWith('#') ? '' : l))
  .join('\n')

/** The block of one job, up to the next job at the same indent. */
const job = (name: string) => {
  const start = code.indexOf(`\n  ${name}:`)
  expect(start, `no ${name} job`).toBeGreaterThan(-1)
  const rest = code.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[a-z_]+:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

describe('CI workflow', () => {
  it('runs on pushes and pull requests', () => {
    expect(code).toMatch(/^[ ]{2}push:/m)
    expect(code).toMatch(/^[ ]{2}pull_request:/m)
  })

  it('has the three jobs', () => {
    for (const name of ['build', 'integration', 'smoke']) {
      expect(code).toMatch(new RegExp(`^ {2}${name}:`, 'm'))
    }
  })

  it.each(['build', 'integration'])('runs the %s job unconditionally', (name) => {
    expect(job(name)).not.toMatch(/^[ ]{4}if:/m)
  })

  it('does not gate the smoke suite behind a label', () => {
    // The secret-leak check should not depend on someone remembering to
    // label the PR, and a permanently "Skipped" check teaches people to
    // ignore it.
    const smoke = job('smoke')
    expect(smoke).not.toMatch(/labels/)
    expect(smoke).not.toMatch(/contains\(/)
  })

  it('runs the smoke suite on every push and pull request', () => {
    const condition = job('smoke').match(/^[ ]{4}if:[\s>|-]*([\s\S]*?)\n[ ]{4}[a-z]/m)?.[1]?.trim()
    expect(condition).toBeTruthy()
    // True for any event that is not a manual dispatch.
    expect(condition).toContain("github.event_name != 'workflow_dispatch'")
  })

  it('consults the run_smoke input it declares', () => {
    // It was declared and never read, so unticking the box ran the suite
    // anyway — a control that silently does nothing is worse than none.
    const declared = /^[ ]{6}run_smoke:/m.test(code)
    expect(declared, 'run_smoke input is not declared').toBe(true)
    expect(job('smoke')).toMatch(/inputs\.run_smoke/)
  })

  it('gives the smoke suite a disposable database and no real secrets', () => {
    const smoke = job('smoke')
    expect(smoke).toMatch(/TEST_DATABASE_URL: postgresql:\/\/postgres:postgres@127\.0\.0\.1/)
    expect(smoke).not.toMatch(/secrets\./)
  })

  it('never passes repository secrets to any job', () => {
    // Nothing in CI should need them: the build reads config at runtime, and
    // the tests run against a local Postgres.
    expect(code).not.toMatch(/\$\{\{\s*secrets\./)
  })
})
