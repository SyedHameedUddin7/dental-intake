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

- [x] **Automated tests** — 323 tests. Unit for the decisions (booking rules, schemas, dates,
      recall, rate limiting, error classification); integration for the wiring, running the real
      handlers against a real Postgres that has applied the real migration history
- [x] **RBAC matrix under test** — all 26 routes asserted for 401 / 404 / 403 / allowed, with a
      guard that fails if a route exists without a row
- [x] **Disposable test database** — `scripts/test-db.mjs`, plus Supabase stand-ins so vanilla
      Postgres can run the migration history. A guard refuses any non-local database
- [x] **Tests type-checked** — `tsconfig.tests.json`; Nuxt's own projects covered only `tests/nuxt/**`
- [x] **CI runs the suite** — unit in the build job, integration against a `postgres:16` service
- [x] **Double-booking made impossible in the database** — exclusion constraint (`0013`), with the
      handler retrying on deadlock
- [x] **Indexes** (`0014`) — every FK join and ORDER BY was a sequential scan
- [x] **Keyset pagination on the audit log** — was capped at 100 rows with no way past it
- [x] **Paid-API guards** — upload size/format validation on voice, per-user rate limits,
      timeouts, and classified upstream errors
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

## Migrations

`0000` schema · `0001` auth FK + profile trigger · `0002` RLS policies · `0003` visits realtime ·
`0004` insurance fields · `0005` insurance status · `0006` consents · `0007` consents RLS ·
`0008` staff-only reads · `0009` drop signup trigger · `0010` visit duration ·
`0011` provider hours · `0012` provider hours RLS · `0013` double-booking exclusion constraint ·
`0014` performance indexes

**`0013` and `0014` are written but not applied to production.**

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

- Apply `0013` and `0014` to production, after the overlap check above.
- A walkthrough video.
- End-to-end tests, once there is a second Supabase project to point them at.

## Known limits, deliberately left

**One Supabase project.** Production, local dev and the demo seed all point at the same project,
so there is no staging separation. This is the reason there are no end-to-end tests: a real E2E
run needs to sign in, create patients and book appointments, and the only environment available
to do that in is the one the deployed demo runs on. Writing tests that mutate it would be worse
than having none. The integration suite covers the same handlers against a disposable database
instead, which is where the real logic lives.

**Rate limiting is per-process.** On Vercel's serverless functions that means per-instance, so a
caller spread across warm instances gets more than the nominal allowance. It stops the realistic
failure — a held button, a retry loop, a demo left running — not a distributed attacker. A shared
store (Upstash/Redis) behind the same `check()` interface would be the fix.

**HIPAA-style, not HIPAA-compliant.** Least privilege, an audit trail, private storage and consent
snapshots are engineering practices. Compliance is an organisational and legal matter that no
codebase can assert about itself.
