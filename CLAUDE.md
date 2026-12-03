# CLAUDE.md

Dental front-office app on Nuxt 4 (Vue 3 + Nitro), Supabase (Postgres/Auth/Realtime/Storage),
Drizzle ORM, and Zod. `README.md` covers features, roles, setup, and env vars — read it first for
product context. This file covers the conventions that aren't obvious from the code.

## Commands

```bash
npm ci                      # install — not `npm install`, see below
npm run dev                 # dev server on :3000
npm run typecheck           # vue-tsc; CI runs this, the build does not
npm run build               # production build
npm test                    # unit tests — pure functions, no DB, no Docker
npm run test:all            # unit + integration (starts the test DB if needed)
npm run test:db:up          # disposable Postgres on :55432
npm run seed                # demo data: 12 patients, 14 visits, every screen state
npm run seed:clear          # remove it again
npx drizzle-kit generate    # generate a migration from server/db/schema.ts
npx drizzle-kit migrate     # apply pending migrations
```

There is no lint script — don't reference one. **`npm run build` does not typecheck**:
`typescript.typeCheck` is unset, so a build passing says nothing about types. `npm run typecheck`
is the separate gate, and CI runs both. The tree is currently clean, so any error it reports is
one you introduced.

The script uses `vue-tsc --build`, and `--build` is load-bearing: the root `tsconfig.json` is
`"files": []` plus project references, so plain `-p tsconfig.json` checks nothing and exits 0.
It then runs a second pass over `tsconfig.tests.json`, because Nuxt's generated projects include
only `tests/nuxt/**` — without that pass nothing under `tests/` is type-checked at all.

Two typing quirks you will hit:

- Drizzle's `.returning()` is typed as an array, so `const [row] = await db.insert(...)` is
  `T | undefined`. Guard it with a 500 rather than asserting — a silent empty return otherwise
  surfaces as "cannot read property 'id' of undefined".
- `$fetch('/api/thing')` sometimes overflows TypeScript's recursion limit resolving the response
  from the generated route map (TS2321, "excessive stack depth"). Pass the type explicitly —
  `$fetch<Thing[]>('/api/thing')` — which is what the calls in `useProfile.ts` and `schedule.vue`
  do and why.
- **Drizzle wraps driver errors.** A failed query throws a `DrizzleQueryError` with the real
  `PostgresError` on `.cause`, so `(e as { code?: string }).code` is always `undefined`. Use
  `pgErrorCode(e)` from [pgError.ts](server/utils/pgError.ts), which walks the cause chain. The
  double-booking catch in `appointments.post.ts` was dead code for exactly this reason until an
  integration test raced two real bookings and got a 500.

Install with `npm ci`. `unctx` declares `oxc-parser` as an *optional* peer, and npm 11 and npm 10
build different trees from it; `npm install` on npm 11 strips the nested copy npm 10 needs, and CI
then fails on `npm ci`. Use `npm install` only to change a dependency deliberately, and read the
lock diff when you do.

## Two database paths — this shapes everything

1. **Server API** talks to Postgres via `DATABASE_URL` with a privileged role that **bypasses RLS**.
   RBAC here is enforced *in application code*, per handler. This is the only path that writes.
2. **Browser** uses the Supabase anon key (Realtime subscriptions, auth). RLS policies
   (migrations `0002`, `0007`) are defense-in-depth for this key, and they fail closed.

So an RLS policy is never sufficient protection for an endpoint, and a missing role check in a
handler is a real hole. Keep the two in sync: handler `CAN_*` lists mirror the policy for the same
table (see the comments on `CAN_UPDATE` in [visits/[id].patch.ts](server/api/visits/[id].patch.ts)).

`SUPABASE_SECRET_KEY` is server-only (`getSupabaseAdmin()`) — user creation, storage uploads, and
signed URLs. It must never reach the browser.

## Every API handler repeats the same gate

Copy the preamble from an existing handler, e.g. [intake.post.ts](server/api/intake.post.ts):

```ts
const CAN_CREATE = ['admin', 'front_desk']          // who may do this

const claims = await serverSupabaseUser(event)
const userId = claims?.sub
if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

// Server is the source of truth for role — never trust the client.
const [profile] = await db.select({ role: profiles.role }).from(profiles)
  .where(eq(profiles.id, userId)).limit(1)
if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
if (!CAN_CREATE.includes(profile.role)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
```

Then: validate input with a Zod schema from `shared/schemas` (`safeParse`, 400 on failure), do the
work, and `logAudit(...)` every write and every patient-record view. `logAudit` is best-effort —
it swallows its own errors so it can't break the request.

404 on a missing profile is load-bearing: `useProfile` treats 404 as "authenticated but
unprovisioned" and surfaces that in the UI, while any other status is a transient failure.

## Tests

Unit tests are pure functions, no I/O. Integration tests run the real handlers against a real
Postgres from `scripts/test-db.mjs`, which applies the real migration history on top of
`tests/support/bootstrap-supabase.sql` (stand-ins for the Supabase-managed objects a vanilla
Postgres lacks). Only `#supabase/server` is stubbed — it decides *who the caller is*; every role
check and query after that is the shipping code.

Three rules that are not negotiable:

- **Tests never reach the app's database.** They `TRUNCATE`. `tests/support/db-guard.ts` refuses
  any non-local or managed-looking URL, and `scripts/with-test-db.mjs` strips `DATABASE_URL`
  from the child environment. Don't add a path around either.
- **Fixtures are synthetic.** No real patient data in tests or demo data, ever.
- **A new API route needs a row in the RBAC matrix** in `tests/integration/rbac.test.ts`. It
  counts the files under `server/api` and fails if one has no row, which is deliberate — it
  forces the route's authorisation to be stated somewhere a reviewer will read.

When a test asserts that a safeguard works, check it fails without the safeguard. The
double-booking and tie-break tests were both verified that way; a green test that would also
be green with the feature removed is proving nothing.

Deadlocks are provoked on purpose by the concurrency tests, so the test database sets
`deadlock_timeout = '50ms'` — it changes detection latency, never the outcome.

## Shared Zod schemas

Validation lives once in `shared/schemas/*.ts` and is imported by both sides as
`#shared/schemas/intake` (never a relative path). Domain constants live there too
(`RECALL_MONTHS`, `CONSENT_TEMPLATES`, `INS_STATUS` shapes) — put new ones there rather than
inlining them in a page or handler.

## Page RBAC

`definePageMeta({ roles: ['admin', 'front_desk'] })` is read by
[rbac.global.ts](app/middleware/rbac.global.ts), which bounces unauthorized users to `/`. Pages with
no `roles` are public. A new role-gated page needs three things: the `definePageMeta` roles, the
matching handler-side checks, and a nav entry in [layouts/default.vue](app/layouts/default.vue)
(the nav is built from role computeds, so an unlisted page is simply unreachable).

## Data fetching in pages

Authed endpoints need the session cookie forwarded or they 401 during SSR:

```ts
const { data } = await useFetch<T>('/api/thing', { headers: useRequestHeaders(['cookie']) })
```

Without it the page renders empty on first paint. Reactive `query` refs make `useFetch` re-run
automatically (see `selectedDate` in [board.vue](app/pages/board.vue)). Realtime pages subscribe to
a `postgres_changes` channel on `visits` and just call `refresh()`; always `removeChannel` on
unmount.

## Date handling — two separate traps

- **Raw `sql` fragments:** a bare `Date` interpolated into `` sql`...` `` has no column type mapper
  attached, so postgres.js throws. Always pass `.toISOString()`
  ([recalls.get.ts](server/api/recalls.get.ts)).
- **Day-scoped UI:** build `YYYY-MM-DD` from local getters, not `toISOString()`, which shifts the
  day by timezone (`toDateStr` in [board.vue](app/pages/board.vue)).

Timestamps go out over the wire as ISO strings; the shared types declare them as `string`.

## Migrations

Schema changes start in [server/db/schema.ts](server/db/schema.ts) → `npx drizzle-kit generate`.
Anything Drizzle can't express (RLS policies, triggers, the Realtime publication) is a hand-written
custom migration; follow the existing ones. **A new table needs its own `ENABLE ROW LEVEL SECURITY`
+ policies migration** — RLS-off tables are wide open to the anon key. Use the
`public.current_user_role()` SECURITY DEFINER helper in policies to avoid recursion on `profiles`.
Realtime on `visits` depends on `REPLICA IDENTITY FULL` and the `supabase_realtime` publication
(`0003`); a new realtime table needs the same.

Index expressions must be **IMMUTABLE**, and `timestamptz + interval` is only STABLE — it consults
the session TimeZone for DST. `0013` normalises with `AT TIME ZONE 'UTC'` to get a plain
`timestamp`, whose `+ interval` is immutable. Run a new migration against `npm run test:db:up`
before committing it; `0013` was unapplicable as first written and the container is what caught it.

`0013` and `0014` are **not applied to production**. An exclusion constraint cannot be created over
rows that already conflict — see Planning.md for the pre-flight query.

## UI conventions

Nuxt UI v4 on Tailwind v4. Use semantic tokens (`text-highlighted`, `bg-muted`, `border-default`,
`text-primary`) rather than raw palette colors, and Nuxt UI `color` props (`'info' | 'warning' |
'success' | 'error' | 'neutral'`) for badges and buttons.

Icons are `i-lucide-*`. `nuxt.config.ts` sets `icon.clientBundle.scan`, which bundles only the icons
it finds as **literal strings in source** — an icon name built dynamically at runtime renders blank
in SSR and breaks on a `.output`-only deploy. Keep names literal (a `Record<>` of literals is fine).

## Calling the paid APIs

Deepgram and Groq cost money per call and are the slowest things the server does, so every
handler that calls them must: validate the input *before* spending anything (`/api/voice` checks
size and format first), take a per-user allowance from [rateLimit.ts](server/utils/rateLimit.ts)
*after* the role check, wrap the call in `withTimeout`, and classify the failure with
`classifyUpstreamError` rather than collapsing it into a bare 502. A retired model must read as
"not configured correctly" with the actionable detail in the **log**, not in the browser.

Groq retires hosted models regularly. A retired model is a 404 at call time — check
`https://console.groq.com/docs/models` before changing `GROQ_MODEL`.

Partial success is a real state and must be named, not implied. `/api/voice` returns a `status`
of `ok` / `no_speech` / `extraction_failed`, because empty fields previously meant both "the
patient mentioned nothing" and "extraction broke", and those call for different actions.

Anywhere model output is displayed, label it unverified and say it does not replace the
clinician's own assessment.

## PHI handling

This app holds PHI, so: insurance cards live in a **private** bucket and are exposed only via
short-lived signed URLs; consent records **snapshot the wording + version** signed, so bumping a
template in `CONSENT_TEMPLATES` never invalidates past signatures; and the audit trail is the
accountability record — don't add a patient-data read or write path without a `logAudit` call.
