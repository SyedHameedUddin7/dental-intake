# Demo walkthrough

A fixed route through every feature, in an order that tells a story rather than listing screens.
Roughly 10 minutes at a steady pace, 4 if you skip the sections marked *optional*.

Run `npm run seed` first. Every name below comes from that seed and is synthetic — no real
patient data exists anywhere in this project.

---

## Before you start

| Check | Why |
| --- | --- |
| `npm run seed` has been run | Nothing below exists otherwise |
| You can sign in as **admin**, **front desk** and **dentist** | Three of the beats need different roles |
| The Supabase project is awake | Free-tier Supabase pauses after ~a week idle and takes the app down with it |

If a dentist already had working hours configured, the seed leaves them alone and says so — see
step 6 if the hours shown do not match what is written here.

---

## 1. The board — what the front desk looks at all day
**Sign in as front desk.** Land on `/`.

Four columns: Scheduled, Checked in, In progress, Done. **Rosa Delgado** is in progress,
**Tobias Lindqvist** and **Grace Abioye** are checked in, **Desmond Okafor** is done, and
**Noor Haddad** and **Ethan Caldwell** are expected later.

> **Open a second browser window** side by side, also on the board. Move a patient between
> columns in one and watch the other update without a refresh. That is Supabase Realtime on the
> `visits` table, not polling.

The date picker moves the board to any day. **Sign in as a dentist instead** and the same board
narrows to that dentist's own patients plus the unassigned pool — a dentist should not be reading
the whole floor's chart list.

## 2. Intake — typed
**Front desk → Intake.**

Start typing `Maya` in the patient field. Returning patients are matched on name and date of
birth, and selecting her prefills her last recorded history rather than making the front desk
retype it.

Fill in symptoms, pick a preferred dentist or leave the visit in the pool, and submit. The new
visit appears on the board immediately.

## 3. Intake — spoken *(optional; needs a microphone)*
Same page, the **Record** button.

Speak a short history out loud — *"I'm allergic to penicillin, I take warfarin, and I've had a
sharp pain in my lower left molar for about a week."* Deepgram transcribes it; Groq pulls the
transcript apart into allergies, conditions, medications and symptoms, and prefills the form for
staff to correct.

Three things worth pointing out:
- The transcript is kept alongside the structured fields, so nothing the patient said is lost.
- If extraction fails, the page says so explicitly and shows the transcript to work from — an
  empty allergies box never silently means "extraction broke".
- Uploads are capped at 10 MB and restricted to real audio formats, and the endpoint is rate
  limited per user. Both calls cost money per request.

## 4. The patient record and the AI summary
**Patients → Desmond Okafor.**

A longitudinal timeline: every visit, with the dentist's diagnosis and notes on completed ones.
Note his insurance is **pending** and he signed both consents today.

**Sign in as a dentist** (or admin) and press **Generate AI summary** on the visit with an intake
attached. It produces a readable summary plus structured risk flags — for Desmond, the
anticoagulant interaction, which is exactly the kind of thing worth surfacing before an extraction.

> The summary is labelled **Unverified**, sits on a warning surface, and says in as many words
> that it is model-generated, may be wrong, and does not replace the dentist's own assessment.
> That is deliberate: the dentist is accountable for the chart, so the interface says so where it
> is read rather than in a policy document.

Front desk cannot generate summaries. Sign in as front desk and the button is not there.

## 5. Scheduling, and what the database refuses
**Front desk → Schedule.**

Book **Arjun Mehta** — he has never been seen, so his timeline is empty and he needs a first
appointment. Pick a dentist, a time and a duration.

Now the part worth demonstrating:

- **Book the same dentist for the same slot again.** You get a 409 naming the clash — who is
  already booked, and when.
- **Book the slot immediately after.** It works. Back-to-back appointments touch but do not
  overlap, and refusing those would be a bug.
- **Try 7am.** Refused, with the reason.

> Once migration `0013` is applied, that conflict is enforced by the database itself, not just by
> a check in the handler — two requests arriving at the same instant cannot both succeed. **It is
> not applied yet**; see `Planning.md` for the read-only pre-flight check to run first.

## 6. Per-dentist working hours
**Sign in as admin → Admin → Working hours.**

The seed gives the two dentists deliberately different weeks: one full-time Monday to Friday with
a short Friday, one part-time afternoons plus a Saturday.

Go back to **Schedule** and try booking the part-time dentist on a morning they do not work. It
is refused, and names them. Book the other dentist at the same time and it goes through. A dentist
with no hours configured falls back to the practice-wide window, so nobody becomes unbookable by
omission.

## 7. Insurance and consent
**Patients → Tobias Lindqvist.**

Set an insurance status — unverified, pending, verified, expired — and upload a card image.

> The card goes to a **private** Storage bucket and is only ever shown through a short-lived
> signed URL. The key that can read that bucket is server-side and never reaches the browser;
> there is a test that asserts exactly that against the production build.

**Camille Beaulieu** has a HIPAA consent signed against template version 0.9. Her record shows it
as **Outdated** and offers a re-sign, because consents snapshot the exact wording and version
signed — bumping a template never silently invalidates or rewrites what someone agreed to.

## 8. Recalls
**Front desk → Recalls.**

Three patients whose last visit was over six months ago with nothing booked: **Maya Fernandes**,
**Owen Brightwater**, **Priya Raghunathan**. Priya shows *No contact on file*.

**Henrik Sorensen is deliberately absent.** He is overdue, but he has a future appointment, so he
is not a recall. That exclusion is the whole point of the screen.

**Book** takes you to Schedule with the patient prefilled.

## 9. The audit trail
**Sign in as admin → Audit.**

Every record view and every write, newest first, with who did it. Filter by action or record type.
Scroll to the bottom and press **Load more** — it is keyset-paginated, so page 50 costs the same
as page 1.

Open any patient record, come back, and your own view is at the top. **This is why the demo has to
be done as three different users**: the trail shows the three roles doing three different things.

## 10. Staff and access control *(optional)*
**Admin → Staff.** Create and remove logins, assign roles.

Then try the access boundary directly: as a dentist, go to `/admin` in the address bar. You are
bounced to `/`.

> Worth saying out loud, because it is the one architectural point that matters most here: the
> server API connects to Postgres with a role that **bypasses row-level security**, so for an API
> endpoint the role check in the handler *is* the protection. RLS covers the browser's key as
> defence in depth. There is a test that asserts the full matrix — 401, 404, 403, allowed — for
> all 26 routes, and it fails if a new route is added without one.

---

## If something looks wrong

| Symptom | Likely cause |
| --- | --- |
| Everything 500s, or the app will not load | Supabase project has paused. Restore it from the dashboard |
| AI summary returns "not configured correctly" | The configured Groq model was retired. Check <https://console.groq.com/docs/models> and update `GROQ_MODEL` |
| Voice returns 429 | Rate limit — 10 recordings a minute per user. Wait and retry |
| Board does not update live | Realtime needs `REPLICA IDENTITY FULL` and the `supabase_realtime` publication on `visits` (migration `0003`) |
| Working hours differ from this document | The seed does not overwrite hours an admin already set. Clear them in Admin and re-seed |
| A booking you expect to clash is accepted | Migration `0013` is not applied. The handler's own check still catches the sequential case |

## What this demo does not show

Stated plainly rather than quietly skipped:

- **Migrations `0013` and `0014` are not applied to production.** Double-booking is currently
  prevented by the application check alone, which is racy by construction under simultaneous
  requests.
- **There is one Supabase project**, so this demo, local development and the seed all share a
  database. That is also why there are no end-to-end browser tests.
- **This is HIPAA-style engineering, not a compliance claim** — least privilege, an audit trail,
  private storage and consent snapshots are practices, not a certification.
