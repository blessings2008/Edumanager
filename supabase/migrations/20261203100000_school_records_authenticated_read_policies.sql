-- Read-only school-record access for verified school administrators.
-- The existing transaction-local policies remain available to a future
-- server-only PostgreSQL runtime. Supabase Data API users receive SELECT only.
-- Teachers, students and guardians are intentionally excluded until their
-- class/student-specific relationship policies are implemented.

DO $migration$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'academic_years',
    'academic_terms',
    'school_classes',
    'students',
    'guardians',
    'student_guardians',
    'class_enrolments'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (
        EXISTS (
          SELECT 1
          FROM public.school_memberships AS membership
          JOIN public.users AS app_user ON app_user.id = membership.user_id
          WHERE membership.school_id = %I.school_id
            AND membership.status = ''active''
            AND membership.role IN (''school_owner'', ''school_admin'', ''school_staff'')
            AND app_user.status = ''active''
            AND app_user.auth_user_id = (SELECT auth.uid())
        )
      )',
      table_name || '_authenticated_admin_read',
      table_name,
      table_name
    );
  END LOOP;
END
$migration$;

DROP POLICY IF EXISTS school_memberships_active_self_read ON public.school_memberships;

-- Preserve the transaction-local membership policy for the separately
-- configured server-only PostgreSQL path. PostgREST callers do not set these
-- GUCs, so this policy cannot replace the auth.uid()-based membership policy.
CREATE POLICY school_memberships_transaction_context_read
  ON public.school_memberships
  FOR SELECT
  TO edumanager_runtime
  USING (
    user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
    AND school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND status = 'active'
  );

GRANT SELECT ON TABLE
  public.academic_years,
  public.academic_terms,
  public.school_classes,
  public.students,
  public.guardians,
  public.student_guardians,
  public.class_enrolments
TO authenticated;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
  public.academic_years,
  public.academic_terms,
  public.school_classes,
  public.students,
  public.guardians,
  public.student_guardians,
  public.class_enrolments
FROM anon, authenticated;
