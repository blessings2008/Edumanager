import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(
  new URL("../../../supabase/migrations/20261203100000_school_records_authenticated_read_policies.sql", import.meta.url),
  "utf8",
);

const schoolTables = [
  "academic_years",
  "academic_terms",
  "school_classes",
  "students",
  "guardians",
  "student_guardians",
  "class_enrolments",
];

test("school-record read policies cover every school-owned foundation table", () => {
  for (const table of schoolTables) {
    assert.match(migration, new RegExp("'" + table + "'"));
  }
  assert.match(migration, /CREATE POLICY %I ON public\.%I FOR SELECT TO authenticated/);
});

test("school-record reads require an active mapped school administrator", () => {
  assert.match(migration, /membership\.status = ''active''/);
  assert.match(migration, /membership\.role IN \(''school_owner'', ''school_admin'', ''school_staff''\)/);
  assert.match(migration, /app_user\.status = ''active''/);
  assert.match(migration, /app_user\.auth_user_id = \(SELECT auth\.uid\(\)\)/);
});

test("server-only transaction context membership policy is retained", () => {
  assert.match(migration, /DROP POLICY IF EXISTS school_memberships_active_self_read/);
  assert.match(migration, /CREATE POLICY school_memberships_transaction_context_read/);
  assert.match(migration, /current_setting\('app\.user_id', true\)/);
  assert.match(migration, /current_setting\('app\.school_id', true\)/);
});

test("Supabase Data API grants read-only access to authenticated users", () => {
  assert.match(migration, /GRANT SELECT ON TABLE[\s\S]*TO authenticated/);
  assert.match(migration, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE[\s\S]*FROM anon, authenticated/);
  assert.doesNotMatch(migration, /GRANT (INSERT|UPDATE|DELETE|ALL)/i);
});
