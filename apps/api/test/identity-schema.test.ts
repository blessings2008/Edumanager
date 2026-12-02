import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  MEMBERSHIP_STATUSES,
  SCHOOL_DOMAIN_KINDS,
  SCHOOL_DOMAIN_VERIFICATION_STATUSES,
  SCHOOL_ROLES,
  SCHOOL_STATUSES,
  USER_STATUSES,
} from "../../../packages/contracts/src/identity.js";

const initialMigration = await readFile(
  new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url),
  "utf8",
);
const alignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261112153700_align_identity_schema_contracts.sql", import.meta.url),
  "utf8",
);
const authMappingMigration = await readFile(
  new URL("../../../supabase/migrations/20261203090000_supabase_auth_identity_mapping.sql", import.meta.url),
  "utf8",
);

function quotedValues(source: string): string[] {
  return [...source.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? "").sort();
}

function addedConstraintValues(constraint: string, field: string): string[] {
  const pattern = new RegExp(
    "ADD CONSTRAINT " + constraint + "\\s+CHECK \\(" + field + " IN \\(([^)]*)\\)\\)",
    "i",
  );
  const match = alignmentMigration.match(pattern);
  assert.ok(match, "Expected migration to define " + constraint);
  return quotedValues(match[1] ?? "");
}

function initialInlineConstraintValues(pattern: RegExp, description: string): string[] {
  const match = initialMigration.match(pattern);
  assert.ok(match, "Expected initial migration to define " + description);
  return quotedValues(match[1] ?? "");
}

test("initial user and domain verification values match the shared contracts", () => {
  const userStatuses = initialInlineConstraintValues(
    /status text not null default 'active'\\s+check \\(status in \\(([^)]*)\\)\\)/i,
    "user status constraint",
  );
  const domainStatuses = initialInlineConstraintValues(
    /verification_status text not null default 'pending'\\s+check \\(verification_status in \\(([^)]*)\\)\\)/i,
    "domain verification constraint",
  );
  assert.deepEqual(userStatuses, [...USER_STATUSES].sort());
  assert.deepEqual(domainStatuses, [...SCHOOL_DOMAIN_VERIFICATION_STATUSES].sort());
});

test("alignment migration school and membership constraints match the shared contracts", () => {
  assert.match(alignmentMigration, /ALTER COLUMN status SET DEFAULT 'provisioning'/i);
  assert.deepEqual(addedConstraintValues("schools_status_check", "status"), [...SCHOOL_STATUSES].sort());
  assert.deepEqual(addedConstraintValues("school_memberships_role_check", "role"), [...SCHOOL_ROLES].sort());
  assert.deepEqual(addedConstraintValues("school_memberships_status_check", "status"), [...MEMBERSHIP_STATUSES].sort());
});

test("school-domain kinds match the shared contracts and are never guessed for existing rows", () => {
  assert.deepEqual(addedConstraintValues("school_domains_kind_check", "kind"), [...SCHOOL_DOMAIN_KINDS].sort());
  assert.match(alignmentMigration, /IF EXISTS \\(SELECT 1 FROM public\\.school_domains\\) THEN[\\s\\S]*RAISE EXCEPTION/i);
  assert.ok(alignmentMigration.indexOf("DO $migration$") < alignmentMigration.indexOf("ALTER TABLE public.users"));
});

test("database columns required by user and school identity contracts exist", () => {
  assert.match(initialMigration, /full_name text not null/i);
  assert.match(alignmentMigration, /ADD COLUMN IF NOT EXISTS email_verified_at timestamptz/i);
  assert.match(initialMigration, /country_code char\\(2\\) not null/i);
  assert.match(initialMigration, /timezone text not null/i);
});

test("Supabase Auth identity mapping uses a unique provider subject and read-only RLS policies", () => {
  assert.match(authMappingMigration, /ADD COLUMN IF NOT EXISTS auth_user_id uuid/i);
  assert.match(authMappingMigration, /CREATE UNIQUE INDEX IF NOT EXISTS users_auth_user_id_unique_idx/i);
  assert.match(authMappingMigration, /auth_user_id = \\(SELECT auth\\.uid\\(\\)\\)/i);
  assert.match(authMappingMigration, /CREATE POLICY school_memberships_authenticated_self_read/i);
  assert.match(authMappingMigration, /CREATE POLICY schools_authenticated_active_member_read/i);
  assert.match(authMappingMigration, /GRANT SELECT ON TABLE public\\.users, public\\.schools, public\\.school_memberships TO authenticated/i);
  assert.match(authMappingMigration, /REVOKE ALL ON TABLE public\\.users, public\\.schools, public\\.school_memberships FROM anon/i);
  assert.doesNotMatch(authMappingMigration, /GRANT (INSERT|UPDATE|DELETE|ALL)/i);
});
