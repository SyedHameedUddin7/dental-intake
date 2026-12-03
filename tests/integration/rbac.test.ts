/**
 * The authorisation matrix, asserted route by route.
 *
 * CLAUDE.md states the rule this file enforces: the server API connects with a
 * privileged role that BYPASSES RLS, so the RLS policies protect only the
 * browser key. For an endpoint, the role check in the handler is the entire
 * protection — "a missing role check in a handler is a real hole". A new
 * handler that forgets its gate should fail here rather than in production.
 *
 * Every route is exercised three ways: no session, a session with no profile
 * row (the "authenticated but unprovisioned" case `useProfile` depends on),
 * and each role that must be refused.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { callHandler } from '../support/api'
import { actAs } from '../support/stubs/supabase-server'
import { closeDb, makePatient, makeProfile, resetTables, sql } from '../support/db'

type Role = 'admin' | 'front_desk' | 'dentist'
const ALL_ROLES: Role[] = ['admin', 'front_desk', 'dentist']

type Route = {
  name: string
  load: () => Promise<{ default: Parameters<typeof callHandler>[0] }>
  route?: string
  method?: 'get' | 'post' | 'put' | 'patch' | 'delete'
  path?: () => string
  allow: Role[]
  body?: unknown
  query?: Record<string, string>
}

// Mirrors the CAN_* constant in each handler. Kept as an explicit table on
// purpose: if someone widens a handler's list, this file has to change too,
// which makes the widening visible in review.
const ROUTES: Route[] = [
  { name: 'GET  /api/me', load: () => import('../../server/api/me.get'), allow: ALL_ROLES },
  { name: 'GET  /api/patients', load: () => import('../../server/api/patients.get'), allow: ALL_ROLES },
  { name: 'POST /api/patients', load: () => import('../../server/api/patients.post'), method: 'post', allow: ['admin', 'front_desk'], body: {} },
  { name: 'GET  /api/patients/search', load: () => import('../../server/api/patients/search.get'), allow: ['admin', 'front_desk'] },
  { name: 'GET  /api/appointments', load: () => import('../../server/api/appointments.get'), allow: ALL_ROLES },
  { name: 'POST /api/appointments', load: () => import('../../server/api/appointments.post'), method: 'post', allow: ['admin', 'front_desk'], body: {} },
  { name: 'GET  /api/visits', load: () => import('../../server/api/visits.get'), allow: ALL_ROLES },
  { name: 'GET  /api/providers', load: () => import('../../server/api/providers.get'), allow: ['admin', 'front_desk'] },
  { name: 'GET  /api/recalls', load: () => import('../../server/api/recalls.get'), allow: ['admin', 'front_desk'] },
  { name: 'GET  /api/provider-hours', load: () => import('../../server/api/provider-hours.get'), allow: ALL_ROLES },
  { name: 'GET  /api/audit', load: () => import('../../server/api/audit.get'), allow: ['admin'] },
  { name: 'GET  /api/staff', load: () => import('../../server/api/staff.get'), allow: ['admin'] },
  { name: 'POST /api/staff', load: () => import('../../server/api/staff.post'), method: 'post', allow: ['admin'], body: {} },
  { name: 'POST /api/intake', load: () => import('../../server/api/intake.post'), method: 'post', allow: ['admin', 'front_desk'], body: {} },
  { name: 'POST /api/summaries', load: () => import('../../server/api/summaries.post'), method: 'post', allow: ['admin', 'dentist'], body: {} },
  { name: 'POST /api/voice', load: () => import('../../server/api/voice.post'), method: 'post', allow: ['admin', 'front_desk'] },
]

// Routes with a path parameter, handled separately so the id is a real one.
const PARAM_ROUTES: Route[] = [
  { name: 'GET  /api/patients/:id', load: () => import('../../server/api/patients/[id].get'), route: '/api/patients/:id', path: () => `/api/patients/${patientId}`, allow: ALL_ROLES },
  { name: 'GET  /api/patients/:id/consents', load: () => import('../../server/api/patients/[id]/consents.get'), route: '/api/patients/:id/consents', path: () => `/api/patients/${patientId}/consents`, allow: ALL_ROLES },
  { name: 'POST /api/patients/:id/consents', load: () => import('../../server/api/patients/[id]/consents.post'), route: '/api/patients/:id/consents', path: () => `/api/patients/${patientId}/consents`, method: 'post', allow: ['admin', 'front_desk'], body: {} },
  { name: 'GET  /api/patients/:id/consents/:consentId', load: () => import('../../server/api/patients/[id]/consents/[consentId].get'), route: '/api/patients/:id/consents/:consentId', path: () => `/api/patients/${patientId}/consents/${patientId}`, allow: ALL_ROLES },
  { name: 'PATCH /api/patients/:id/insurance', load: () => import('../../server/api/patients/[id]/insurance.patch'), route: '/api/patients/:id/insurance', path: () => `/api/patients/${patientId}/insurance`, method: 'patch', allow: ['admin', 'front_desk'], body: {} },
  { name: 'POST /api/patients/:id/insurance-card', load: () => import('../../server/api/patients/[id]/insurance-card.post'), route: '/api/patients/:id/insurance-card', path: () => `/api/patients/${patientId}/insurance-card`, method: 'post', allow: ['admin', 'front_desk'] },
  { name: 'PUT  /api/provider-hours/:providerId', load: () => import('../../server/api/provider-hours/[providerId].put'), route: '/api/provider-hours/:providerId', path: () => `/api/provider-hours/${dentistId}`, method: 'put', allow: ['admin'], body: {} },
  { name: 'PATCH /api/visits/:id', load: () => import('../../server/api/visits/[id].patch'), route: '/api/visits/:id', path: () => `/api/visits/${visitId}`, method: 'patch', allow: ALL_ROLES, body: {} },
  { name: 'PATCH /api/visits/:id/notes', load: () => import('../../server/api/visits/[id]/notes.patch'), route: '/api/visits/:id/notes', path: () => `/api/visits/${visitId}/notes`, method: 'patch', allow: ['admin', 'dentist'], body: {} },
  { name: 'DELETE /api/staff/:id', load: () => import('../../server/api/staff/[id].delete'), route: '/api/staff/:id', path: () => `/api/staff/${dentistId}`, method: 'delete', allow: ['admin'] },
]

const users: Record<Role, string> = { admin: '', front_desk: '', dentist: '' }
// A user that authenticates but has no profiles row — the real "invited but
// not provisioned" state, which must read as 404, never as a silent allow.
const ORPHAN = '00000000-0000-4000-8000-0000000000ff'
let patientId = ''
let dentistId = ''
let visitId = ''

beforeAll(async () => {
  await resetTables()
  users.admin = await makeProfile('admin', 'Test Admin')
  users.front_desk = await makeProfile('front_desk', 'Test Front Desk')
  users.dentist = await makeProfile('dentist', 'Dr Test')
  dentistId = users.dentist
  patientId = await makePatient('Rbac', 'Tester')
  const [v] = await sql`INSERT INTO public.visits (patient_id, status) VALUES (${patientId}, 'scheduled') RETURNING id`
  visitId = v!.id as string
})

afterAll(closeDb)

async function call(r: Route) {
  const mod = await r.load()
  return callHandler(mod.default, {
    route: r.route,
    path: r.path?.(),
    method: r.method,
    body: r.body,
    query: r.query,
  })
}

describe.each([...ROUTES, ...PARAM_ROUTES])('$name', (r) => {
  it('401s with no session', async () => {
    actAs(null)
    expect((await call(r)).status).toBe(401)
  })

  it('404s for an authenticated user with no profile', async () => {
    actAs(ORPHAN)
    const res = await call(r)
    // Load-bearing: useProfile reads 404 as "authenticated but unprovisioned"
    // and shows that in the UI; any other status reads as a transient failure.
    expect(res.status).toBe(404)
    expect(res.statusMessage).toBe('Profile not found')
  })

  const denied = ALL_ROLES.filter((role) => !r.allow.includes(role))
  if (denied.length) {
    it.each(denied)('403s for %s', async (role) => {
      actAs(users[role])
      const res = await call(r)
      expect(res.status).toBe(403)
      expect(res.statusMessage).toBe('Forbidden')
    })
  }

  it.each(r.allow)('does not 401/403 for %s', async (role) => {
    actAs(users[role])
    const res = await call(r)
    // An allowed role may still get a 400 (empty body) or 404 (missing row) —
    // what matters is that it is never turned away at the gate.
    expect([401, 403]).not.toContain(res.status)
  })
})

describe('the gate itself', () => {
  it('covers every route under server/api', async () => {
    const { readdirSync, statSync } = await import('node:fs')
    const { join } = await import('node:path')
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((e) => {
        const p = join(dir, e)
        return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
      })
    const onDisk = walk('server/api').length
    // If this fails, a route was added without a row in the matrix above.
    expect(ROUTES.length + PARAM_ROUTES.length).toBe(onDisk)
  })
})
