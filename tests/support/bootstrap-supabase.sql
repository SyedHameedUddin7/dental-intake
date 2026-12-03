-- Minimal stand-ins for the Supabase-managed objects the migrations depend on.
--
-- The migration history assumes a Supabase database: an `auth` schema with a
-- `users` table, an `auth.uid()` that reads the request's JWT, the
-- `authenticated` and `anon` roles the RLS policies are granted to, and the
-- `supabase_realtime` publication. A vanilla Postgres has none of them, so the
-- migrations cannot run against a plain container without this first.
--
-- This exists so tests run the REAL migrations against a REAL Postgres rather
-- than a hand-maintained copy of the schema that would silently drift.

CREATE SCHEMA IF NOT EXISTS auth;

-- The columns the migration history actually touches. `raw_user_meta_data` and
-- `raw_app_meta_data` are read by the sign-up trigger that 0001 creates, 0008
-- rewrites and 0009 drops. On a fully migrated database the trigger is gone by
-- the end, so nothing reads them — but a database stopped part way through the
-- history still has the trigger live, and inserting a user there fails with
-- "record new has no field raw_user_meta_data" unless they exist. The stand-in
-- should match what the migrations assume, not the narrower subset that happens
-- to work when every migration has been applied.
CREATE TABLE IF NOT EXISTS auth.users (
  id    uuid PRIMARY KEY,
  email text
);

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb DEFAULT '{}'::jsonb;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data  jsonb DEFAULT '{}'::jsonb;

-- In Supabase this reads the verified JWT. Here it reads a GUC, so a test can
-- say "act as this user" with `set local request.jwt.claim.sub = '<uuid>'` and
-- exercise the RLS policies exactly as the browser key would hit them.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon;          EXCEPTION WHEN duplicate_object THEN NULL; END $$;

GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;

DO $$ BEGIN CREATE PUBLICATION supabase_realtime; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Test-only tuning, not a Supabase stand-in.
--
-- The concurrency tests deliberately provoke deadlocks on the double-booking
-- exclusion constraint. Postgres waits `deadlock_timeout` (1s by default)
-- before it even looks for a cycle, which would put a few seconds on every
-- racing round for no extra confidence. Shortening the wait changes only how
-- quickly the cycle is detected — never which transaction wins or which
-- SQLSTATE the loser gets.
ALTER DATABASE postgres SET deadlock_timeout = '50ms';
