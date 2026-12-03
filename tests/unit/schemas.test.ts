import { describe, it, expect } from 'vitest'
import { intakeSchema } from '#shared/schemas/intake'
import { createPatientSchema, patientSearchSchema } from '#shared/schemas/patient'
import { createAppointmentSchema, APPOINTMENT_DURATIONS } from '#shared/schemas/appointment'
import { summaryResultSchema } from '#shared/schemas/summary'
import { providerHoursWeekSchema } from '#shared/schemas/providerHours'

const UUID = '00000000-0000-4000-8000-000000000000'

// Minimum viable intake — every test below varies one thing from this.
const baseIntake = {
  firstName: 'Rosa',
  lastName: 'Delgado',
  dateOfBirth: '1990-04-12',
}

describe('intakeSchema', () => {
  it('accepts a minimal valid intake', () => {
    const r = intakeSchema.safeParse(baseIntake)
    expect(r.success).toBe(true)
  })

  it('defaults the tag lists to empty arrays rather than undefined', () => {
    const r = intakeSchema.parse(baseIntake)
    expect(r.allergies).toEqual([])
    expect(r.conditions).toEqual([])
    expect(r.medications).toEqual([])
  })

  it('trims whitespace from names', () => {
    const r = intakeSchema.parse({ ...baseIntake, firstName: '  Rosa  ' })
    expect(r.firstName).toBe('Rosa')
  })

  it('rejects a name that is only whitespace', () => {
    const r = intakeSchema.safeParse({ ...baseIntake, firstName: '   ' })
    expect(r.success).toBe(false)
  })

  it('rejects a missing last name', () => {
    const { lastName, ...withoutLastName } = baseIntake
    expect(intakeSchema.safeParse(withoutLastName).success).toBe(false)
  })

  // Clinically meaningful: a future DOB is always a data-entry error.
  it('rejects a date of birth in the future', () => {
    const nextYear = new Date()
    nextYear.setFullYear(nextYear.getFullYear() + 1)
    const r = intakeSchema.safeParse({ ...baseIntake, dateOfBirth: nextYear.toISOString().slice(0, 10) })
    expect(r.success).toBe(false)
  })

  it('rejects a malformed date of birth', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, dateOfBirth: '12/04/1990' }).success).toBe(false)
  })

  it('accepts a blank email as "not provided"', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, email: '' }).success).toBe(true)
  })

  it('rejects a malformed email', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, email: 'rosa@' }).success).toBe(false)
  })

  it('accepts a blank providerId as "no preference"', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, providerId: '' }).success).toBe(true)
  })

  it('rejects a providerId that is not a uuid', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, providerId: 'dr-riya' }).success).toBe(false)
  })

  it('caps the number of tags in a list', () => {
    const tooMany = Array.from({ length: 51 }, (_, i) => `allergy-${i}`)
    expect(intakeSchema.safeParse({ ...baseIntake, allergies: tooMany }).success).toBe(false)
  })

  it('rejects an empty string inside a tag list', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, allergies: [''] }).success).toBe(false)
  })

  it('caps symptoms length', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, symptoms: 'x'.repeat(2001) }).success).toBe(false)
  })

  it('caps the raw transcript length', () => {
    expect(intakeSchema.safeParse({ ...baseIntake, rawTranscript: 'x'.repeat(20001) }).success).toBe(false)
  })
})

describe('createPatientSchema', () => {
  it('accepts a valid new patient', () => {
    expect(createPatientSchema.safeParse(baseIntake).success).toBe(true)
  })

  it('rejects a future date of birth', () => {
    const next = new Date()
    next.setFullYear(next.getFullYear() + 1)
    expect(
      createPatientSchema.safeParse({ ...baseIntake, dateOfBirth: next.toISOString().slice(0, 10) }).success,
    ).toBe(false)
  })
})

describe('patientSearchSchema — returning-patient recognition', () => {
  // Matching is deliberately exact on name + DOB: a fuzzy match that merged
  // two different patients would be a clinical safety problem.
  it('accepts an exact name + date-of-birth lookup', () => {
    expect(patientSearchSchema.safeParse(baseIntake).success).toBe(true)
  })

  it('requires all three fields', () => {
    expect(patientSearchSchema.safeParse({ firstName: 'Rosa', lastName: 'Delgado' }).success).toBe(false)
  })

  it('trims surrounding whitespace so a stray space still matches', () => {
    const r = patientSearchSchema.parse({ ...baseIntake, lastName: ' Delgado ' })
    expect(r.lastName).toBe('Delgado')
  })

  it('rejects an empty name', () => {
    expect(patientSearchSchema.safeParse({ ...baseIntake, firstName: '' }).success).toBe(false)
  })
})

describe('createAppointmentSchema', () => {
  const base = { patientId: UUID, scheduledAt: '2026-12-07T14:00:00.000Z' }

  it('accepts a valid booking', () => {
    expect(createAppointmentSchema.safeParse(base).success).toBe(true)
  })

  it('defaults the duration when omitted', () => {
    const r = createAppointmentSchema.parse(base)
    expect(APPOINTMENT_DURATIONS).toContain(r.durationMinutes)
  })

  it.each([...APPOINTMENT_DURATIONS])('accepts the offered duration %i', (minutes) => {
    expect(createAppointmentSchema.safeParse({ ...base, durationMinutes: minutes }).success).toBe(true)
  })

  it('rejects a duration that is not one of the offered lengths', () => {
    expect(createAppointmentSchema.safeParse({ ...base, durationMinutes: 37 }).success).toBe(false)
  })

  it('rejects a negative duration', () => {
    expect(createAppointmentSchema.safeParse({ ...base, durationMinutes: -30 }).success).toBe(false)
  })

  it('rejects a non-ISO scheduledAt', () => {
    expect(createAppointmentSchema.safeParse({ ...base, scheduledAt: 'next tuesday' }).success).toBe(false)
  })

  it('rejects a patientId that is not a uuid', () => {
    expect(createAppointmentSchema.safeParse({ ...base, patientId: '42' }).success).toBe(false)
  })

  it('accepts a blank providerId, meaning the unassigned pool', () => {
    expect(createAppointmentSchema.safeParse({ ...base, providerId: '' }).success).toBe(true)
  })
})

describe('summaryResultSchema — AI response validation', () => {
  const valid = {
    summaryText: '36-year-old with a lower molar ache.',
    structured: {
      chiefComplaint: 'Molar pain',
      allergies: ['Ibuprofen'],
      medications: [],
      conditions: [],
      riskFlags: ['NSAID allergy'],
      recommendations: ['Avoid NSAIDs'],
    },
  }

  it('accepts a well-formed model response', () => {
    expect(summaryResultSchema.safeParse(valid).success).toBe(true)
  })

  // The model is a third party and can return anything; these are the shapes
  // that must be caught before they reach the database or the UI.
  it('rejects an empty summaryText', () => {
    expect(summaryResultSchema.safeParse({ ...valid, summaryText: '' }).success).toBe(false)
  })

  it('rejects a missing structured block', () => {
    expect(summaryResultSchema.safeParse({ summaryText: 'ok' }).success).toBe(false)
  })

  it('rejects riskFlags returned as a string instead of an array', () => {
    const bad = { ...valid, structured: { ...valid.structured, riskFlags: 'NSAID allergy' } }
    expect(summaryResultSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a structured block missing a required key', () => {
    const { recommendations, ...incomplete } = valid.structured
    expect(summaryResultSchema.safeParse({ ...valid, structured: incomplete }).success).toBe(false)
  })

  it('rejects an entirely empty object', () => {
    expect(summaryResultSchema.safeParse({}).success).toBe(false)
  })
})

describe('providerHoursWeekSchema', () => {
  it('accepts a valid week', () => {
    const r = providerHoursWeekSchema.safeParse({
      days: [{ weekday: 1, startMinute: 540, endMinute: 780 }],
    })
    expect(r.success).toBe(true)
  })

  it('accepts an empty week, meaning "fall back to practice-wide hours"', () => {
    expect(providerHoursWeekSchema.safeParse({ days: [] }).success).toBe(true)
  })

  it('rejects an end time at or before the start time', () => {
    expect(
      providerHoursWeekSchema.safeParse({ days: [{ weekday: 1, startMinute: 780, endMinute: 540 }] }).success,
    ).toBe(false)
    expect(
      providerHoursWeekSchema.safeParse({ days: [{ weekday: 1, startMinute: 540, endMinute: 540 }] }).success,
    ).toBe(false)
  })

  it('rejects the same weekday appearing twice', () => {
    const r = providerHoursWeekSchema.safeParse({
      days: [
        { weekday: 1, startMinute: 540, endMinute: 660 },
        { weekday: 1, startMinute: 700, endMinute: 780 },
      ],
    })
    expect(r.success).toBe(false)
  })

  it('rejects a weekday outside 0–6', () => {
    expect(
      providerHoursWeekSchema.safeParse({ days: [{ weekday: 7, startMinute: 540, endMinute: 780 }] }).success,
    ).toBe(false)
  })

  it('rejects more than seven days', () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({ weekday: i % 7, startMinute: 540, endMinute: 780 }))
    expect(providerHoursWeekSchema.safeParse({ days: eight }).success).toBe(false)
  })
})
