-- Move privileged RPC implementations out of the exposed public schema.
-- Public RPC names remain available as SECURITY INVOKER wrappers. The private_rpc
-- schema must remain excluded from Supabase Data API exposed schemas.
CREATE SCHEMA IF NOT EXISTS private_rpc AUTHORIZATION postgres;
ALTER SCHEMA private_rpc OWNER TO postgres;
REVOKE ALL ON SCHEMA private_rpc FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private_rpc TO authenticated, service_role;
REVOKE CREATE ON SCHEMA private_rpc FROM authenticated, service_role;
COMMENT ON SCHEMA private_rpc IS 'Internal SECURITY DEFINER RPC implementations. Do not expose this schema through the Supabase Data API; public SECURITY INVOKER wrappers are the client entrypoints.';

DO $rpc_hardening$
DECLARE
  v_function record;
  v_call_arguments text;
  v_returns_clause text;
  v_options text;
  v_settings text;
  v_body text;
  v_create_sql text;
  v_has_output_arguments boolean;
  v_service_role_execute boolean;
  v_moved_count integer := 0;
BEGIN
  FOR v_function IN
    SELECT
      p.oid,
      p.proname,
      pg_get_function_arguments(p.oid) AS arguments,
      pg_get_function_identity_arguments(p.oid) AS identity_arguments,
      pg_get_function_result(p.oid) AS result_type,
      p.pronargs,
      p.proretset,
      p.proargmodes,
      p.provolatile,
      p.proisstrict,
      p.proparallel,
      p.procost,
      p.prorows,
      p.proconfig,
      p.proleakproof,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.prosecdef
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ORDER BY p.proname, pg_get_function_identity_arguments(p.oid)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_proc existing
      JOIN pg_namespace existing_schema ON existing_schema.oid = existing.pronamespace
      WHERE existing_schema.nspname = 'private_rpc'
        AND existing.proname = v_function.proname
        AND pg_get_function_identity_arguments(existing.oid) = v_function.identity_arguments
    ) THEN
      RAISE EXCEPTION 'Cannot move public RPC %.%: a private_rpc function with the same signature already exists',
        v_function.proname, v_function.identity_arguments;
    END IF;

    SELECT string_agg(format('$%s', argument_number), ', ' ORDER BY argument_number)
    INTO v_call_arguments
    FROM generate_series(1, v_function.pronargs) AS arguments(argument_number);
    v_call_arguments := coalesce(v_call_arguments, '');

    v_has_output_arguments :=
      v_function.proargmodes IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM unnest(v_function.proargmodes) AS argument_modes(mode)
        WHERE argument_modes.mode IN ('o', 'b')
      );

    IF v_has_output_arguments THEN
      -- OUT/INOUT arguments are declared in the argument list; TABLE output columns
      -- are omitted by pg_get_function_arguments and must be declared via RETURNS TABLE.
      v_returns_clause := '';
    ELSE
      v_returns_clause := format('RETURNS %s', v_function.result_type);
    END IF;

    v_options :=
      CASE v_function.provolatile
        WHEN 'i' THEN 'IMMUTABLE'
        WHEN 's' THEN 'STABLE'
        ELSE 'VOLATILE'
      END
      || CASE WHEN v_function.proisstrict THEN ' STRICT' ELSE '' END
      || CASE v_function.proparallel
        WHEN 's' THEN ' PARALLEL SAFE'
        WHEN 'r' THEN ' PARALLEL RESTRICTED'
        ELSE ' PARALLEL UNSAFE'
      END
      || CASE WHEN v_function.proleakproof THEN ' LEAKPROOF' ELSE '' END
      || format(' COST %s', v_function.procost)
      || CASE
        WHEN v_function.proretset THEN format(' ROWS %s', v_function.prorows)
        ELSE ''
      END;

    SELECT string_agg(
      format(
        'SET %I TO %L',
        split_part(setting, '=', 1),
        substring(setting FROM position('=' IN setting) + 1)
      ),
      ' '
    )
    INTO v_settings
    FROM unnest(coalesce(v_function.proconfig, ARRAY[]::text[])) AS settings(setting);

    IF v_settings IS NULL THEN
      v_settings := 'SET search_path TO ' || quote_literal('');
    END IF;

    v_body := CASE
      WHEN v_function.proretset THEN
        format('SELECT * FROM private_rpc.%I(%s)', v_function.proname, v_call_arguments)
      ELSE
        format('SELECT private_rpc.%I(%s)', v_function.proname, v_call_arguments)
    END;

    -- Moving the original function preserves its implementation, owner, and dependencies.
    EXECUTE format(
      'ALTER FUNCTION public.%I(%s) SET SCHEMA private_rpc',
      v_function.proname,
      v_function.identity_arguments
    );

    -- The inner privileged implementation is callable only through the non-exposed schema.
    EXECUTE format(
      'REVOKE ALL ON FUNCTION private_rpc.%I(%s) FROM PUBLIC, anon, authenticated, service_role',
      v_function.proname,
      v_function.identity_arguments
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION private_rpc.%I(%s) TO authenticated',
      v_function.proname,
      v_function.identity_arguments
    );
    IF v_function.service_role_execute THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION private_rpc.%I(%s) TO service_role',
        v_function.proname,
        v_function.identity_arguments
      );
    END IF;

    -- Keep the same PostgREST RPC name and argument contract, but make the public
    -- entrypoint invoker-security. The unchanged private implementation still
    -- performs its existing auth.uid()/school permission/owner checks.
    v_create_sql := format(
      'CREATE FUNCTION public.%I(%s) %s LANGUAGE sql %s SECURITY INVOKER %s AS %L',
      v_function.proname,
      v_function.arguments,
      v_returns_clause,
      v_options,
      v_settings,
      v_body
    );
    EXECUTE v_create_sql;

    EXECUTE format(
      'REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role',
      v_function.proname,
      v_function.identity_arguments
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated',
      v_function.proname,
      v_function.identity_arguments
    );
    IF v_function.service_role_execute THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role',
        v_function.proname,
        v_function.identity_arguments
      );
    END IF;

    v_moved_count := v_moved_count + 1;
  END LOOP;

  IF v_moved_count = 0 THEN
    RAISE EXCEPTION 'Expected authenticated SECURITY DEFINER RPCs in public, but none were moved';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Authenticated SECURITY DEFINER functions remain exposed in public';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'private_rpc'
      AND p.prosecdef
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS settings(setting)
        WHERE setting LIKE 'search_path=%'
      )
  ) THEN
    RAISE EXCEPTION 'A private SECURITY DEFINER RPC is missing its fixed search_path';
  END IF;

  IF has_schema_privilege('anon', 'private_rpc', 'USAGE') THEN
    RAISE EXCEPTION 'anon must not have USAGE on private_rpc';
  END IF;

  RAISE NOTICE 'Moved % authenticated SECURITY DEFINER RPC implementations to private_rpc', v_moved_count;
END
$rpc_hardening$;

-- Cache runtime school context and auth identity once per statement, not once per row.
DO $rls_initplan$
DECLARE
  v_policy record;
  v_using text;
  v_check text;
  v_statement text;
  v_updated_count integer := 0;
BEGIN
  FOR v_policy IN
    SELECT *
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (
        (
          tablename IN (
            'academic_terms',
            'academic_years',
            'class_enrolments',
            'guardians',
            'school_classes',
            'student_guardians',
            'students'
          )
          AND position('_runtime_' IN policyname) > 0
        )
        OR (
          tablename = 'student_fee_adjustments'
          AND policyname = 'student_fee_adjustments_finance_write'
        )
      )
  LOOP
    v_using := v_policy.qual;
    v_check := v_policy.with_check;

    IF position('_runtime_' IN v_policy.policyname) > 0 THEN
      IF v_using IS NOT NULL THEN
        v_using := replace(
          v_using,
          'current_setting(''app.school_id''::text, true)',
          '(SELECT current_setting(''app.school_id''::text, true))'
        );
      END IF;
      IF v_check IS NOT NULL THEN
        v_check := replace(
          v_check,
          'current_setting(''app.school_id''::text, true)',
          '(SELECT current_setting(''app.school_id''::text, true))'
        );
      END IF;
    ELSE
      IF v_check IS NOT NULL THEN
        v_check := replace(v_check, 'auth.uid()', '(SELECT auth.uid())');
      END IF;
    END IF;

    v_statement := format(
      'ALTER POLICY %I ON %I.%I',
      v_policy.policyname,
      v_policy.schemaname,
      v_policy.tablename
    );
    IF v_using IS NOT NULL THEN
      v_statement := v_statement || format(' USING (%s)', v_using);
    END IF;
    IF v_check IS NOT NULL THEN
      v_statement := v_statement || format(' WITH CHECK (%s)', v_check);
    END IF;

    EXECUTE v_statement;
    v_updated_count := v_updated_count + 1;
  END LOOP;

  RAISE NOTICE 'Updated % RLS policies with statement-level auth/context evaluation', v_updated_count;
END
$rls_initplan$;

-- Add covering indexes for foreign-key columns in public/private. The key order
-- follows each FK definition; duplicate FK column sets share one index.
DO $foreign_key_indexes$
DECLARE
  v_foreign_key record;
  v_index_name text;
  v_created_count integer := 0;
BEGIN
  FOR v_foreign_key IN
    SELECT
      c.conrelid,
      c.conkey,
      n.nspname AS schema_name,
      table_class.relname AS table_name,
      array_agg(attribute.attname ORDER BY key_column.ordinality) AS column_names,
      array_agg(format('%I', attribute.attname) ORDER BY key_column.ordinality) AS quoted_columns
    FROM pg_constraint c
    JOIN pg_class table_class ON table_class.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = table_class.relnamespace
    CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS key_column(attnum, ordinality)
    JOIN pg_attribute attribute
      ON attribute.attrelid = c.conrelid
      AND attribute.attnum = key_column.attnum
    WHERE c.contype = 'f'
      AND n.nspname IN ('public', 'private')
    GROUP BY c.conrelid, c.conkey, n.nspname, table_class.relname
    HAVING NOT EXISTS (
      SELECT 1
      FROM pg_index existing_index
      WHERE existing_index.indrelid = c.conrelid
        AND existing_index.indisvalid
        AND existing_index.indexprs IS NULL
        AND existing_index.indnkeyatts >= cardinality(c.conkey)
        AND (
          SELECT array_agg(existing_index.indkey[position])
          FROM generate_series(0, cardinality(c.conkey) - 1) AS positions(position)
        ) = c.conkey
        AND (
          existing_index.indpred IS NULL
          OR EXISTS (
            -- A partial index on FK columns is still sufficient when its only
            -- predicate is that one nullable FK column IS NOT NULL: rows with
            -- any NULL FK component do not require a parent-key lookup.
            SELECT 1
            FROM unnest(c.conkey) AS fk_column(attnum)
            JOIN pg_attribute fk_attribute
              ON fk_attribute.attrelid = c.conrelid
              AND fk_attribute.attnum = fk_column.attnum
            WHERE pg_get_expr(existing_index.indpred, existing_index.indrelid)
              = format('(%I IS NOT NULL)', fk_attribute.attname)
          )
        )
    )
  LOOP
    v_index_name :=
      left(
        'idx_' || v_foreign_key.table_name || '_' ||
        array_to_string(v_foreign_key.column_names, '_') || '_fk',
        52
      )
      || '_'
      || substr(
        md5(
          v_foreign_key.schema_name || '.' ||
          v_foreign_key.table_name || ':' ||
          array_to_string(v_foreign_key.column_names, ',')
        ),
        1,
        8
      );

    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON %I.%I (%s)',
      v_index_name,
      v_foreign_key.schema_name,
      v_foreign_key.table_name,
      array_to_string(v_foreign_key.quoted_columns, ', ')
    );
    v_created_count := v_created_count + 1;
  END LOOP;

  RAISE NOTICE 'Created % foreign-key covering indexes', v_created_count;
END
$foreign_key_indexes$;

NOTIFY pgrst, 'reload schema';
