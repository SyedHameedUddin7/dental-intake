# Dental Intake & Practice Management

A HIPAA-aware dental front-office app: patient intake, a live status board, longitudinal
patient records, scheduling, consent e-signatures, insurance capture, and an audit trail —
built on Nuxt 4, Supabase, and Drizzle.

## Features

- **Patient intake** — onboarding form with Zod validation (client + server), returning-patient
  recognition (match on name + DOB, prefill last history), and an optional preferred dentist.
- **Voice intake** — record the patient; Deepgram transcribes and the fields are pre-filled for review.
- **AI medical summary** — Groq produces a structured clinical summary with dental-relevant risk
  flags, generated from the intake panel or from any visit on the patient's timeline.
- **Live status board** — Supabase Realtime board (expected / checked-in / in-progress / done), scoped
  per day and able to look ahead, so one page covers both walk-ins and who is still expected. Expected
  patients can be checked in from the board. Per-dentist filtering throughout (a dentist sees their
  patients + the unassigned pool).
- **Scheduling** — book future appointments with an appointment length, a live day view, and
  one-click check-in that moves a booking straight onto the board. Bookings are refused when they
  fall outside the chosen dentist's working hours or would double-book them; both the clash and the
  hours are named so the front desk can pick another slot. An unassigned booking goes to the pool
  and never clashes.
- **Per-dentist working hours** — admins set each dentist's week: which days they work and the
  window on each, so someone who works mornings only or is away on Thursdays cannot be booked then.
  A dentist with no hours set falls back to the practice-wide window, so the feature is opt-in.
- **Recalls** — patients overdue for a follow-up (last visit > 6 months, no upcoming appointment),
  with a one-click "Book" that deep-links into scheduling.
- **Patient records** — a searchable directory and a per-patient timeline of every visit with its
  captured history, AI summary, and the assigned dentist.
- **Chart notes** — dentists record a diagnosis + notes per visit.
- **Consent forms / e-signature** — HIPAA, treatment, and financial-responsibility forms signed on a
  canvas signature pad; each record snapshots the exact wording + version signed.
- **Insurance** — capture provider, member ID, a scanned card (private storage + signed URLs), and a
  verification status (unverified / pending / verified / expired).
- **Staff management** — admins create and remove logins in-app (Supabase Admin API, server-side).
- **Audit trail** — who viewed or changed patient records, viewable by admins.

## Roles

Three roles, enforced by route middleware and in every API handler:

| Capability | Admin | Front desk | Dentist |
| --- | :---: | :---: | :---: |
| New intake | ✅ | ✅ | — |
| Status board | ✅ whole floor | ✅ whole floor | ✅ own + pool |
| Schedule / book | ✅ | ✅ | view own + pool |
| Recalls | ✅ | ✅ | — |
| Patient records / timeline | ✅ | ✅ | ✅ |
| Chart notes (write) | ✅ | — | ✅ |
| Insurance + verification | ✅ | ✅ | view |
| Consent forms (collect) | ✅ | ✅ | view |
| AI summary | ✅ | — | ✅ |
| Staff management | ✅ | — | — |
| Working hours | ✅ set | view | view |
| Audit log | ✅ | — | — |

## Tech stack

- **Nuxt 4** (Vue 3, Nitro) + **Nuxt UI v4** (Tailwind v4)
- **Supabase** — Postgres, Auth, Realtime, Storage
- **Drizzle ORM** + drizzle-kit migrations
- **Zod** — shared validation (`shared/schemas`, used by client and server)
- **Groq** (LLM summary) · **Deepgram** (speech-to-text)

## Setup

**Prerequisites:** Node 20+, a Supabase project.

1. Install dependencies:

   ```bash
   npm ci
   ```

   `npm ci`, not `npm install` — `unctx` declares `oxc-parser` as an *optional* peer, and npm 11
   and npm 10 resolve that differently. `npm install` on npm 11 drops the nested copy npm 10 needs
   and the lock stops working on CI. Use `npm install` only when you mean to change a dependency,
   and check the lock diff when you do.

2. Create `.env` from the example and fill it in:

   ```bash
   cp .env.example .env
   ```

   | Variable | Purpose |
   | --- | --- |
   | `DATABASE_URL` | Postgres connection (server/API + migrations) |
   | `SUPABASE_URL` | Supabase project URL |
   | `SUPABASE_KEY` | Publishable (anon) key — browser client + server auth |
   | `SUPABASE_SECRET_KEY` | Secret key — server-only: staff logins, storage buckets, signed URLs |
   | `GROQ_API_KEY` | AI summary (optional `GROQ_MODEL`) |
   | `DEEPGRAM_API_KEY` | Voice transcription (optional `DEEPGRAM_MODEL`) |

3. Apply database migrations:

   ```bash
   npx drizzle-kit migrate
   ```

   Realtime for the board requires the `visits` table to be in the `supabase_realtime`
   publication with `REPLICA IDENTITY FULL` (migration `0003`).

4. Run the dev server on `http://localhost:3000`:

   ```bash
   npm run dev
   ```

Create the first admin user in Supabase Auth, then give it a profile — sign-up does not create one,
so that a login can never grant itself staff access:

```sql
insert into public.profiles (id, role, full_name)
select id, 'admin', email from auth.users where email = 'you@clinic.test';
```

After that, admins create all other staff from **Admin → Staff** in the app, which provisions the
profile for them. Public sign-ups should stay disabled (Supabase → Authentication → Sign In /
Providers → *Allow new users to sign up*).

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run typecheck` | `vue-tsc` over the app, server, shared **and test** code |
| `npm test` | Unit tests — pure functions, no database, no Docker |
| `npm run test:all` | Unit + integration (starts the test database if needed) |
| `npm run test:integration` | Integration tests only |
| `npm run test:coverage` | Everything, with a V8 coverage report |
| `psql "$DATABASE_URL" -f scripts/check-double-bookings.sql` | Read-only pre-flight check before applying migration `0013` |
| `npm run test:smoke` | Boots the production build and checks nothing secret is served (needs `npm run build` first) |
| `npm run test:db:up` / `:down` | Start / remove the disposable Postgres for tests. `up` is idempotent |
| `npm run test:db:status` | Show which migrations the disposable database has applied |
| `npm run test:db:reset` | Destroy and recreate the disposable database |
| `npm run build` | Production build |
| `npm run preview` | Preview the production build |
| `npm run seed:local` | Disposable Postgres + migrations + synthetic staff + demo data, in one idempotent command |
| `npm run seed` | Load demo data — 12 patients and 14 visits covering every screen state. Requires `DEMO_DATABASE_URL` |
| `npm run seed:clear` | Remove the demo data again. Also requires `DEMO_DATABASE_URL` |
| `npx drizzle-kit generate` | Generate a migration from schema changes |
| `npx drizzle-kit migrate` | Apply pending migrations |

**The seed reads `DEMO_DATABASE_URL` and never falls back to `DATABASE_URL`.** `seed:clear`
deletes twelve patients and everything attached to them, and this project points production, local
development and the demo at one Supabase database — so a muscle-memory `npm run seed:clear` in a
shell holding production credentials was one keystroke from destroying live data. There is now no
such path: both seed and clear refuse without an explicitly configured demo database, and any
non-local host needs an acknowledgement on top of that. `npm run seed:local` does the safe thing
in one command. See [DEMO.md](DEMO.md) for the details.

The seed matches patients on exact first name + last name + date of birth, so it can only ever
touch its own records, and re-running it replaces the demo data rather than duplicating it.

It also gives the two demo dentists different working weeks — one full-time Monday to Friday with
a short Friday, one part-time including a Saturday — so the per-dentist scheduling rules are
visible without an admin configuring anything first. That part is deliberately asymmetric with
the rest of the seed: working hours hang off a **real staff profile**, which the seed does not
own, so they are written only for a dentist who has none, and `seed:clear` leaves them alone. A
re-seed will not overwrite a week an admin set on purpose.

## Deploy

Hosted on **Vercel**. Nitro detects Vercel and picks its own preset, so there is no
`vercel.json` and no build configuration to keep in step.

1. Import the repo in Vercel. It detects Nuxt; leave the build settings alone.
2. Set the environment variables from the table above. `DATABASE_URL` must use the
   **transaction-mode pooler on port 6543** — Vercel runs the server as functions, and
   session mode (5432) gives every instance its own Postgres backend until the
   connection limit is reached. `server/db/index.ts` sets `prepare: false`, which
   transaction mode requires, and `max: 1`: each warm function instance has its own
   module scope and so its own pool, so a default pool size multiplies by the number
   of live instances and exhausts the pooler under load.
3. Add `DATABASE_URL` as a GitHub Actions secret on a `production` environment, so the
   migrate workflow can reach the database.

Two workflows back this:

| Workflow | Runs | Does |
| --- | --- | --- |
| `ci.yml` (Build) | every push and PR | `npm run typecheck`, `npm test`, `npm run build`, then checks that `schema.ts` has no changes missing a migration |
| `ci.yml` (Integration tests) | every push and PR | Applies the full migration history to a `postgres:16` service container, then runs the integration suite against it |
| `migrate.yml` | pushes to `master` touching the schema or migrations | `drizzle-kit migrate` against production |

CI needs no secrets: the server reads `DATABASE_URL` and the Supabase keys at runtime,
not at build time, so a build never touches the database. Only the migrate workflow
holds credentials, which is also why Vercel is never given them — a preview deploy
cannot migrate production.

Migrations and the Vercel deploy are triggered by the same push and do not wait for
each other. For a migration that adds something the new code needs immediately, run
the **Migrate** workflow manually first (it has `workflow_dispatch`), then push.

**Free-tier Supabase pauses after about a week of inactivity**, which takes the deployed
app down with it until you restore it from the dashboard. Worth knowing before sharing a link.
## Architecture

Two paths reach Postgres, and the difference between them shapes every security decision in
the codebase.

```mermaid
flowchart TB
    subgraph browser["Browser"]
        pages["Pages<br/>board · schedule · patients<br/>intake · recalls · admin · audit"]
        mw["rbac.global.ts<br/><i>definePageMeta roles</i>"]
        pages --- mw
    end

    subgraph nuxt["Nuxt 4 server (Nitro)"]
        api["server/api/**<br/><b>auth → profile → role gate</b><br/>per handler"]
        zod["shared/schemas/**<br/><i>Zod · imported by both sides</i>"]
        audit["logAudit<br/><i>every write, every PHI read</i>"]
        rl["rateLimit · aiError<br/><i>paid-call guards</i>"]
        api --- zod
        api --- audit
        api --- rl
    end

    subgraph supabase["Supabase"]
        pg[("Postgres<br/>Drizzle schema + migrations")]
        auth["Auth"]
        storage["Storage<br/><i>private bucket</i>"]
        rt["Realtime"]
    end

    subgraph ai["External AI"]
        dg["Deepgram<br/><i>transcription</i>"]
        groq["Groq<br/><i>structuring + summaries</i>"]
    end

    pages -->|"$fetch / useFetch<br/>session cookie"| api
    pages -.->|"anon key<br/><b>RLS enforced</b>"| rt
    pages -.->|"anon key"| auth
    rt -.-> pg

    api -->|"DATABASE_URL<br/><b>privileged — bypasses RLS</b>"| pg
    api -->|"SUPABASE_SECRET_KEY<br/><i>server only</i>"| storage
    api --> auth
    api --> dg
    api --> groq

    classDef danger stroke:#d33,stroke-width:2px
    class api,pg danger
```

**Read the two arrows into Postgres as different things.** The browser's path is covered by RLS
policies that fail closed. The server's path is not: it connects with a role that bypasses RLS
entirely, so the role check written in each handler *is* the protection. An RLS policy is never
sufficient to protect an endpoint, and a handler missing its gate is a real hole — which is why
the RBAC test suite asserts the matrix for all 26 routes and fails if a route exists without one.

`SUPABASE_SECRET_KEY` is server-only. It can create users and bypasses RLS, so it must never
reach the browser.

## Project structure

```
app/
  pages/            board, schedule, patients, recalls, intake, admin, audit, login
  components/       SignaturePad
  layouts/          default (role-aware nav)
  middleware/       rbac.global.ts
  composables/      useProfile
server/
  api/              REST endpoints (auth + role checks per handler)
  db/               Drizzle schema + migrations
  utils/            groq, deepgram, storage, supabaseAdmin, audit,
                    rateLimit, aiError, pgError
shared/
  schemas/          Zod schemas + types shared by client and server
  dates.ts          local-date helpers (the toISOString timezone trap)
tests/
  unit/             pure functions — no database
  integration/      real handlers against a real Postgres
  support/          test database, fixtures, the h3 harness, the safety guard
scripts/
  test-db.mjs       disposable Postgres for tests
  with-test-db.mjs  runs a command with TEST_DATABASE_URL set
```

## Demo

[`DEMO.md`](DEMO.md) is a fixed route through every feature in an order that tells a story:
the board and its realtime updates, typed and spoken intake, the AI summary and how it is
labelled, a booking conflict refused and a back-to-back booking accepted, per-dentist hours,
insurance and consent, recalls and the patient deliberately excluded from them, and the audit
trail showing all three roles. It needs the demo data — `npm run seed:local` for a throwaway
database, or see [DEMO.md](DEMO.md) for how to confirm the data is already there without reseeding.
Every name in it is synthetic.

## Testing

```bash
npm test             # unit only — fast, no Docker needed
npm run test:all     # unit + integration (starts the test database for you)
```

323 tests. The split matters:

**Unit tests** cover the decisions — booking rules, Zod schemas, date handling, recall
eligibility, rate limiting, error classification — as pure functions with no I/O. They run
in under half a second and need nothing installed.

**Integration tests** cover the wiring, where the decisions are actually reached. Every one
of the 26 API routes is exercised through a real h3 request against a real Postgres that has
run the real migration history, RLS policies and exclusion constraint included. Only the
Supabase *auth* boundary is stubbed — it decides who the caller is, and every role check and
every query after that is the shipping code. A hand-maintained copy of the schema would drift
and quietly stop proving anything.

The RBAC suite asserts the full matrix per route: 401 with no session, 404 for an
authenticated user with no profile, 403 for each role that must be refused, and not-refused
for each role that must be allowed. It also counts the files under `server/api` and fails if a
route exists without a row in the matrix, so a new handler cannot ship without its gate being
stated.

### The smoke suite

`npm run test:smoke` builds nothing itself — run `npm run build` first — but boots `.output` and
talks to it over HTTP. It makes one assertion the other suites cannot: **no secret reaches the
browser**. Fake credentials are planted in the server's environment and the suite asserts none of
them appears in any served HTML or script.

That is not theoretical in Nuxt. `runtimeConfig.public` is serialised into the HTML payload,
`NUXT_*` env vars map into runtime config automatically, and a `useRuntimeConfig()` read in a
component rather than a server route ships the value to every visitor — silently. A companion
test asserts the public config *is* serialised, so the leak checks cannot pass by looking at an
empty payload.

It is opt-in in CI (`workflow_dispatch`, or a `smoke` label on a PR) because it costs a build.

### The test database

`scripts/test-db.mjs` runs a throwaway `postgres:16` on port **55432**. Because the migrations
assume Supabase, `tests/support/bootstrap-supabase.sql` first creates stand-ins for the
Supabase-managed objects — the `auth` schema, `auth.users`, an `auth.uid()` that reads a GUC so
a test can say "act as this user" and exercise RLS exactly as the browser key would, the
`authenticated`/`anon` roles, and the `supabase_realtime` publication.

Migrations are applied one file at a time in journal order rather than through
`drizzle-kit migrate`, which wraps the whole run in a single transaction and so reports almost
nothing when one fails.

**The tests never touch the app's database.** They `TRUNCATE` tables, so
`tests/support/db-guard.ts` refuses any URL that is not explicitly local, anything that looks
managed (`supabase`, `rds.amazonaws`, `neon.tech`, a pooler), and anything without an explicit
port. `scripts/with-test-db.mjs` additionally strips `DATABASE_URL` from the child environment,
so a developer with the real one exported still cannot reach it from a test process. Every
fixture is synthetic; no real patient data appears anywhere in the suite.

## Security notes

- The **secret key never reaches the browser** — user creation, storage uploads, and signed URLs
  all run server-side.
- Insurance cards live in a **private** Storage bucket and are served only via short-lived signed URLs.
- Consent records **snapshot the signed wording + version**, so they remain valid proof if a template
  later changes.
- The **audit trail** records record views and every write for accountability.
- **Role checks live in the handler, not in RLS.** The server connects with a privileged role
  that bypasses RLS, so for an API endpoint the handler's check is the entire protection; the
  RLS policies are defence-in-depth for the browser's anon key. The RBAC suite exists to stop
  that distinction being forgotten.
- The two endpoints that call paid APIs are **rate limited per user** and `/api/voice`
  validates the upload's size and format before spending anything.
- **AI output is labelled unverified** wherever it is shown, and says plainly that it does not
  replace the dentist's own assessment.

This app is built with HIPAA-style handling in mind — least privilege, an audit trail, private
storage, consent snapshots. That is a set of engineering practices, **not a claim of HIPAA
compliance**, which is an organisational and legal matter well beyond any codebase.
