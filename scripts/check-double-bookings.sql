-- READ ONLY. Pre-flight check before applying migration 0013.
--
-- Run this against the target database BEFORE
-- `0013_prevent_double_booking.sql`. An exclusion constraint cannot be created
-- over rows that already violate it: Postgres aborts the ALTER TABLE with
-- "could not create exclusion constraint", naming one offending pair and
-- stopping there. This lists every pair up front so they can be dealt with
-- deliberately rather than one error message at a time.
--
-- Contains no INSERT, UPDATE, DELETE, ALTER or CREATE. It is a single SELECT
-- and cannot change anything.
--
-- The overlap expression below is a deliberate copy of the constraint's own
-- expression, including the `AT TIME ZONE 'UTC'` normalisation and the partial
-- WHERE clause. If 0013 is ever edited, edit this to match — a pre-flight
-- check that tests something subtly different from the constraint is worse
-- than no check at all, because it reports "all clear" and the migration then
-- fails anyway.
--
--   psql "$DATABASE_URL" -f scripts/check-double-bookings.sql
--
-- No rows returned  -> 0013 will apply cleanly.
-- Rows returned     -> cancel or move one booking in each pair first.

SELECT
  a.id                         AS visit_a,
  b.id                         AS visit_b,
  a.provider_id,
  p.full_name                  AS provider_name,
  a.scheduled_at               AS a_starts,
  a.duration_minutes           AS a_minutes,
  a.status                     AS a_status,
  b.scheduled_at               AS b_starts,
  b.duration_minutes           AS b_minutes,
  b.status                     AS b_status,
  -- How much they actually overlap, which is usually what decides which one moves.
  (
    LEAST(
      a.scheduled_at + make_interval(mins => a.duration_minutes),
      b.scheduled_at + make_interval(mins => b.duration_minutes)
    )
    - GREATEST(a.scheduled_at, b.scheduled_at)
  )                            AS overlap
FROM public.visits a
JOIN public.visits b
  ON  a.provider_id = b.provider_id
  -- a.id < b.id reports each colliding pair once rather than twice, and stops
  -- a row matching itself.
  AND a.id < b.id
  AND tsrange(
        (a.scheduled_at AT TIME ZONE 'UTC'),
        (a.scheduled_at AT TIME ZONE 'UTC') + make_interval(mins => a.duration_minutes)
      )
   && tsrange(
        (b.scheduled_at AT TIME ZONE 'UTC'),
        (b.scheduled_at AT TIME ZONE 'UTC') + make_interval(mins => b.duration_minutes)
      )
LEFT JOIN public.profiles p ON p.id = a.provider_id
-- Mirrors the constraint's partial predicate. Rows outside it never compete
-- for a chair and must not be reported: the unassigned pool is not one chair,
-- a walk-in with no scheduled time holds no slot, and cancelled / no-show /
-- done bookings have freed theirs.
WHERE a.provider_id  IS NOT NULL AND b.provider_id  IS NOT NULL
  AND a.scheduled_at IS NOT NULL AND b.scheduled_at IS NOT NULL
  AND a.status IN ('scheduled', 'checked_in', 'in_progress')
  AND b.status IN ('scheduled', 'checked_in', 'in_progress')
ORDER BY a.provider_id, a.scheduled_at;
