// A patient is "due for recall" when their last visit is older than this window
// and they have no upcoming appointment booked.
export const RECALL_MONTHS = 6

/**
 * The cutoff a last-visit date must fall before to count as overdue.
 * Pure, so the rule can be tested without a database — the SQL in
 * recalls.get.ts applies the same comparison.
 */
export function recallCutoff(now: Date, months: number = RECALL_MONTHS): Date {
  const cutoff = new Date(now)
  cutoff.setMonth(cutoff.getMonth() - months)
  return cutoff
}

/**
 * Due for recall when the last visit predates the cutoff AND nothing is
 * already booked ahead. The second half is what makes a recall disappear the
 * moment the front desk books the patient in.
 */
export function isRecallDue(params: {
  lastVisitAt: Date | null
  hasUpcomingAppointment: boolean
  cutoff: Date
}): boolean {
  if (!params.lastVisitAt) return false
  if (params.hasUpcomingAppointment) return false
  return params.lastVisitAt < params.cutoff
}

export type RecallPatient = {
  id: string
  firstName: string
  lastName: string
  phone: string | null
  email: string | null
  lastVisitAt: string
}
