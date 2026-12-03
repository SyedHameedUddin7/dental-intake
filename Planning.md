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

## Migrations

`0000` schema · `0001` auth FK + profile trigger · `0002` RLS policies · `0003` visits realtime ·
`0004` insurance fields · `0005` insurance status · `0006` consents · `0007` consents RLS ·
`0008` staff-only reads · `0009` drop signup trigger · `0010` visit duration ·
`0011` provider hours · `0012` provider hours RLS

## Next

A walkthrough video.

Known limits, deliberately left: production, local dev and the demo seed all point at one Supabase
project, so there is no staging separation; and there is no typechecker wired up — `nuxt build`
does not typecheck (`typescript.typeCheck` is unset and `vue-tsc` is not installed), and a run of
it reports seven pre-existing errors, mostly `'x' is possibly undefined` on destructured Drizzle
`returning()` results.
