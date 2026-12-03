import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { patients, intakeSubmissions, visits, profiles } from '../db/schema'
import { intakeSchema } from '#shared/schemas/intake'
import { logAudit } from '../utils/audit'
import { serverSupabaseUser } from '#supabase/server'

const CAN_CREATE = ['admin', 'front_desk']

export default defineEventHandler(async (event) => {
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
  if (!CAN_CREATE.includes(profile.role)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  const parsed = intakeSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Validation failed',
      data: z.flattenError(parsed.error),
    })
  }
  const input = parsed.data

  // Create (or reuse) the patient and their intake record atomically.
  const result = await db.transaction(async (tx) => {
    let patientId = input.patientId ?? null

    if (patientId) {
      // Returning patient: reuse the record and refresh contact details in case
      // the front desk corrected anything. Verify it exists first.
      const [existing] = await tx
        .update(patients)
        .set({
          firstName: input.firstName,
          lastName: input.lastName,
          dateOfBirth: input.dateOfBirth,
          phone: input.phone || null,
          email: input.email || null,
          insuranceProvider: input.insuranceProvider || null,
          insuranceMemberId: input.insuranceMemberId || null,
          updatedAt: new Date(),
        })
        .where(eq(patients.id, patientId))
        .returning({ id: patients.id })
      if (!existing) throw createError({ statusCode: 404, statusMessage: 'Patient not found' })
    } else {
      const [patient] = await tx
        .insert(patients)
        .values({
          firstName: input.firstName,
          lastName: input.lastName,
          dateOfBirth: input.dateOfBirth,
          phone: input.phone || null,
          email: input.email || null,
          insuranceProvider: input.insuranceProvider || null,
          insuranceMemberId: input.insuranceMemberId || null,
          createdBy: userId,
        })
        .returning({ id: patients.id })
      // `.returning()` is typed as an array, so the row is optional to the
      // compiler. An insert that returns nothing would otherwise surface as
      // "cannot read property 'id' of undefined" further down.
      if (!patient) throw createError({ statusCode: 500, statusMessage: 'Failed to create patient' })
      patientId = patient.id
    }

    // Check the patient in: a visit makes them appear on the live status board.
    // An optional preferred dentist assigns the visit up front; otherwise it
    // stays in the unassigned pool for any dentist to claim.
    const [visit] = await tx
      .insert(visits)
      .values({
        patientId,
        status: 'checked_in',
        reason: input.symptoms || null,
        providerId: input.providerId || null,
        checkedInAt: new Date(),
      })
      .returning({ id: visits.id })
    if (!visit) throw createError({ statusCode: 500, statusMessage: 'Failed to create visit' })

    const [intake] = await tx
      .insert(intakeSubmissions)
      .values({
        patientId,
        visitId: visit.id,
        source: input.rawTranscript ? 'voice' : 'form',
        allergies: input.allergies,
        conditions: input.conditions,
        medications: input.medications,
        symptoms: input.symptoms || null,
        rawTranscript: input.rawTranscript || null,
      })
      .returning({ id: intakeSubmissions.id })
    if (!intake) throw createError({ statusCode: 500, statusMessage: 'Failed to record intake' })

    return { patientId, intakeId: intake.id, visitId: visit.id }
  })

  await logAudit({
    actorId: userId,
    action: input.patientId ? 'update' : 'create',
    entityType: 'patient',
    entityId: result.patientId,
    metadata: { visitId: result.visitId, source: input.rawTranscript ? 'voice' : 'form' },
  })

  setResponseStatus(event, 201)
  return result
})
