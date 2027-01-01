import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_RPC_HARDENING_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_RPC_HARDENING_TEST_DATABASE_URL to run disposable PostgreSQL RPC hardening tests.";

function assertDisposableTestDatabaseUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Refusing destructive RPC hardening setup: invalid database URL.");
  }

  const databasePath = parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname;
  const databaseName = decodeURIComponent(databasePath);
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !databaseName.endsWith("_test")
  ) {
    throw new Error(
      `Refusing destructive RPC hardening setup against database "${databaseName || "(missing)"}". ` +
      "EDUMANAGER_RPC_HARDENING_TEST_DATABASE_URL must target a dedicated database ending in _test.",
    );
  }
}

test("RPC hardening setup rejects non-test database URLs", () => {
  assert.throws(
    () => assertDisposableTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/edumanager"),
    /must target a dedicated database ending in _test/,
  );
  assert.doesNotThrow(() =>
    assertDisposableTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/edumanager_rpc_hardening_test"),
  );
});

const hardeningMigration = await readFile(
  new URL("../../../supabase/migrations/20270101131437_harden_public_rpc_and_performance.sql", import.meta.url),
  "utf8",
);

const ownerId = "10000000-0000-4000-8000-000000000001";
const otherOwnerId = "10000000-0000-4000-8000-000000000002";
const recordId = "20000000-0000-4000-8000-000000000001";

function runPsql(
  sql: string,
  options: { singleTransaction?: boolean; expectFailure?: boolean } = {},
): { stdout: string; stderr: string } {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");

  const args = [
    "--no-psqlrc",
    "--quiet",
    "--tuples-only",
    "--no-align",
    "--set",
    "ON_ERROR_STOP=1",
  ];

  if (options.singleTransaction) args.push("--single-transaction");
  args.push("--file", "-", "--dbname", databaseUrl);

  const result = spawnSync("psql", args, {
    input: sql,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });

  if (result.error) throw result.error;

  if (options.expectFailure) {
    assert.notEqual(result.status, 0, "Expected psql to reject the operation.");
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

function resetDatabase(): void {
  assertDisposableTestDatabaseUrl(databaseUrl as string);
  runPsql(`
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END
$roles$;

DROP SCHEMA IF EXISTS private_rpc CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;

CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA private AUTHORIZATION CURRENT_USER;
CREATE SCHEMA auth AUTHORIZATION CURRENT_USER;
GRANT USAGE ON SCHEMA auth TO PUBLIC;

CREATE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE TABLE public.test_records (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL
);
INSERT INTO public.test_records (id, owner_id)
VALUES ('${recordId}', '${ownerId}');

CREATE FUNCTION public.get_my_test_record(p_record_id uuid)
RETURNS TABLE (id uuid, owner_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;
  RETURN QUERY
    SELECT r.id, r.owner_id
    FROM public.test_records r
    WHERE r.id = p_record_id
      AND r.owner_id = auth.uid();
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_my_test_record(uuid) TO authenticated;

CREATE FUNCTION public.count_test_records(p_limit integer DEFAULT 1)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
  SELECT count(*)::bigint
  FROM (SELECT 1 FROM public.test_records LIMIT p_limit) limited_records;
$$;
GRANT EXECUTE ON FUNCTION public.count_test_records(integer) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.count_test_records(integer) FROM service_role, PUBLIC;

CREATE TABLE public.students (school_id uuid NOT NULL);
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
CREATE POLICY students_runtime_select
ON public.students
FOR SELECT
TO authenticated
USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid);

CREATE TABLE public.student_fee_adjustments (
  school_id uuid NOT NULL,
  invoice_id uuid NOT NULL
);
ALTER TABLE public.student_fee_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY student_fee_adjustments_finance_write
ON public.student_fee_adjustments
FOR INSERT
TO public
WITH CHECK (auth.uid() IS NOT NULL);

CREATE TABLE public.test_parents (id uuid PRIMARY KEY);
CREATE TABLE public.test_children (
  parent_id uuid REFERENCES public.test_parents(id)
);
CREATE TABLE public.test_optional_children (
  parent_id uuid
);
CREATE INDEX test_optional_children_parent_id_not_null_idx
  ON public.test_optional_children (parent_id)
  WHERE parent_id IS NOT NULL;
ALTER TABLE public.test_optional_children
  ADD CONSTRAINT test_optional_children_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES public.test_parents(id);
CREATE TABLE private.test_children (
  parent_id uuid REFERENCES public.test_parents(id)
);
`);
}

test("RPC hardening preserves the authenticated RPC contract and moves privileged bodies", { skip: skipReason }, async (t) => {
  resetDatabase();
  runPsql(hardeningMigration, { singleTransaction: true });

  await t.test("public RPC wrappers are invoker-security and private implementations remain definer-security", () => {
    assert.equal(
      query(`SELECT prosecdef::text FROM pg_proc
        WHERE oid = 'public.get_my_test_record(uuid)'::regprocedure;`),
      "false",
    );
    assert.equal(
      query(`SELECT prosecdef::text FROM pg_proc
        WHERE oid = 'private_rpc.get_my_test_record(uuid)'::regprocedure;`),
      "true",
    );
    assert.equal(
      query(`SELECT has_function_privilege('authenticated', 'public.get_my_test_record(uuid)', 'EXECUTE')::text;`),
      "true",
    );
    assert.equal(
      query(`SELECT has_function_privilege('anon', 'public.get_my_test_record(uuid)', 'EXECUTE')::text;`),
      "false",
    );
    assert.equal(
      query(`SELECT has_function_privilege('authenticated', 'private_rpc.get_my_test_record(uuid)', 'EXECUTE')::text;`),
      "true",
    );
    assert.equal(
      query(`SELECT has_function_privilege('service_role', 'public.count_test_records(integer)', 'EXECUTE')::text;`),
      "false",
    );
    assert.equal(
      query(`SELECT has_schema_privilege('authenticated', 'private_rpc', 'USAGE')::text;`),
      "true",
    );
    assert.equal(
      query(`SELECT has_schema_privilege('anon', 'private_rpc', 'USAGE')::text;`),
      "false",
    );
    assert.equal(
      query(`SELECT has_function_privilege('anon', 'private_rpc.get_my_test_record(uuid)', 'EXECUTE')::text;`),
      "false",
    );
  });

  await t.test("the public RPC still enforces auth.uid() and tenant ownership", () => {
    assert.equal(
      query(`SET ROLE authenticated;
        SET request.jwt.claim.sub = '${ownerId}';
        SELECT count(*)::text FROM public.get_my_test_record('${recordId}');
        RESET ROLE;`),
      "1",
    );
    assert.equal(
      query(`SET ROLE authenticated;
        SET request.jwt.claim.sub = '${otherOwnerId}';
        SELECT count(*)::text FROM public.get_my_test_record('${recordId}');
        RESET ROLE;`),
      "0",
    );

    const unauthenticated = runPsql(
      `SET ROLE authenticated;
       RESET request.jwt.claim.sub;
       SELECT * FROM public.get_my_test_record('${recordId}');`,
      { expectFailure: true },
    );
    assert.match(unauthenticated.stderr, /Authentication is required/);
  });

  await t.test("default arguments and set-returning output shape survive wrapping", () => {
    assert.equal(
      query(`SET ROLE authenticated;
        SELECT public.count_test_records()::text;
        RESET ROLE;`),
      "1",
    );
    assert.equal(
      query(`SELECT pg_get_function_result('public.get_my_test_record(uuid)'::regprocedure);`),
      "TABLE(id uuid, owner_id uuid)",
    );
  });

  await t.test("RLS initplan expressions and foreign-key indexes are added", () => {
    assert.match(
      query(`SELECT qual FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'students'
          AND policyname = 'students_runtime_select';`),
      /SELECT current_setting/,
    );
    assert.match(
      query(`SELECT with_check FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'student_fee_adjustments'
          AND policyname = 'student_fee_adjustments_finance_write';`),
      /SELECT auth.uid/,
    );
    assert.equal(
      query(`SELECT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_class table_class ON table_class.oid = i.indrelid
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE table_class.oid = 'public.test_children'::regclass
          AND i.indisvalid
          AND i.indnkeyatts >= 1
          AND a.attname = 'parent_id'
      )::text;`),
      "true",
    );
    assert.equal(
      query(`SELECT count(*)::text
        FROM pg_index i
        JOIN pg_class table_class ON table_class.oid = i.indrelid
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE table_class.oid = 'public.test_optional_children'::regclass
          AND i.indisvalid
          AND i.indnkeyatts >= 1
          AND a.attname = 'parent_id';`),
      "1",
    );
    assert.equal(
      query(`SELECT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_class table_class ON table_class.oid = i.indrelid
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE table_class.oid = 'private.test_children'::regclass
          AND i.indisvalid
          AND i.indnkeyatts >= 1
          AND a.attname = 'parent_id'
      )::text;`),
      "true",
    );
  });
});
