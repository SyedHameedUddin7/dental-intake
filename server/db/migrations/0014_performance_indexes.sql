-- Custom SQL migration file, put your code below! --

-- Indexes for the joins and orderings the app actually performs.
--
-- Until now the only indexes on this schema were primary keys plus two unique
-- constraints. Postgres does NOT index a foreign key automatically, so every
-- join in the app — patient → visits, visit → provider, patient → consents —
-- was a sequential scan over the whole table, and so was every ORDER BY.
--
-- At demo size that is invisible. It stops being invisible at a few thousand
-- visits, and the shape of the problem (a scan per request, growing linearly)
-- is worth fixing before it is urgent rather than after.
--
-- CONCURRENTLY is deliberately NOT used: it cannot run inside a transaction
-- block, and these tables are small enough that the brief lock is irrelevant.
-- On a large production table the right call would be the opposite.

-- visits: the busiest table. Board, schedule and the patient record all read it.
CREATE INDEX IF NOT EXISTS visits_patient_id_idx       ON public.visits (patient_id);
CREATE INDEX IF NOT EXISTS visits_provider_id_idx      ON public.visits (provider_id);

-- appointments.get filters a single local day and orders by start time.
CREATE INDEX IF NOT EXISTS visits_scheduled_at_idx     ON public.visits (scheduled_at);

-- The board orders by coalesce(checked_in_at, scheduled_at) descending and
-- filters on status; this pair covers the common "today's active chairs" read.
CREATE INDEX IF NOT EXISTS visits_status_checked_in_idx
  ON public.visits (status, checked_in_at DESC);

-- recalls.get looks for the most recent visit per patient.
CREATE INDEX IF NOT EXISTS visits_patient_checked_in_idx
  ON public.visits (patient_id, checked_in_at DESC);

-- audit_log: append-only and the fastest-growing table here. audit.get always
-- orders by created_at DESC with a LIMIT, which a descending index serves
-- without sorting at all.
CREATE INDEX IF NOT EXISTS audit_log_created_at_idx    ON public.audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor_id_idx      ON public.audit_log (actor_id, created_at DESC);
-- "Everything that touched this record", the question an audit trail exists to answer.
CREATE INDEX IF NOT EXISTS audit_log_entity_idx        ON public.audit_log (entity_type, entity_id);

-- Per-patient lookups from the patient record.
CREATE INDEX IF NOT EXISTS consents_patient_id_idx     ON public.consents (patient_id, type);
CREATE INDEX IF NOT EXISTS intake_patient_id_idx       ON public.intake_submissions (patient_id);
CREATE INDEX IF NOT EXISTS intake_visit_id_idx         ON public.intake_submissions (visit_id);
CREATE INDEX IF NOT EXISTS ai_summaries_intake_id_idx  ON public.ai_summaries (intake_id);

-- patients: the list orders by last name, and the duplicate check in
-- patients.post looks up the exact (first, last, dob) triple.
CREATE INDEX IF NOT EXISTS patients_name_idx           ON public.patients (last_name, first_name);
CREATE INDEX IF NOT EXISTS patients_identity_idx
  ON public.patients (lower(last_name), lower(first_name), date_of_birth);
