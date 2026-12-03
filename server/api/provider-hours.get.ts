import { eq, inArray, asc } from 'drizzle-orm'
import { db } from '../db'
import { profiles, providerHours } from '../db/schema'
import type { ProviderHours, ProviderHoursDay } from '#shared/schemas/providerHours'
import { serverSupabaseUser } from '#supabase/server'

// Any staff member may read working hours: the front desk books against them
// and a dentist checks their own week. Only admins write them.
const CAN_VIEW = ['admin', 'front_desk', 'dentist']

export default defineEventHandler(async (event): Promise<ProviderHours[]> => {
  const claims = await serverSupabaseUser(event)
  const userId = claims?.sub
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

  // Server is the source of truth for role — never trust the client.
  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (!CAN_VIEW.includes(profile.role)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })

  const dentists = await db
    .select({ id: profiles.id, fullName: profiles.fullName })
    .from(profiles)
    .where(eq(profiles.role, 'dentist'))
    .orderBy(asc(profiles.fullName))
  if (!dentists.length) return []

  const rows = await db
    .select({
      providerId: providerHours.providerId,
      weekday: providerHours.weekday,
      startMinute: providerHours.startMinute,
      endMinute: providerHours.endMinute,
    })
    .from(providerHours)
    .where(
      inArray(
        providerHours.providerId,
        dentists.map((d) => d.id),
      ),
    )
    .orderBy(asc(providerHours.weekday))

  const byProvider = new Map<string, ProviderHoursDay[]>()
  for (const r of rows) {
    const list = byProvider.get(r.providerId) ?? []
    list.push({ weekday: r.weekday, startMinute: r.startMinute, endMinute: r.endMinute })
    byProvider.set(r.providerId, list)
  }

  // A dentist with no rows comes back with an empty `days`, which both the
  // booking check and the admin screen read as "not configured".
  return dentists.map((d) => ({
    providerId: d.id,
    fullName: d.fullName,
    days: byProvider.get(d.id) ?? [],
  }))
})
