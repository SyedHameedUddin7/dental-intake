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
| `npm run typecheck` | `vue-tsc` over the app, server and shared code |
| `npm run build` | Production build |
| `npm run preview` | Preview the production build |
| `npm run seed` | Load demo data — 12 patients and 14 visits covering every screen state |
| `npm run seed:clear` | Remove the demo data again |
| `npx drizzle-kit generate` | Generate a migration from schema changes |
| `npx drizzle-kit migrate` | Apply pending migrations |

The seed matches patients on exact first name + last name + date of birth, so it can only ever
touch its own records, and re-running it replaces the demo data rather than duplicating it.

## Deploy

Hosted on **Vercel**. Nitro detects Vercel and picks its own preset, so there is no
`vercel.json` and no build configuration to keep in step.

1. Import the repo in Vercel. It detects Nuxt; leave the build settings alone.
2. Set the environment variables from the table above. `DATABASE_URL` must use the
   **transaction-mode pooler on port 6543** — Vercel runs the server as functions, and
   session mode (5432) gives every instance its own Postgres backend until the
   connection limit is reached. `server/db/index.ts` already sets `prepare: false`,
   which transaction mode requires.
3. Add `DATABASE_URL` as a GitHub Actions secret on a `production` environment, so the
   migrate workflow can reach the database.

Two workflows back this:

| Workflow | Runs | Does |
| --- | --- | --- |
| `ci.yml` | every push and PR | `npm run typecheck`, then `npm run build`, then checks that `schema.ts` has no changes missing a migration |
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
  utils/            groq, storage, supabaseAdmin, audit
shared/
  schemas/          Zod schemas + types shared by client and server
```

## Security notes

- The **secret key never reaches the browser** — user creation, storage uploads, and signed URLs
  all run server-side.
- Insurance cards live in a **private** Storage bucket and are served only via short-lived signed URLs.
- Consent records **snapshot the signed wording + version**, so they remain valid proof if a template
  later changes.
- The **audit trail** records record views and every write for HIPAA accountability.
