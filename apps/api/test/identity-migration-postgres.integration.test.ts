import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_MIGRATION_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_MIGRATION_TEST_DATABASE_URL to run disposable PostgreSQL migration integration tests.";

const initialMigration = await readFile(
  new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url),
  "utf8",
);
const alignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261202220653_align_identity_schema_contracts.sql", import.meta.url),
  "utf8",
);

const userId = "10000000-0000-4000-8000-000000000001";
const schoolId = "20000000-0000-4000-8000-000000000001";
const membershipId = "30000000-0000-4000-8000-000000000001";
const domainId = "40000000-0000-4000-8000-000000000001";

type PsqlOptions = {
  singleTransaction?: boolean;
  expectFailure?: boolean;
};

function runPsql(sql: string, options: PsqlOptions = {}): { stdout: string; stderr: string } {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");

  const args = [
    "--no-psqlrc",
    "--quiet",
    "--tuples-only",
    "--no-align",
    "--set",
    "ON_ERROR_STOP=1",
  ];

  if (options.singleTransaction) {
    args.push("--single-transaction");
  }

  args.push("--file", "-", "--dbname", databaseUrl);

  const result = spawnSync("psql", args, {
    input: sql,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });

  if (result.error) {
    throw result.error;
  }

  if (options.expectFailure) {
    assert.notEqual(result.status, 0, "Expected psql to reject the migration.");
  } else {
    assert.equal(
      result.status,
      0,
      `psql exited with ${String(result.status)}: ${result.stderr}`,
    );
  }

  return { stdout: result.stdout, stderr: result.stderr };
}

function query(sql: string): string {
  return runPsql(sql).stdout.trim();
}

function resetSchema(): void {
  runPsql(`
DO $roles$
BEGIN
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
END
$roles$;

DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
`);
}

function seedLegacyIdentityRows(includeDomain: boolean): void {
  runPsql(`
INSERT INTO public.users (id, email, full_name)
VALUES ('${userId}', 'owner@example.test', 'School Owner');

INSERT INTO public.schools (id, name, slug, status)
VALUES ('${schoolId}', 'School A', 'school-a', 'onboarding');

INSERT INTO public.school_memberships (id, school_id, user_id, role, status)
VALUES ('${membershipId}', '${schoolId}', '${userId}', 'staff', 'active');

${includeDomain
  ? `INSERT INTO public.school_domains (id, school_id, hostname)
VALUES ('${domainId}', '${schoolId}', 'school-a.example.test');`
  : ""}
`);
}

test("identity migrations execute safely on disposable PostgreSQL 17", { skip: skipReason }, async (t) => {
  await t.test("aligns legacy values and preserves RLS and grants on a clean schema", () => {
    resetSchema();
    runPsql(initialMigration, { singleTransaction: true });
    seedLegacyIdentityRows(false);
    runPsql(alignmentMigration, { singleTransaction: true });

    assert.equal(
      query(`SELECT status FROM public.schools WHERE id = '${schoolId}';`),
      "provisioning",
    );
    assert.equal(
      query(`SELECT role FROM public.school_memberships WHERE id = '${membershipId}';`),
      "school_staff",
    );
    assert.equal(
      query(`SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'email_verified_at';`),
      "YES",
    );
    assert.equal(
      query(`SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'school_domains' AND column_name = 'kind';`),
      "NO",
    );
    assert.match(
      query(`SELECT column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'schools' AND column_name = 'status';`),
      /provisioning/,
    );

    runPsql(`
INSERT INTO public.schools (id, name, slug)
VALUES ('20000000-0000-4000-8000-000000000002', 'School B', 'school-b');

DO $assertions$
BEGIN
  BEGIN
    INSERT INTO public.school_domains (school_id, hostname)
    VALUES ('${schoolId}', 'missing-kind.example.test');
    RAISE EXCEPTION 'school_domains.kind unexpectedly accepted NULL';
  EXCEPTION WHEN not_null_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.school_domains (school_id, hostname, kind)
    VALUES ('${schoolId}', 'invalid-kind.example.test', 'unknown');
    RAISE EXCEPTION 'school_domains.kind unexpectedly accepted an unknown value';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END
$assertions$;
`);

    assert.equal(
      query(`SELECT status FROM public.schools
        WHERE id = '20000000-0000-4000-8000-000000000002';`),
      "provisioning",
    );
    assert.equal(
      query(`SELECT bool_and(c.relrowsecurity)::text
        FROM pg_class AS c
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = ANY (ARRAY['users', 'schools', 'school_memberships', 'school_domains', 'audit_events']);`),
      "true",
    );
    assert.equal(
      query(`SELECT string_agg(
        format('%s:%s:%s:%s',
          table_grants.table_name,
          table_grants.anon_has_any_privilege::text,
          table_grants.authenticated_has_any_privilege::text,
          table_grants.service_role_has_all_privileges::text
        ),
        '|' ORDER BY table_grants.table_name
      )
      FROM (
        SELECT
          tables.table_name,
          bool_or(has_table_privilege('anon', format('public.%I', tables.table_name), privileges.privilege_name)) AS anon_has_any_privilege,
          bool_or(has_table_privilege('authenticated', format('public.%I', tables.table_name), privileges.privilege_name)) AS authenticated_has_any_privilege,
          bool_and(has_table_privilege('service_role', format('public.%I', tables.table_name), privileges.privilege_name)) AS service_role_has_all_privileges
        FROM unnest(ARRAY['users', 'schools', 'school_memberships', 'school_domains', 'audit_events']) AS tables(table_name)
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS privileges(privilege_name)
        GROUP BY tables.table_name
      ) AS table_grants;`),
      "audit_events:false:false:true|school_domains:false:false:true|school_memberships:false:false:true|schools:false:false:true|users:false:false:true",
    );
    assert.equal(
      query(`SELECT string_agg(
        format('%s:%s',
          roles.role_name,
          has_function_privilege(roles.role_name, 'public.set_updated_at()', 'EXECUTE')::text
        ),
        '|' ORDER BY roles.role_name
      )
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS roles(role_name);`),
      "anon:false|authenticated:false|service_role:false",
    );
  });

  await t.test("refuses existing domain rows before changing the legacy schema", () => {
    resetSchema();
    runPsql(initialMigration, { singleTransaction: true });
    seedLegacyIdentityRows(true);

    const failure = runPsql(alignmentMigration, {
      singleTransaction: true,
      expectFailure: true,
    });
    assert.match(failure.stderr, /Cannot infer school_domains\.kind for existing rows/);

    assert.equal(
      query(`SELECT concat_ws('|',
        (SELECT status FROM public.schools WHERE id = '${schoolId}'),
        (SELECT role FROM public.school_memberships WHERE id = '${membershipId}'),
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'email_verified_at')::text,
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'school_domains' AND column_name = 'kind')::text,
        (SELECT count(*)::text FROM public.school_domains)
      );`),
      "onboarding|staff|false|false|1",
    );
    assert.equal(
      query(`SELECT bool_and(c.relrowsecurity)::text
        FROM pg_class AS c
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = ANY (ARRAY['users', 'schools', 'school_memberships', 'school_domains', 'audit_events']);`),
      "true",
    );
  });

  await t.test("rolls back earlier migration DDL after an injected mid-file failure", () => {
    resetSchema();
    runPsql(initialMigration, { singleTransaction: true });
    seedLegacyIdentityRows(false);

    const firstAlignmentDdl = "ALTER TABLE public.users\n  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;";
    assert.ok(
      alignmentMigration.includes(firstAlignmentDdl),
      "Expected the alignment migration to add email_verified_at before the injected failure point.",
    );

    const failingMigration = alignmentMigration.replace(
      firstAlignmentDdl,
      `${firstAlignmentDdl}\n\nSELECT 1 / 0;`,
    );
    const failure = runPsql(failingMigration, {
      singleTransaction: true,
      expectFailure: true,
    });
    assert.match(failure.stderr, /division by zero/i);

    assert.equal(
      query(`SELECT concat_ws('|',
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'email_verified_at')::text,
        (SELECT status FROM public.schools WHERE id = '${schoolId}'),
        (SELECT role FROM public.school_memberships WHERE id = '${membershipId}'),
        EXISTS (SELECT 1 FROM pg_constraint
          WHERE conrelid = 'public.schools'::regclass AND conname = 'schools_status_check')::text,
        EXISTS (SELECT 1 FROM pg_constraint
          WHERE conrelid = 'public.school_memberships'::regclass AND conname = 'school_memberships_role_check')::text,
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'school_domains' AND column_name = 'kind')::text
      );`),
      "false|onboarding|staff|true|true|false",
    );
  });
});
