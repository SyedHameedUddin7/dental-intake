import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  DEMO_DB_ACK_VALUE,
  DemoDbRefusal,
  describeTarget,
  resolveDemoDatabaseUrl,
} from '../../scripts/demo-db-guard.mjs'

const LOCAL = 'postgresql://postgres:postgres@127.0.0.1:55432/postgres'
const REMOTE = 'postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres'

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')

describe('demo seed database guard', () => {
  it('refuses when DEMO_DATABASE_URL is not set', () => {
    expect(() => resolveDemoDatabaseUrl({})).toThrow(DemoDbRefusal)
  })

  it('does not fall back to DATABASE_URL', () => {
    // The whole point. A shell holding production credentials must not be
    // enough to let the seed — or seed:clear — run.
    expect(() => resolveDemoDatabaseUrl({ DATABASE_URL: REMOTE })).toThrow(/DEMO_DATABASE_URL is not set/)
  })

  it('names DATABASE_URL in the refusal so the reason is obvious', () => {
    try {
      resolveDemoDatabaseUrl({})
      expect.unreachable('should have refused')
    } catch (e) {
      const msg = (e as Error).message
      expect(msg).toMatch(/does NOT\s+fall back to DATABASE_URL/)
      expect(msg).toContain('npm run test:db:up')
    }
  })

  it('allows a local throwaway without ceremony', () => {
    const t = resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: LOCAL })
    expect(t).toMatchObject({ url: LOCAL, host: '127.0.0.1', local: true })
  })

  it.each(['localhost', '127.0.0.1', '[::1]'])('treats %s as local', (host) => {
    const url = `postgresql://postgres:postgres@${host}:55432/postgres`
    expect(resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: url }).local).toBe(true)
  })

  it('refuses a remote host without an explicit acknowledgement', () => {
    expect(() => resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: REMOTE })).toThrow(/remote host/)
  })

  it('refuses when the demo URL is the app’s own URL, even though it is explicit', () => {
    expect(() =>
      resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: REMOTE, DATABASE_URL: REMOTE }),
    ).toThrow(/identical to DATABASE_URL/)
  })

  it('allows a remote host once acknowledged with the exact value', () => {
    const t = resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: REMOTE, DEMO_DB_ACK: DEMO_DB_ACK_VALUE })
    expect(t.local).toBe(false)
    expect(t.host).toBe('db.abcdefgh.supabase.co')
  })

  it('does not accept a near-miss acknowledgement', () => {
    // A vague truthy value must not unlock a destructive run.
    for (const ack of ['yes', 'true', '1', DEMO_DB_ACK_VALUE.toUpperCase()]) {
      expect(() => resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: REMOTE, DEMO_DB_ACK: ack })).toThrow(
        DemoDbRefusal,
      )
    }
  })

  it('refuses something that is not a URL at all', () => {
    expect(() => resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: 'postgres-ish' })).toThrow(/not a valid URL/)
  })

  it('never puts credentials in the message it prints', () => {
    const secret = 'sup3rs3cret'
    const url = `postgresql://admin:${secret}@db.abcdefgh.supabase.co:5432/postgres`

    const refusal = (() => {
      try {
        resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: url })
        return ''
      } catch (e) {
        return (e as Error).message
      }
    })()
    expect(refusal).not.toContain(secret)
    expect(refusal).not.toContain('admin')

    const line = describeTarget(resolveDemoDatabaseUrl({ DEMO_DATABASE_URL: url, DEMO_DB_ACK: DEMO_DB_ACK_VALUE }))
    expect(line).not.toContain(secret)
    expect(line).toContain('db.abcdefgh.supabase.co')
  })
})

describe('seed-demo.mjs wiring', () => {
  const seed = read('scripts/seed-demo.mjs')

  it('reads no connection string other than the guarded one', () => {
    // `process.env.DATABASE_URL` must not appear as a value the script could
    // connect with. It is named in the guard's prose, not in seed-demo.mjs.
    expect(seed).not.toMatch(/postgres\(\s*process\.env\./)
    expect(seed).not.toMatch(/process\.env\.DATABASE_URL/)
  })

  it('opens the connection only after resolving the target', () => {
    const resolved = seed.indexOf('resolveDemoDatabaseUrl(process.env)')
    const connected = seed.indexOf('sql = postgres(')
    expect(resolved).toBeGreaterThan(-1)
    expect(connected).toBeGreaterThan(resolved)
  })

  it('guards the clear path too, not just the seed path', () => {
    // clearSeed() issues the DELETEs, and it is called from main() after the
    // guard. If it ever moved above the guard this ordering check fails.
    const guard = seed.indexOf('resolveDemoDatabaseUrl(process.env)')
    const deletes = seed.indexOf('await clearSeed()')
    expect(guard, 'guard call missing entirely').toBeGreaterThan(-1)
    expect(deletes, 'clearSeed() call missing entirely').toBeGreaterThan(-1)
    expect(guard).toBeLessThan(deletes)
  })
})

describe('seeded AI summary metadata', () => {
  it('does not record the retired llama-3.3-70b-versatile model', () => {
    expect(read('scripts/seed-demo.mjs')).not.toContain('llama-3.3-70b-versatile')
  })

  it('mirrors the default in server/utils/groq.ts', () => {
    // The seed is .mjs and cannot import the .ts module, so the default is
    // duplicated. This fails the moment the two drift — which is the only
    // thing standing between a model bump and a stale id on the demo screen.
    const fromGroq = read('server/utils/groq.ts').match(
      /GROQ_MODEL\s*=\s*process\.env\.GROQ_MODEL\s*\|\|\s*'([^']+)'/,
    )
    const fromSeed = read('scripts/seed-demo.mjs').match(
      /SEED_SUMMARY_MODEL\s*=\s*process\.env\.GROQ_MODEL\s*\|\|\s*'([^']+)'/,
    )
    expect(fromGroq?.[1], 'GROQ_MODEL default not found in server/utils/groq.ts').toBeTruthy()
    expect(fromSeed?.[1], 'SEED_SUMMARY_MODEL default not found in scripts/seed-demo.mjs').toBeTruthy()
    expect(fromSeed![1]).toBe(fromGroq![1])
  })
})
