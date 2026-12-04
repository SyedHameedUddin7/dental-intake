import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      // Mirrors Nuxt's own aliases so tests import exactly what the app does,
      // rather than a relative path that could drift from the real wiring.
      '#shared': r('./shared'),
      '~~': r('.'),
      // The one Nuxt-module import the handlers make. Replaced with a stub
      // that only decides *who the caller is* — the role checks and SQL that
      // follow are the real thing. See tests/support/stubs/supabase-server.ts.
      '#supabase/server': r('./tests/support/stubs/supabase-server.ts'),
    },
  },
  test: {
    environment: 'node',
    // Must run before any handler is imported: server/db reads DATABASE_URL at
    // import time. Harmless for the unit tests, which touch no database.
    setupFiles: ['./tests/support/setup-server.ts'],
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    // Playwright specs live in tests/e2e and are driven by its own runner.
    exclude: ['tests/e2e/**', 'node_modules/**'],
    // Pinned so CI, a laptop in Boston and a laptop in Berlin agree.
    //
    // Note what this does NOT prove. Pinning the process to the practice's own
    // zone is what hid the timezone bug: every server-side getHours() and
    // new Date(y, m, d) agreed with the practice because the test process sat
    // in the same zone, while Vercel runs in UTC and reserves TZ. The rules
    // are asserted in the deployed zone by vitest.utc.config.ts, and `npm test`
    // runs both.
    env: { TZ: 'America/New_York' },
    // The integration suites share one database and TRUNCATE it in beforeAll,
    // so running two files at once lets one wipe the other's fixtures. The
    // whole suite is well under a second; sequential files are the cheap,
    // obviously-correct fix. (Per-file schemas would be the fast one, and are
    // not worth the machinery at this size.)
    fileParallelism: false,
    // The concurrency tests provoke real deadlocks and wait for Postgres to
    // detect them, repeatedly. The default 5s is not enough headroom on a
    // loaded CI runner.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      include: ['shared/**/*.ts', 'server/**/*.ts'],
      exclude: ['server/db/migrations/**', '**/*.d.ts'],
    },
  },
})
