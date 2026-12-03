/**
 * Boots the PRODUCTION build and checks what it actually serves.
 *
 * Opt-in (`npm run test:smoke`), because it needs `.output` to exist and takes
 * seconds rather than milliseconds. It earns that cost with one assertion the
 * other suites cannot make: that no secret reaches the browser.
 *
 * That is not theoretical in a Nuxt app. `runtimeConfig.public` is serialised
 * into the HTML payload, `NUXT_*` env vars are mapped into runtime config
 * automatically, and a `useRuntimeConfig().someKey` read inside a component
 * rather than a server route will quietly ship the value to every visitor. The
 * failure is silent and total — which is exactly the kind that belongs in a
 * test rather than a review checklist.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { assertDisposable } from '../support/db-guard'

const PORT = Number(process.env.SMOKE_PORT ?? 3123)
const BASE = `http://127.0.0.1:${PORT}`
const ENTRY = '.output/server/index.mjs'

// Distinctive values planted in the server's environment. If any of them turns
// up in something the browser is sent, a secret is leaking — and because these
// are fakes, the test can assert on the exact string without ever putting a
// real credential in the repo.
/**
 * The publishable key. Not a secret — the browser needs it — so this is the
 * control: it MUST appear in the payload. If it stopped appearing, the leak
 * assertions below would be inspecting an empty payload and passing for the
 * wrong reason.
 */
const PUBLISHABLE_CANARY = 'sb_publishable_CANARY_this_one_is_meant_to_be_public'

const CANARIES = {
  SUPABASE_SECRET_KEY: 'sb_secret_CANARY_must_never_reach_the_browser',
  SUPABASE_SERVICE_KEY: 'sb_service_CANARY_must_never_reach_the_browser',
  GROQ_API_KEY: 'gsk_CANARY_must_never_reach_the_browser',
  DEEPGRAM_API_KEY: 'dg_CANARY_must_never_reach_the_browser',
}

let server: ChildProcess | undefined

async function waitForServer(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/login`, { redirect: 'manual' })
      if (res.status > 0) return
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`server did not start on ${BASE}`)
}

beforeAll(async () => {
  if (!existsSync(ENTRY)) {
    throw new Error(`${ENTRY} is missing — run \`npm run build\` first.`)
  }

  // The database is the disposable one, never the app's. This suite only reads
  // public pages, but the guard is not conditional on good intentions.
  const dbUrl = assertDisposable(process.env.TEST_DATABASE_URL)

  server = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      ...CANARIES,
      DATABASE_URL: dbUrl,
      NITRO_PORT: String(PORT),
      PORT: String(PORT),
      // NUXT_PUBLIC_*, not SUPABASE_URL/SUPABASE_KEY. The Supabase module
      // reads those two at BUILD time into runtimeConfig.public, so setting
      // them when spawning an already-built server does nothing. Because the
      // values live under runtimeConfig.public, Nitro overrides them at
      // runtime from NUXT_PUBLIC_* instead — which is what makes this suite
      // independent of whether a .env happened to exist at build time.
      //
      // That distinction is not academic: locally the build picks up .env and
      // the real publishable key is baked in, so the canary below never
      // applied and the assertion was passing for the wrong reason. In CI,
      // where there is no .env, it would have failed outright.
      NUXT_PUBLIC_SUPABASE_URL: 'https://canary.supabase.co',
      NUXT_PUBLIC_SUPABASE_KEY: PUBLISHABLE_CANARY,
    },
    stdio: 'pipe',
  })
  server.stderr?.on('data', (d) => process.stderr.write(`[server] ${d}`))

  await waitForServer()
}, 90_000)

afterAll(() => {
  server?.kill('SIGTERM')
})

/** Everything the browser is sent for a page: the HTML and every script it pulls in. */
async function fetchPageAndAssets(path: string) {
  const res = await fetch(`${BASE}${path}`, { redirect: 'manual' })
  const html = await res.text()
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]!)
  const assets = await Promise.all(
    srcs.filter((s) => s.startsWith('/')).map(async (s) => {
      try { return await (await fetch(`${BASE}${s}`)).text() } catch { return '' }
    }),
  )
  return { status: res.status, html, payload: [html, ...assets].join('\n') }
}

describe('the built server does not leak secrets', () => {
  it.each(Object.entries(CANARIES))('never serves %s to the browser', async (name, value) => {
    for (const path of ['/login', '/', '/confirm']) {
      const { payload } = await fetchPageAndAssets(path)
      // Asserting on the planted value, not on the variable name: the name may
      // legitimately appear in an error message, the value never may.
      expect(payload, `${name} appeared in the response for ${path}`).not.toContain(value)
    }
  })

  it('never serves the database connection string', async () => {
    const { payload } = await fetchPageAndAssets('/login')
    expect(payload).not.toContain('postgresql://')
    expect(payload).not.toContain('postgres://')
  })

  it('does not ship a service-role token under any name', async () => {
    const { payload } = await fetchPageAndAssets('/login')
    // A legacy service-role JWT identifies itself in its payload. Checked by
    // role name rather than by key prefix: `sb_secret_` appears in
    // supabase-js's own key-format detection, so matching on it would fail on
    // library source rather than on a leak.
    expect(payload).not.toContain('"role":"service_role"')
    expect(payload).not.toContain('service_role')
  })

  it('DOES serialise public runtime config — so the tests above are meaningful', async () => {
    // The mirror of the leak tests, and the reason they can be trusted. Nuxt
    // serialises runtimeConfig.public into the HTML payload, and the browser
    // needs the publishable key to work at all. If this failed, nothing was
    // being serialised and every assertion above would be passing by looking
    // at an empty payload.
    const { payload } = await fetchPageAndAssets('/login')
    expect(payload).toContain(PUBLISHABLE_CANARY)
    expect(payload).toContain('canary.supabase.co')
  })
})

describe('public routes respond', () => {
  it('serves the login page', async () => {
    const { status, html } = await fetchPageAndAssets('/login')
    expect(status).toBe(200)
    expect(html).toMatch(/<html/i)
  })

  it('does not serve an authed page to an anonymous visitor', async () => {
    // Either a redirect or a rendered login screen is acceptable; what must
    // not happen is the board rendering real content.
    const { html } = await fetchPageAndAssets('/')
    expect(html).not.toMatch(/Checked in|In progress/i)
  })

  it('refuses an API call with no session', async () => {
    const res = await fetch(`${BASE}/api/patients`)
    expect(res.status).toBe(401)
  })

  it.each([
    '/api/patients', '/api/visits', '/api/audit', '/api/staff',
    '/api/recalls', '/api/providers', '/api/provider-hours', '/api/appointments',
  ])('refuses %s with no session', async (route) => {
    expect((await fetch(`${BASE}${route}`)).status).toBe(401)
  })

  it('does not leak a stack trace for an unknown page', async () => {
    // Not asserted as a 404: the Supabase auth middleware redirects an
    // anonymous visitor to /login before any route match, so an unknown path
    // and a real one look identical from outside. That is the better
    // behaviour — it tells an anonymous caller nothing about which routes
    // exist — and the deployed app does the same (302).
    const res = await fetch(`${BASE}/definitely-not-a-route`, { redirect: 'manual' })
    expect(res.status).not.toBe(500)
    const body = await res.text()
    // A stack trace in a production response describes the filesystem and the
    // dependency tree to anyone who asks.
    expect(body).not.toContain('node_modules')
    expect(body).not.toMatch(/at \w+ \(.*:\d+:\d+\)/)
  })
})
