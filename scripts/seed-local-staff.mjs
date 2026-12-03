#!/usr/bin/env node
/**
 * Synthetic staff accounts for the disposable local database.
 *
 * `seed-demo.mjs` does not create staff. It attributes its patients, visits and
 * summaries to profiles that already exist, and throws if it cannot find at
 * least one dentist and one front-desk or admin. On the deployed site those
 * profiles are real logins an admin created. A freshly initialised local
 * container has none, so the demo seed cannot run there at all until something
 * puts them in.
 *
 * Note what this does NOT do: there is no sign-up trigger to lean on. 0001
 * created one, 0008 rewrote it and 0009 dropped it outright — a profile now
 * exists only because something inserted it deliberately. So each account here
 * is two inserts, the auth user and the profile, exactly as `makeProfile` does
 * in the test helpers.
 *
 * LOCAL ONLY, with no override. Unlike the demo seed there is no acknowledgement
 * that unlocks a remote host: creating staff logins is not something this script
 * should be able to do against any database that might be real. Supabase Auth
 * owns real users, and a row written straight into `auth.users` is not a working
 * login anyway — it has no password or identity record. These exist so the demo
 * seed has profiles to point at, nothing more.
 */
import 'dotenv/config'
import postgres from 'postgres'
import { resolveDemoDatabaseUrl, DemoDbRefusal } from './demo-db-guard.mjs'

// Fixed UUIDs so re-running updates the same rows instead of piling up new
// staff, and so a developer can recognise them on sight.
const STAFF = [
  { id: '00000000-0000-4000-8000-000000000001', role: 'admin',      name: 'Alex Rivera',      email: 'admin@demo.local' },
  { id: '00000000-0000-4000-8000-000000000002', role: 'front_desk', name: 'Jordan Chen',      email: 'frontdesk@demo.local' },
  // seed-demo.mjs looks for a dentist matching /riya/i to give the full-time
  // week to, and uses any other dentist for the part-time one. Renaming this
  // person silently changes which working hours the demo shows.
  { id: '00000000-0000-4000-8000-000000000003', role: 'dentist',    name: 'Dr Riya Kapoor',   email: 'riya@demo.local' },
  { id: '00000000-0000-4000-8000-000000000004', role: 'dentist',    name: 'Dr Sam Whitfield', email: 'sam@demo.local' },
]

async function main() {
  const target = resolveDemoDatabaseUrl(process.env)

  if (!target.local) {
    throw new DemoDbRefusal(
      [
        `Refusing to create staff accounts on a remote host (${target.host}).`,
        '',
        'This script only ever writes to a disposable local database. Real staff',
        'logins are created through Supabase Auth by an admin, not by a script —',
        'a row written straight into auth.users has no password and is not a',
        'working login.',
        '',
        'For a local demo:',
        '',
        '    npm run seed:local',
      ].join('\n'),
    )
  }

  const sql = postgres(target.url, { prepare: false })
  try {
    let created = 0
    let updated = 0

    for (const s of STAFF) {
      const [before] = await sql`select 1 as found from public.profiles where id = ${s.id}`

      await sql`
        insert into auth.users (id, email, raw_user_meta_data)
        values (${s.id}, ${s.email}, ${JSON.stringify({ full_name: s.name })}::jsonb)
        on conflict (id) do update set email = excluded.email`

      // The role is the whole point of the row, so a re-run repairs it if
      // somebody changed it by hand while poking at the app.
      await sql`
        insert into public.profiles (id, role, full_name)
        values (${s.id}, ${s.role}::user_role, ${s.name})
        on conflict (id) do update
          set role = excluded.role, full_name = excluded.full_name, updated_at = now()`

      before ? updated++ : created++
    }

    console.log(
      `Local staff: ${created} created, ${updated} already present — `
      + `${STAFF.filter((s) => s.role === 'dentist').length} dentists, 1 front desk, 1 admin.`,
    )
    return { created, updated }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((e) => {
  if (e instanceof DemoDbRefusal) console.error(`\nRefusing to run.\n\n${e.message}\n`)
  else console.error(e.message)
  process.exitCode = 1
})
