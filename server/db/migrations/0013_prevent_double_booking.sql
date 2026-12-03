-- Custom SQL migration file, put your code below! --

-- Make double-booking impossible at the database level.
--
-- The handler checks for a clash with a SELECT and then INSERTs. Those are two
-- statements with no lock between them, so two requests for the same slot can
-- both pass the check and both insert — a double-click on "Book" is enough.
-- The application check stays (it is what produces the friendly message naming
-- the clash), but it cannot be the guarantee.
--
-- An exclusion constraint is the guarantee: Postgres itself refuses any two
-- rows for the same dentist whose time ranges overlap, no matter which client
-- or connection they arrive on.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- `=` on provider_id needs btree_gist; `&&` on the range is native GiST.
--
-- The range is half-open, [start, end), which is exactly the rule the app
-- applies: back-to-back appointments touch but do not overlap, and must stay
-- bookable.
--
-- Partial, because only some rows compete for a chair:
--   * provider_id IS NULL  — the unassigned pool is not a single chair.
--   * scheduled_at IS NULL — a walk-in checked straight in holds no slot.
--   * cancelled / no_show / done — these free the slot or are in the past.
--
-- `tsrange` over UTC, not `tstzrange`, and that is not cosmetic. An index
-- expression must be IMMUTABLE, and `timestamptz + interval` is only STABLE:
-- it consults the session TimeZone to decide what "+ 30 minutes" means across
-- a DST boundary, so Postgres refuses it outright ("functions in index
-- expression must be marked IMMUTABLE"). Pinning the zone with
-- `AT TIME ZONE 'UTC'` yields a plain `timestamp`, whose `+ interval` IS
-- immutable. Both rows are normalised the same way, so overlap in UTC is
-- overlap in real time — the comparison is unchanged.
ALTER TABLE public.visits
  ADD CONSTRAINT visits_no_double_booking
  EXCLUDE USING gist (
    provider_id WITH =,
    tsrange(
      (scheduled_at AT TIME ZONE 'UTC'),
      (scheduled_at AT TIME ZONE 'UTC') + make_interval(mins => duration_minutes)
    ) WITH &&
  )
  WHERE (
    provider_id IS NOT NULL
    AND scheduled_at IS NOT NULL
    AND status IN ('scheduled', 'checked_in', 'in_progress')
  );
