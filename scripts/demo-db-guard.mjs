/**
 * Decides whether the demo seed is allowed to run, and against what.
 *
 * Kept separate from seed-demo.mjs, and pure, so it can be unit tested without
 * a database and without running the seed.
 *
 * The problem it exists for: this project has ONE Supabase project backing
 * production, development and the demo. `seed-demo.mjs` used to read
 * `DATABASE_URL` directly, which meant `npm run seed:clear` in a shell that
 * happened to have production credentials exported would delete twelve
 * patients and everything attached to them from the live database. Nothing
 * stood between a muscle-memory command and that outcome.
 *
 * So the seed now reads `DEMO_DATABASE_URL` — a variable nobody has set by
 * accident — and never falls back to `DATABASE_URL`.
 */

export class DemoDbRefusal extends Error {
  constructor(message) {
    super(message)
    this.name = 'DemoDbRefusal'
  }
}

const ACK = 'i-understand-this-is-not-a-throwaway-database'

/** Hosts we treat as a throwaway: a local container, nothing else. */
function isLocal(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'
}

/**
 * Resolve the database the demo seed may write to.
 *
 * @param {Record<string, string | undefined>} env  usually process.env
 * @returns {{ url: string, host: string, local: boolean }}
 * @throws {DemoDbRefusal} with an explanation written for whoever hit it
 */
export function resolveDemoDatabaseUrl(env = {}) {
  const demo = env.DEMO_DATABASE_URL

  if (!demo) {
    throw new DemoDbRefusal(
      [
        'DEMO_DATABASE_URL is not set, so the demo seed will not run.',
        '',
        'This script creates and deletes patient records. It deliberately does NOT',
        'fall back to DATABASE_URL, because this project points production, local',
        'development and the demo at one Supabase database — and a seed:clear against',
        'that one removes twelve patients and every visit, intake, consent and summary',
        'attached to them.',
        '',
        'To seed a throwaway database (the safe option):',
        '',
        '    npm run test:db:up',
        '    DEMO_DATABASE_URL="$(node scripts/test-db.mjs url)" npm run seed',
        '',
        'To seed a real, separate demo Supabase project, put its connection string in',
        '.env as DEMO_DATABASE_URL — not DATABASE_URL:',
        '',
        '    DEMO_DATABASE_URL=postgresql://...  # a project that is NOT production',
        '',
        'If you genuinely mean to seed the shared production/demo database, you have',
        'to say so explicitly — see the message you get when you set DEMO_DATABASE_URL',
        'to a remote host.',
      ].join('\n'),
    )
  }

  let parsed
  try {
    parsed = new URL(demo)
  } catch {
    throw new DemoDbRefusal(`DEMO_DATABASE_URL is not a valid URL: ${String(demo).slice(0, 12)}…`)
  }

  const host = parsed.hostname
  const local = isLocal(host)
  const acknowledged = env.DEMO_DB_ACK === ACK

  // Same string as the app's own URL: unambiguous, and always needs saying so.
  if (env.DATABASE_URL && env.DATABASE_URL === demo && !acknowledged) {
    throw new DemoDbRefusal(
      [
        'DEMO_DATABASE_URL is identical to DATABASE_URL.',
        '',
        'That is the database the deployed app uses. Seeding replaces the demo',
        'patients; clearing deletes them and everything attached to them.',
        '',
        'If that is really what you want, say so explicitly:',
        '',
        `    DEMO_DB_ACK=${ACK} npm run seed`,
        '',
        'Otherwise point DEMO_DATABASE_URL at a throwaway:',
        '',
        '    npm run test:db:up',
        '    DEMO_DATABASE_URL="$(node scripts/test-db.mjs url)" npm run seed',
      ].join('\n'),
    )
  }

  // Any non-local host could be production. The script cannot tell a staging
  // Supabase project from the live one, so it asks rather than guesses.
  if (!local && !acknowledged) {
    throw new DemoDbRefusal(
      [
        `DEMO_DATABASE_URL points at a remote host (${host}).`,
        '',
        'This script cannot tell a separate demo project from the live one, and the',
        'difference matters: seeding replaces records, clearing deletes them.',
        '',
        'If that host really is a throwaway or a dedicated demo project, confirm it:',
        '',
        `    DEMO_DB_ACK=${ACK} npm run seed`,
        '',
        'If you only wanted demo data to look at locally:',
        '',
        '    npm run test:db:up',
        '    DEMO_DATABASE_URL="$(node scripts/test-db.mjs url)" npm run seed',
      ].join('\n'),
    )
  }

  return { url: demo, host, local }
}

/** One line naming what is about to be written to. Never prints credentials. */
export function describeTarget({ host, local }) {
  return local
    ? `Target: local throwaway database at ${host}.`
    : `Target: REMOTE database at ${host} — acknowledged with DEMO_DB_ACK.`
}

export const DEMO_DB_ACK_VALUE = ACK
