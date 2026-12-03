-- Custom SQL migration file, put your code below! --

-- RLS for provider_hours.
--
-- 0011 is a generated migration, which creates the table but emits no policies,
-- so without this the publishable key that ships to the browser could read and
-- write every dentist's schedule straight through PostgREST. Same model as 0002
-- and 0007: enable RLS, then grant only what a staff role actually needs.

ALTER TABLE public.provider_hours ENABLE ROW LEVEL SECURITY;

-- Any staff member may read working hours — the front desk needs them to book,
-- and a dentist to see their own week. current_user_role() returns NULL for a
-- caller with no profile row, so a bare authenticated token fails closed.
CREATE POLICY "provider_hours_select" ON public.provider_hours
  FOR SELECT TO authenticated
  USING (public.current_user_role() IS NOT NULL);

-- Only admins set hours. Mirrors CAN_EDIT in
-- server/api/provider-hours/[providerId].put.ts, which replaces a dentist's
-- whole week as a delete + insert, so all three write verbs are needed.
CREATE POLICY "provider_hours_insert" ON public.provider_hours
  FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "provider_hours_update" ON public.provider_hours
  FOR UPDATE TO authenticated
  USING (public.current_user_role() = 'admin')
  WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "provider_hours_delete" ON public.provider_hours
  FOR DELETE TO authenticated
  USING (public.current_user_role() = 'admin');
