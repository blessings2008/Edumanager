-- Supabase Auth identity mapping and read-only tenant access for the API.
-- All requests use a verified end-user access token and Supabase RLS.
-- No service-role or database-password credential is required by the API.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS auth_user_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS users_auth_user_id_unique_idx
  ON public.users (auth_user_id)
  WHERE auth_user_id IS NOT NULL;

DROP POLICY IF EXISTS school_memberships_active_self_read ON public.school_memberships;

CREATE POLICY users_authenticated_self_read
  ON public.users
  FOR SELECT
  TO authenticated
  USING (auth_user_id = (SELECT auth.uid()));

CREATE POLICY school_memberships_authenticated_self_read
  ON public.school_memberships
  FOR SELECT
  TO authenticated
  USING (
    status = 'active'
    AND user_id IN (
      SELECT u.id
      FROM public.users AS u
      WHERE u.auth_user_id = (SELECT auth.uid())
        AND u.status = 'active'
    )
  );

CREATE POLICY schools_authenticated_active_member_read
  ON public.schools
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.school_memberships AS membership
      WHERE membership.school_id = schools.id
        AND membership.status = 'active'
        AND membership.user_id IN (
          SELECT u.id
          FROM public.users AS u
          WHERE u.auth_user_id = (SELECT auth.uid())
            AND u.status = 'active'
        )
    )
  );

REVOKE ALL ON TABLE public.users, public.schools, public.school_memberships FROM anon;
GRANT SELECT ON TABLE public.users, public.schools, public.school_memberships TO authenticated;

-- Other tables remain inaccessible until their own role- and relationship-
-- scoped policies are implemented. This migration intentionally grants no
-- write permissions and creates no public signup or user-provisioning path.
