import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/**
 * The same suite machinery, run in UTC.
 *
 * vitest.config.ts pins TZ to America/New_York so the booking rules are
 * asserted against the practice's own clock. That is the right default — and
 * it is also precisely why a whole class of bug went unnoticed: every
 * server-side `getHours()` and `new Date(y, m, d)` agreed with the practice
 * because the test process happened to sit in the same zone. Vercel does not.
 * It runs in UTC and reserves the TZ variable, so the behaviour under test was
 * never the behaviour that shipped.
 *
 * Tests here run with TZ=UTC, which is the deployed configuration. They are
 * kept in their own directory rather than mixed into tests/unit so the pinned
 * suite stays exactly as it was.
 */
export default defineConfig({
  resolve: {
    alias: {
      '#shared': r('./shared'),
      '~~': r('.'),
      '#supabase/server': r('./tests/support/stubs/supabase-server.ts'),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./tests/support/setup-server.ts'],
    include: ['tests/utc/**/*.test.ts'],
    exclude: ['node_modules/**'],
    // The deployed configuration, and the whole point of this config.
    env: { TZ: 'UTC' },
    fileParallelism: false,
  },
})
