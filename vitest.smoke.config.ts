import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/**
 * Separate config because the smoke suite boots the real production build and
 * talks to it over HTTP. It needs none of the aliases or setup the other
 * suites do — the point is to exercise what is actually served — and it must
 * not be swept up by `npm test`, which has to stay fast and Docker-free.
 */
export default defineConfig({
  resolve: { alias: { '#shared': r('./shared'), '~~': r('.') } },
  test: {
    environment: 'node',
    include: ['tests/smoke/**/*.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 90_000,
    fileParallelism: false,
  },
})
