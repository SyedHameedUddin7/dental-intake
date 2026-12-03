#!/usr/bin/env node
/**
 * Runs a command with TEST_DATABASE_URL pointing at the disposable container,
 * starting it first if it is not already up.
 *
 * It exists so `npm run test:integration` is one command rather than a
 * remembered two-step, and so the URL is never typed by hand — a typo there is
 * how a test run ends up somewhere it should not be.
 *
 * DATABASE_URL is stripped from the child's environment deliberately: a
 * developer with the real one exported should still not be able to reach it
 * from a test process. tests/support/setup-server.ts sets it from
 * TEST_DATABASE_URL instead.
 */
import { spawn, spawnSync } from 'node:child_process'
import { TEST_DATABASE_URL } from './test-db.mjs'

const argv = process.argv.slice(2)
if (!argv.length) {
  console.error('usage: with-test-db.mjs <command> [args...]')
  process.exit(1)
}

const running = spawnSync('docker', [
  'ps', '--filter', 'name=^/dental-intake-testdb$', '--format', '{{.State}}',
], { encoding: 'utf8' }).stdout?.trim()

if (running !== 'running') {
  const up = spawnSync(process.execPath, ['scripts/test-db.mjs', 'up'], { stdio: 'inherit' })
  if (up.status !== 0) process.exit(up.status ?? 1)
}

const env = { ...process.env, TEST_DATABASE_URL }
delete env.DATABASE_URL

const child = spawn('npx', argv, { stdio: 'inherit', env })
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0))
