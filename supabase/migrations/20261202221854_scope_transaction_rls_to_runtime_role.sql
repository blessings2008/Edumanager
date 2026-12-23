-- Narrow the transaction-local policies to a dedicated NOLOGIN role.
-- Supabase Data API users are governed by the separate auth.uid()-based
-- policies. This avoids PUBLIC policies overlapping with authenticated reads.

DO $role$
DECLARE
  existing_role record;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
  INTO existing_role
  FROM pg_catalog.pg_roles
  WHERE rolname = 'edumanager_runtime';

  IF NOT FOUND THEN
    EXECUTE 'CREATE ROLE edumanager_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  ELSIF existing_role.rolcanlogin
    OR existing_role.rolsuper
    OR existing_role.rolcreatedb
    OR existing_role.rolcreaterole
    OR existing_role.rolreplication
    OR existing_role.rolbypassrls THEN
    RAISE EXCEPTION 'edumanager_runtime exists with unsafe role attributes';
  END IF;
END
$role$;

DO $policies$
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
      'DROP POLICY IF EXISTS %I ON public.%I',
      table_name || '_active_member_tenant',
      table_name
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO edumanager_runtime
        USING (
          school_id = NULLIF((SELECT pg_catalog.current_setting(''app.school_id'', true)), '''')::uuid
          AND EXISTS (
            SELECT 1
            FROM public.school_memberships AS membership
            WHERE membership.school_id = %I.school_id
              AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting(''app.user_id'', true)), '''')::uuid
              AND membership.status = ''active''
          )
        )
        WITH CHECK (
          school_id = NULLIF((SELECT pg_catalog.current_setting(''app.school_id'', true)), '''')::uuid
          AND EXISTS (
            SELECT 1
            FROM public.school_memberships AS membership
            WHERE membership.school_id = %I.school_id
              AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting(''app.user_id'', true)), '''')::uuid
              AND membership.status = ''active''
          )
        )',
      table_name || '_active_member_tenant',
      table_name,
      table_name,
      table_name
    );
  END LOOP;
END
$policies$;

DROP POLICY IF EXISTS school_memberships_transaction_context_read
  ON public.school_memberships;

CREATE POLICY school_memberships_transaction_context_read
  ON public.school_memberships
  FOR SELECT
  TO edumanager_runtime
  USING (
    user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
    AND school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND status = 'active'
  );
