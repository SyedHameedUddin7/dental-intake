# Demo walkthrough

A fixed route through the app, in an order that tells a story rather than listing screens.
About 10 minutes at a steady pace, or 4 if you skip everything marked *optional*.

Every patient name below is synthetic. There is no real patient data anywhere in this project —
not in the demo data, not in the tests, not in the fixtures.

---

## 1. Before you start

### Prerequisites

| Check | Why it matters | How to confirm |
| --- | --- | --- |
| The Supabase project is awake | Free-tier Supabase pauses after ~a week idle and takes the whole app down with it | Load the site. If it errors or hangs, open the Supabase dashboard and resume the project — this can take a minute or two |
| Three staff logins exist, one per role | Three beats in the walkthrough need different roles, and **the seed refuses to run without at least one dentist and one front-desk or admin profile** — it attributes its data to real staff rows rather than inventing them | Sign in as admin → **Staff** |
| Two dentist accounts exist | Step 6 contrasts two different working-hour patterns. With one dentist the seed still runs, but both patterns land on the same person | Admin → **Staff** |
| The demo data is present | Nothing in this document exists otherwise | See *Confirming the demo data* below |
| `GROQ_API_KEY` and `DEEPGRAM_API_KEY` are set | Only for steps 3 and 4. Everything else works without them | Step 4 reports plainly if the key is missing |

### The three roles

| Role | Sees | Used in |
| --- | --- | --- |
| **front_desk** | Board, Intake, Schedule, Recalls, Patients | Steps 1, 2, 3, 5, 7, 8 |
| **dentist** | Board (own patients + the unassigned pool), Patients, AI summaries | Steps 1, 4, 10 |
| **admin** | Everything, plus Staff, Working hours and the Audit trail | Steps 6, 9, 10 |

Sign in at `/login` with the email and password of each account. There is no demo "switch user"
button by design — the role comes from the server-side profile, never from the client — so
switching roles means signing out and back in. **Use two browsers, or one normal and one private
window, and stay signed in as two roles at once.** You will want that for steps 1 and 10 anyway,
and it saves four sign-ins over the walkthrough.

### Confirming the demo data

Quickest check, no credentials needed beyond a login: sign in as front desk and look at the board.
You should see six patients across four columns. If the board is empty, either the data is not
there or you are looking at a different day — press **Today**.

A read-only confirmation against the database, if you would rather be certain:

```sql
-- Read only. Counts the seeded patients; changes nothing.
select count(*) as seeded_patients
from public.patients
where (first_name, last_name) in (
  ('Maya','Fernandes'), ('Owen','Brightwater'), ('Priya','Raghunathan'),
  ('Tobias','Lindqvist'), ('Grace','Abioye'), ('Desmond','Okafor'),
  ('Rosa','Delgado'), ('Noor','Haddad'), ('Ethan','Caldwell'),
  ('Camille','Beaulieu'), ('Henrik','Sorensen'), ('Arjun','Mehta')
);
```

Expect `12`.

**If the data is already there, do not reseed.** Reseeding is not needed to run this walkthrough,
and it is the one step in the whole demo that deletes anything. The visit times are relative to
the day the seed ran, so the only reason to reseed is if the board's "today" column has gone
stale — and even then, read the next section first.

### Seeding, if you actually need to

The seed script **requires `DEMO_DATABASE_URL` and will not fall back to `DATABASE_URL`**. That is
deliberate: `seed:clear` deletes twelve patients and every visit, intake, consent and summary
attached to them, and this project currently points production, local development and the demo at
one Supabase database. Running the clear in a shell that happened to have production credentials
exported would have destroyed live data with no prompt.

The safe path — a throwaway Postgres in Docker, seeded and thrown away:

```bash
npm run seed:local
```

That one command starts the container, applies the Supabase stand-ins and the migration history
exactly once, creates four synthetic staff accounts (an admin, a front desk and two dentists), and
runs the guarded demo seed. Every step is idempotent, so running it again is not an error — it
reports what was already there. If it ever reports a database it cannot repair:

```bash
npm run test:db:status   # what is applied
npm run test:db:reset    # destroy and recreate — it is disposable
```

Note that the local staff rows are **not working logins**: they exist so the demo seed has
profiles to attribute data to. Real logins are created through Supabase Auth by an admin.

Or explicitly:

```bash
npm run test:db:up
DEMO_DATABASE_URL="$(node scripts/test-db.mjs url)" npm run seed
```

To seed a **separate** demo Supabase project, put its connection string in `.env` as
`DEMO_DATABASE_URL` (not `DATABASE_URL`) and run `npm run seed`. Because the script cannot tell a
dedicated demo project from the live one, any non-local host also needs an explicit
acknowledgement, which it will print for you if you forget.

> **Note:** `npm run seed:local` applies migrations `0013` and `0014`, which are *not* applied to
> production. So the local throwaway enforces double-booking in the database and the deployed site
> does not. Step 5 explains why that distinction matters.

---

## 2. The 10-minute sequence

| # | Step | Role | Time |
| --- | --- | --- | --- |
| 1 | The board, and realtime | front desk (+ a second window) | 1:30 |
| 2 | Intake, typed | front desk | 1:00 |
| 3 | Intake, spoken *(optional)* | front desk | 1:00 |
| 4 | Patient record and the AI summary | dentist | 1:30 |
| 5 | Scheduling, and what gets refused | front desk | 2:00 |
| 6 | Per-dentist working hours | admin | 1:00 |
| 7 | Insurance and consent | front desk | 1:00 |
| 8 | Recalls | front desk | 0:30 |
| 9 | The audit trail | admin | 0:30 |
| 10 | Access control *(optional)* | dentist + admin | 1:00 |

Steps 3 and 10 are the ones to drop if you are short on time or an external API is down.

---

## 1. The board — what the front desk looks at all day
**Sign in as front desk.** You land on `/`.

Four columns: Expected, Checked in, In progress, Done. Expect exactly this:

| Column | Patients |
| --- | --- |
| Expected | **Noor Haddad** (14:00), **Ethan Caldwell** (15:30, no dentist assigned) |
| Checked in | **Tobias Lindqvist** (08:50), **Grace Abioye** (09:20, walk-in, unassigned) |
| In progress | **Rosa Delgado** (09:40, root canal) |
| Done | **Desmond Okafor** (08:15, crown fitting) |

Expected patients are ordered by appointment time, so the next person through the door is at the
top. Everyone else is ordered by arrival.

### Demonstrating realtime

1. Open a **second browser window** side by side, signed in as any role, also on the board.
2. In the first window, press **Check in** on Noor Haddad.
3. The second window moves her from Expected to Checked in **without a refresh**, within about a
   second.

That is a Supabase Realtime `postgres_changes` subscription on the `visits` table, not polling.
The badge in the toolbar reads **Live** when the channel is subscribed and **Connecting…** when it
is not — if it never reaches Live, the second window will not update and you should say so rather
than wait.

> Realtime depends on `REPLICA IDENTITY FULL` and the `supabase_realtime` publication on `visits`,
> both set up in migration `0003`.

**Then sign in as a dentist** and look at the same board. It narrows to that dentist's own patients
plus the unassigned pool — Grace Abioye and Ethan Caldwell are visible to every dentist because
nobody has claimed them, but one dentist's booked patients do not appear on another's board. A
dentist should not be reading the whole floor's chart list.

The date picker moves the board to any day; **Today** returns.

## 2. Intake — typed
**Front desk → Intake.**

Start typing `Maya` in the patient field. Returning patients are matched on name *and* date of
birth, and selecting her prefills her last recorded history instead of making the front desk retype
it.

Fill in symptoms, pick a preferred dentist or leave the visit in the pool, and submit.

**Expected result:** the new visit appears on the board immediately, in Expected.

## 3. Intake — spoken *(optional; needs a microphone and `DEEPGRAM_API_KEY` + `GROQ_API_KEY`)*
Same page, the **Record** button. Allow microphone access when the browser asks.

Speak a short history out loud:

> *"I'm allergic to penicillin, I take warfarin, and I've had a sharp pain in my lower left molar
> for about a week."*

Press stop. Deepgram transcribes it; Groq pulls the transcript apart into allergies, conditions,
medications and symptoms and prefills the form for staff to correct.

**Expected result:** allergies gets *penicillin*, medications gets *warfarin*, symptoms gets a
sentence about the molar. The transcript is shown alongside.

Three things worth pointing out while it runs:

- The transcript is kept next to the structured fields, so nothing the patient said is lost.
- The endpoint returns an explicit status — `ok`, `no_speech` or `extraction_failed`. An empty
  allergies box never silently means "extraction broke"; the page says which happened. That
  distinction was added because the two call for completely different actions from staff.
- Validation happens before anything is spent: the upload is capped at 10 MB, the container is
  checked against the actual bytes rather than the declared content type, and the endpoint is rate
  limited to 10 recordings per minute per user. Both APIs bill per call.

**If it fails:** see *When an external API is down* below. This step is optional — skip it and the
rest of the demo is unaffected.

## 4. The patient record and the AI summary
**Patients → Desmond Okafor.**

A longitudinal timeline: every visit, with the dentist's diagnosis and notes on completed ones.
Note his insurance reads **pending**, and he signed both consents today.

**Sign in as a dentist** (or admin) and press **Generate AI summary** on the visit with an intake
attached.

**Expected result:** a readable paragraph plus structured risk flags. For Desmond the flag that
matters is the **anticoagulant interaction** — he is on warfarin, which is exactly the kind of
thing worth surfacing before an extraction. He is also diabetic and on metformin.

> The summary is labelled **Unverified**, sits on a warning surface, and says in as many words that
> it is model-generated, may be wrong, and does not replace the dentist's own assessment. That is
> deliberate: the dentist is accountable for the chart, so the interface says so where it is read,
> not in a policy document nobody opens.

**Front desk cannot generate summaries.** Sign in as front desk and the button is not there — and
the endpoint refuses it too, which is the part that actually matters.

## 5. Scheduling, and what gets refused
**Front desk → Schedule.**

Book **Arjun Mehta** — he has never been seen, so his timeline is empty and he needs a first
appointment. Pick a dentist, a time and a duration.

Then demonstrate the three refusals:

| Try this | Expected result |
| --- | --- |
| Book the **same dentist for the same slot** again | **409**, naming who is already booked and when |
| Book the slot **immediately after** the first | **Accepted.** Back-to-back appointments touch but do not overlap, and refusing them would be a bug |
| Try **7am** | Refused, with the reason — outside working hours |

The back-to-back case is worth doing deliberately. A naive overlap check that uses `>=` instead of
`>` rejects it, and that bug is invisible unless you look for it.

### Application-level vs database-level protection — say this clearly

There are two independent defences, and **only one of them is live on the deployed site**:

- **The application check (live now).** The handler queries for a conflicting visit before
  inserting. It catches every sequential booking, which is what the demo above shows. It is
  **racy by construction**: two requests arriving in the same instant can both read "no conflict"
  and both insert.
- **The database constraint (written, tested, _not applied to production_).** Migration `0013`
  adds a Postgres `EXCLUDE USING gist` constraint, which makes the overlap physically impossible
  regardless of timing. There are 17 integration tests against it, including one that races two
  real concurrent bookings.

If you are asked why it is not applied: an exclusion constraint cannot be created over rows that
already violate it, so applying it blind to a live database fails partway through. The repository
has a read-only pre-flight query (`scripts/check-double-bookings.sql`) that lists any existing
overlaps, and the migration workflow is manual-only and runs that check first and refuses to
proceed if it finds any. That is the honest answer and it is a better one than "we forgot".

> On a **locally seeded** database (`npm run seed:local`), `0013` *is* applied, so the constraint
> is live there. Don't claim the deployed site has it.

## 6. Per-dentist working hours
**Sign in as admin → Admin → Working hours.**

The seed gives the two dentists deliberately different weeks: one full-time Monday–Friday finishing
early on Friday, one part-time afternoons plus a Saturday.

Go back to **Schedule** and try booking the part-time dentist on a morning they do not work.

**Expected result:** refused, naming the dentist. Book the other dentist at the same time and it
goes through. A dentist with no hours configured falls back to the practice-wide window, so nobody
becomes unbookable by omission.

> If the hours on screen don't match the above, an admin had already configured them. The seed
> never overwrites hours someone set by hand — it only fills in dentists who have none.

## 7. Insurance and consent
**Patients → Tobias Lindqvist.**

Set an insurance status — unverified, pending, verified, expired — and upload a card image.

**Expected result:** the card appears; the status badge updates.

> The card goes to a **private** Storage bucket and is only ever shown through a short-lived signed
> URL. The key that can read that bucket is server-side and never reaches the browser — there is a
> smoke test that asserts exactly that against the production build. Uploads are checked by content,
> not just by the content type the client claims, and the type the file is stored under is the one
> sniffed from its bytes.

**Patients → Camille Beaulieu.** Her HIPAA consent was signed against template version 0.9. Her
record shows it as **Outdated** and offers a re-sign, because consents snapshot the exact wording
and version that was signed. Bumping a template never silently invalidates or rewrites what
somebody agreed to.

## 8. Recalls
**Front desk → Recalls.**

**Expected result:** exactly three patients — **Maya Fernandes**, **Owen Brightwater** and
**Priya Raghunathan** — all last seen over six months ago with nothing booked. Priya shows
*No contact on file*, which is the empty-contact branch rather than an error.

**Henrik Sorensen is deliberately absent.** He is overdue, but he has a future appointment, so he
is not a recall. That exclusion is the entire point of the screen, and it is worth naming out loud
because an interviewer cannot see what is missing.

**Book** takes you to Schedule with the patient prefilled.

## 9. The audit trail
**Sign in as admin → Audit.**

Every record view and every write, newest first, with who did it. Filter by action or record type.

Scroll to the bottom and press **Load more**. It is keyset-paginated, not `OFFSET`-paginated, so
page 50 costs the same as page 1. The cursor tie-breaks on `id` as well as timestamp, because a
single request writes several audit rows with identical timestamps and ordering on time alone drops
or repeats rows at the page boundary.

Open any patient record, come back, and your own view is at the top. **This is why the demo is done
as three different users** — the trail shows three roles doing three different things.

## 10. Access control *(optional)*
**Admin → Staff.** Create and remove logins, assign roles.

Now demonstrate the boundary properly, in two layers:

1. **The UI layer.** Signed in as a dentist, type `/admin` in the address bar. You are bounced to
   `/` by the route middleware.
2. **The layer that actually matters.** The middleware is client-side convenience. With a dentist
   session, call an admin-only endpoint directly:

   ```bash
   curl -i https://<your-site>/api/staff -H "Cookie: <the dentist session cookie>"
   ```

   **Expected result: `403 Forbidden`.** The server re-reads the role from the database on every
   request and never trusts anything the client sent.

> Worth saying out loud, because it is the architectural point that matters most here: the server
> API connects to Postgres with a role that **bypasses row-level security**, so for an API endpoint
> the role check in the handler *is* the protection. RLS policies cover the browser's anon key as
> defence in depth, and they fail closed. An integration test asserts the full matrix — 401, 404,
> 403, allowed — across all 26 routes, and it fails the build if a route is added without a row.

---

## When an external API is down

The app degrades in layers. Know which layer has failed before you start improvising.

| Symptom | Cause | What to do in the demo |
| --- | --- | --- |
| Every page 500s, or the site will not load at all | **Supabase is paused or down.** Nothing works — auth, data and realtime all run through it | Resume the project from the Supabase dashboard and wait. There is no demo without it; this is the one hard dependency |
| Pages load, board does not update live, badge stuck on **Connecting…** | Realtime channel only | Carry on. Demo everything else and refresh manually. Say the subscription is not connecting rather than silently reloading |
| AI summary says **"not configured correctly"** | `GROQ_API_KEY` missing, or the configured model was retired — Groq retires hosted models regularly | Skip step 4's summary. The patient record, timeline and risk data are all still there to show. Check <https://console.groq.com/docs/models> and update `GROQ_MODEL` |
| Voice returns **503 "busy"** | Groq or Deepgram is rate limiting or having an incident | Retry once, then skip step 3 |
| Voice returns **429** | Your own rate limit — 10 recordings per minute per user | Wait a minute. Worth pointing at: it is a deliberate guard on a paid API |
| Voice returns **415** | The upload was not a recognisable audio container | Usually a browser/microphone problem. Skip step 3 |
| Summary or voice returns **504** | Upstream timed out; the request was cut off rather than left hanging | Retry once, then skip |

### What is optional, and what is not

**Optional — drop these and the demo still stands:**

- Step 3, voice transcription (needs Deepgram **and** Groq, plus a working microphone)
- The AI summary in step 4 (needs Groq) — the rest of the patient record does not
- Step 10's `curl` check, if you have no terminal to hand

**Not optional — these are the demo:** the board, intake, scheduling and its refusals, recalls,
consent, the audit trail, and role-based access. **None of them touch an external API.** They need
only Supabase, which is the one dependency with no fallback.

If both AI steps are down, lead with step 5 instead. The scheduling logic, the back-to-back case
and the application-vs-database distinction are the strongest technical material here anyway.

---

## What this demo does not show

Stated plainly rather than quietly skipped:

- **Migrations `0013` and `0014` are not applied to production.** Double-booking is currently
  prevented by the application check alone, which is racy under genuinely simultaneous requests.
  `0014`'s performance indexes are likewise local-only.
- **There are no end-to-end browser tests.** Coverage is unit plus integration against a real
  Postgres, plus a smoke suite against the production build. The flows in this document are
  verified by hand, which is a known gap and the reason this walkthrough is written down.
- **One Supabase project** backs production, local development and the demo. That is a real
  limitation, and it is why the seed script now refuses to run without a separately configured
  `DEMO_DATABASE_URL`.
- **This is HIPAA-style engineering, not a compliance claim.** Least privilege, an audit trail,
  private storage with signed URLs, and consent snapshots are sound practices. They are not a
  certification, no compliance assessment has been performed, and this app should not be used
  with real patient data.
