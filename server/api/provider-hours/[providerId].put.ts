import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { profiles, providerHours } from '../../db/schema'
import { providerHoursWeekSchema } from '#shared/schemas/providerHours'
import { logAudit } from '../../utils/audit'
import { serverSupabaseUser } from '#supabase/server'

// Matches the provider_hours write policies in migration 0012.
const CAN_EDIT = ['admin']

export default defineEventHandler(async (event) => {
  const claims = await serverSupabaseUser(event)
  const userId = claims?.sub
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (!CAN_EDIT.includes(profile.role)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })

  const id = z.uuid().safeParse(getRouterParam(event, 'providerId'))
  if (!id.success) throw createError({ statusCode: 400, statusMessage: 'Valid provider id is required' })

  // Only a dentist occupies a chair, so only a dentist has working hours.
  const [target] = await db
    .select({ id: profiles.id, role: profiles.role, fullName: profiles.fullName })
    .from(profiles)
    .where(eq(profiles.id, id.data))
    .limit(1)
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Provider not found' })
  if (target.role !== 'dentist') {
    throw createError({ statusCode: 400, statusMessage: 'Only dentists have working hours' })
  }

  const parsed = providerHoursWeekSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Validation failed',
      data: z.flattenError(parsed.error),
    })
  }
  const { days } = parsed.data

  // The whole week is replaced at once: a weekday left out of the payload is a
  // day off, so delete-then-insert is the operation, and it has to be atomic or
  // a failed insert would leave the dentist with no hours at all.
  await db.transaction(async (tx) => {
    await tx.delete(providerHours).where(eq(providerHours.providerId, id.data))
    if (days.length) {
      await tx.insert(providerHours).values(
        days.map((d) => ({
          providerId: id.data,
          weekday: d.weekday,
          startMinute: d.startMinute,
          endMinute: d.endMinute,
        })),
      )
    }
  })

  await logAudit({
    actorId: userId,
    action: 'update',
    entityType: 'provider_hours',
    entityId: id.data,
    metadata: { provider: target.fullName, daysConfigured: days.length },
  })

  return { providerId: id.data, days }
})
