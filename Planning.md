# Roadmap & status

## Phase 1 — foundation

- [x] **Plan** — environment check + scope + data model + architecture
- [x] **Scaffold** — Nuxt project, repo, folder structure
- [x] **Database** — Supabase project, Drizzle schema, migrations, RLS policies
- [x] **Auth + RBAC** — three roles (admin / front desk / dentist)
- [x] **Core intake** — onboarding form + Zod validation
- [x] **AI layer** — Groq structured medical-history summary
- [x] **Voice** — Deepgram transcription → structured intake
- [x] **Realtime** — Supabase Realtime live status board (checked-in / in-progress / done)
- [x] **CI/CD + deploy** — GitHub Actions (build + migration-drift check, migrate on master), Vercel
- [~] **Polish** — audit logging ✅, README ✅, demo data (`npm run seed`) ✅; walkthrough video pending

## Phase 2 — practice-management depth

- [x] **UI layer** — Nuxt UI, role-aware layout, styled surfaces
- [x] **Per-dentist board filtering** — own patients + unassigned pool; claim-on-start
- [x] **Preferred dentist at intake** — assign the visit up front, or leave in the pool
- [x] **Returning-patient recognition** — match on name + DOB, prefill last history
- [x] **Patient timeline** — searchable directory + per-patient longitudinal visit history
- [x] **Chart notes** — dentist diagnosis + notes per visit
- [x] **Insurance capture** — provider, member ID, scanned card (private storage + signed URLs)
- [x] **Insurance verification status** — unverified / pending / verified / expired
- [x] **Audit trail** — who viewed/changed records; admin viewer + per-patient access log
- [x] **Consent forms / e-signature** — HIPAA, treatment, financial; versioned + signature snapshot
- [x] **Scheduling** — appointment booking + live day view; check-in flows to the board
- [x] **Per-dentist working hours** — admins set each dentist's week; bookings are held to it, with
      a fallback to the practice-wide window when none are set
- [x] **Recall / follow-up** — overdue patients (last visit > 6mo, no upcoming appt) → one-click book
- [x] **Staff management** — admins create/remove logins in-app

## Phase 3 — reliability & hardening

- [x] **Automated tests** — 428 unit + integration, plus 19 smoke tests against the production
      build. Unit for the decisions (booking rules, schemas, dates,
      recall, rate limiting, error classification); integration for the wiring, running the real
      handlers against a real Postgres that has applied the real migration history
- [x] **RBAC matrix under test** — all 26 routes asserted for 401 / 404 / 403 / allowed, with a
      guard that fails if a route exists without a row
- [x] **Disposable test database** — `scripts/test-db.mjs`, plus Supabase stand-ins so vanilla
      Postgres can run the migration history. A guard refuses any non-local database
- [x] **Tests type-checked** — `tsconfig.tests.json`; Nuxt's own projects covered only `tests/nuxt/**`
- [x] **CI runs the suite** — unit in the build job, integration against a `postgres:16` service
- [x] **Double-booking protection, in two layers** — the application check in the handler, which
      is live; and an exclusion constraint (`0013`) with deadlock retry, which is written and
      tested but **not applied to production**. See *Double-booking: what is actually live* below
- [x] **Indexes** (`0014`) — every FK join and ORDER BY was a sequential scan
- [x] **Keyset pagination on the audit log** — was capped at 100 rows with no way past it
- [x] **Paid-API guards** — size and format validation on voice, per-user rate limits, timeouts,
      and classified upstream errors
- [x] **Uploads validated by content** — both upload endpoints sniff container magic bytes rather
      than trusting the client's `Content-Type`, and the insurance card is stored under the
      sniffed type, since that is what the signed URL serves it back as
- [x] **Destructive scripts gated** — production migrations are manual-only with a mandatory
      pre-flight; the demo seed requires `DEMO_DATABASE_URL` and will not fall back to
      `DATABASE_URL`
- [x] **Unverified-AI affordance** — model output is labelled as such wherever it is shown
- [ ] **End-to-end tests** — needs a Supabase project that is not production; see *Known limits*

### Bugs this phase found

Each was invisible in review and surfaced only by running something:

1. **The double-booking catch never fired.** Drizzle wraps driver errors; the SQLSTATE is on
   `.cause`, so `e.code` was always `undefined` and every conflict became a 500.
2. **`23P01` was the wrong code to catch.** Real races produce `40P01` (deadlock) ~95% of the
   time, because both transactions insert and then each waits on the other's xid.
3. **Migration `0013` could not be applied at all** — `timestamptz + interval` is STABLE, and an
   index expression requires IMMUTABLE.
4. **Nothing under `tests/` was being type-checked.**

## Phase 4 — pre-demo fixes

- [x] **Timezone correctness on the server** — see below
- [x] **One database connection per serverless instance** — postgres-js defaults to a pool of
      ten, and each warm Vercel instance has its own. `max: 1` matches the runtime's shape
- [x] **`useProfile` reads `sub`, not `id`** — `useSupabaseUser()` is the JWT payload in
      @nuxtjs/supabase v2, so the cache check never matched; the cached profile is now cleared
      on sign-out so a second user in the same tab never sees the first one's nav
- [x] **`/` sends staff to the board** — the unprovisioned-user alert is unchanged

### The timezone bug, and why the tests missed it

**What was wrong.** The booking rules and both day-range helpers decided "which day" and "what
time of day" from the *process's* local clock — `getHours()`, `getDay()`, `new Date(y, m, d)`.
That is correct on a laptop in Boston. Vercel runs functions in UTC and reserves the `TZ`
variable, so it cannot be set there. In December that is a five-hour shift:

| Action | Practice clock | Server read it as | Result |
| --- | --- | --- | --- |
| Book 1pm | 13:00 | 18:00 | **Refused** — after the 17:00 close |
| Book 8am | 08:00 | 13:00 | **Accepted** — before the 09:00 open |
| Open the board at 7pm | still today | already tomorrow | Day rolled over five hours early |

**Why the tests missed it.** `vitest.config.ts` pins `TZ=America/New_York`. Every server-side
local-time call therefore agreed with the practice, because the test process sat in the practice's
zone. The suite asserted the behaviour of a server that does not exist. The pin itself is not the
mistake — it keeps a laptop in Berlin honest — but it is only half the picture, and the missing
half was the deployed one.

This is the second time a green test has proved less than it appeared to in this project, after
the double-booking catch that was dead code. Both were found by changing the environment the code
runs in rather than by reading it.

**The fix.** `shared/dates.ts` gained `PRACTICE_TIME_ZONE` and four helpers that read a named zone
through `Intl.DateTimeFormat` instead of the ambient one: `zonedParts`, `zonedInstant`,
`practiceDateStr`, `practiceDayBounds`. `visits.get.ts`, `appointments.get.ts`,
`checkWorkingHours` and `minutesFromMidnight` go through them, as do "today" and the rendered
times on every page that shows a timestamp during SSR.

`tests/utc/` runs the same rules under `TZ=UTC` via `vitest.utc.config.ts`, and `npm test` runs
both suites. Against the pre-fix code 8 of its 19 tests fail with exactly the symptoms above. Its
first assertion is that the process really is in UTC, so a config change cannot quietly return it
to proving nothing. It also covers both DST transitions and a summer date, because a fix that
hard-coded −5 would pass in December and fail in July.

**A second bug found on the way.** Dates of birth rendered a day early in the browser.
`new Date('1987-03-14')` is parsed as UTC midnight, and formatting that on a Boston clock gives
the 13th. The same `fmtDate` was being used for date-only columns and for timestamps, which need
opposite treatment — a timestamp is an instant and needs a zone to be read in, a `date` column is
a calendar day with neither.

**Known limit.** The UTC suite covers the shared helpers, not the handlers end to end: the
integration tests still run pinned to New York. `visits.get.ts` and `appointments.get.ts` now do
nothing but delegate to `practiceDayBounds`, which is covered, so the remaining risk is small —
but it is not zero, and a UTC integration run would close it.

## Migrations

`0000` schema · `0001` auth FK + profile trigger · `0002` RLS policies · `0003` visits realtime ·
`0004` insurance fields · `0005` insurance status · `0006` consents · `0007` consents RLS ·
`0008` staff-only reads · `0009` drop signup trigger · `0010` visit duration ·
`0011` provider hours · `0012` provider hours RLS · `0013` double-booking exclusion constraint ·
`0014` performance indexes

**`0013` and `0014` are written but not applied to production.**

### Production migrations are manual-only

`.github/workflows/migrate.yml` runs on `workflow_dispatch` and nothing else. There is no `push`
trigger, no `pull_request` trigger and no schedule. Applying a migration to production is an
action somebody takes deliberately, from the Actions tab, having read what it will do.

It used to run automatically on every push to master that touched a migration. That was wrong for
this repository: merging the branch that introduced `0013` would have fired an unattended
migration that fails partway, for the reason described below.

Three things the workflow now requires, none of which can be skipped:

1. **`APPLY` typed into the confirmation box.** Checked before checkout, before the database is
   contacted at all, so a mistyped dispatch costs nothing.
2. **The read-only pre-flight, always.** An input to bypass it existed briefly and was removed.
   The one occasion anybody would reach for such a switch is the occasion it is load-bearing — a
   failed migration, under time pressure, caused by exactly the rows the check reports. A
   safeguard that can be turned off when it is inconvenient is not a safeguard.
3. **The `production` GitHub environment**, so its protection rules and scoped secret still apply,
   with `concurrency: cancel-in-progress: false` so two runs can never interleave.

The workflow never enables shell tracing, which would expand the connection string into the log.
`tests/unit/migrate-workflow.test.ts` asserts each of these properties, and each was confirmed to
fail when the corresponding safeguard was removed.

### Double-booking: what is actually live

Worth stating precisely, because the two layers are easy to conflate:

| Layer | Status | What it catches |
| --- | --- | --- |
| **Application check** in `appointments.post.ts` | **Live in production** | Every sequential booking conflict. Racy by construction: two requests in the same instant can both read "no conflict" and both insert |
| **Database exclusion constraint** (`0013`) | **Not applied to production** | Makes the overlap physically impossible regardless of timing. 17 integration tests, including one that races two real concurrent bookings |

So the deployed site is protected against the realistic case and not against the simultaneous one.
On a locally seeded database (`npm run seed:local`) `0013` *is* applied, so local behaviour is
stricter than production — do not demo the local database and describe it as the deployed one.

Before applying `0013`, run the read-only pre-flight check:

```bash
psql "$DATABASE_URL" -f scripts/check-double-bookings.sql
```

It is a single `SELECT` — no `INSERT`, `UPDATE`, `DELETE`, `ALTER` or `CREATE` — and lists every
pair of bookings that already overlap for the same dentist. **No rows means `0013` will apply
cleanly.** Any rows means cancel or move one booking in each pair first.

This matters because an exclusion constraint cannot be created over rows that already violate it:
the `ALTER TABLE` aborts having named only *one* offending pair, because that is all Postgres
reports before it stops. The check lists them all at once.

The query is a deliberate copy of the constraint's own expression, and
`tests/integration/preflight-check.test.ts` asserts the two agree — planting rows that must be
reported and rows that must not, then checking the script and the migration reach the same verdict
on the same data. If someone edits one and not the other, those tests fail. (Verified: dropping
the status filter from the check turns three of them red.)

## Next

- Apply `0013` and `0014` to production: run the pre-flight, clear any overlaps it reports, then
  dispatch the migrate workflow manually with `APPLY`. Until that happens, double-booking rests on
  the application check alone.
- A walkthrough video.
- End-to-end tests, once there is a second Supabase project to point them at. **Still outstanding**
  — see *Known limits*.

## Known limits, deliberately left

**One Supabase project.** Production, local dev and the demo seed all point at the same project,
so there is no staging separation. This is the reason there are no end-to-end tests: a real E2E
run needs to sign in, create patients and book appointments, and the only environment available
to do that in is the one the deployed demo runs on. Writing tests that mutate it would be worse
than having none. The integration suite covers the same handlers against a disposable database
instead, which is where the real logic lives.

**The demo seed needs its own database.** `scripts/seed-demo.mjs` reads `DEMO_DATABASE_URL` and
deliberately does not fall back to `DATABASE_URL`, for both seeding and clearing. `seed:clear`
deletes twelve patients and every visit, intake, consent and summary attached to them, and with
one Supabase project behind everything, running it in a shell that happened to have production
credentials exported would have destroyed live data with no prompt. Both halves now refuse without
an explicitly configured demo database, and any non-local host needs an acknowledgement on top of
that. `npm run seed:local` seeds a disposable Postgres in one command. This is a guard, not a fix:
the underlying problem is still that there is only one project.

**Rate limiting is per-process.** On Vercel's serverless functions that means per-instance, so a
caller spread across warm instances gets more than the nominal allowance. It stops the realistic
failure — a held button, a retry loop, a demo left running — not a distributed attacker. A shared
store (Upstash/Redis) behind the same `check()` interface would be the fix.

**HIPAA-style, not HIPAA-compliant.** Least privilege, an audit trail, private storage and consent
snapshots are engineering practices. Compliance is an organisational and legal matter that no
codebase can assert about itself.
