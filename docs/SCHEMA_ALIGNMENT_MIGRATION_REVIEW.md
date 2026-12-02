# Read-only review: identity schema-alignment migration

**Review date:** 2026-11-28  
**Scope:** repository SQL, shared identity contracts, static tests and disposable PostgreSQL 17 CI integration tests  
**Decision:** review completed; migration application is **not approved by this document**.

## Executive summary

The checked-in follow-up migration, `20261112153700_align_identity_schema_contracts.sql`, maps the initial tenancy schema's legacy school and membership values to the current shared TypeScript identity vocabulary. It adds the nullable email-verification timestamp and a required school-domain kind. The data changes are narrowly scoped and do not delete rows.

The migration remains unapplied to Supabase. GitHub Actions now executes both migration files against an ephemeral PostgreSQL 17 service using `psql --single-transaction`; this validates the SQL on a clean disposable schema and exercises the existing-domain guard. The integration test does not connect to Supabase, inspect live rows, or establish the selected hosted migration runner's transaction behavior. The repository's last recorded live database check reported zero rows in the five foundation tables; that historical observation is not a current preflight.

## Sources inspected

- `supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql`
- `supabase/migrations/20261112153700_align_identity_schema_contracts.sql`
- `packages/contracts/src/identity.ts`
- `apps/api/test/identity-schema.test.ts`
- `docs/IMPLEMENTATION_STATUS.md`
- `docs/ROADMAP.md`

## Contract alignment

| Area | Initial schema | Follow-up migration | Shared contract |
|---|---|---|---|
| User status | `active`, `disabled`, `pending` | Unchanged | `USER_STATUSES` |
| User email verification | No column | Adds nullable `email_verified_at` | `emailVerifiedAt: string \| null` |
| School status | `onboarding`, `active`, `suspended`, `archived` | Maps `onboarding` to `provisioning`; changes default; replaces check | `SCHOOL_STATUSES` |
| Membership role | Includes legacy `staff` | Maps `staff` to `school_staff`; replaces check | `SCHOOL_ROLES` |
| Membership status | `invited`, `active`, `suspended`, `revoked` | Replaces check with the same allowed values | `MEMBERSHIP_STATUSES` |
| Domain verification | `pending`, `verified`, `revoked` | Unchanged | `SCHOOL_DOMAIN_VERIFICATION_STATUSES` |
| Domain kind | No column | Adds required `kind`, constrained to `platform_subdomain` or `custom` | `SCHOOL_DOMAIN_KINDS` |

The two value conversions are lossless renames within the existing constrained vocabularies. No primary keys, foreign keys or existing records are deleted by the checked-in statements. The new email-verification column is nullable, so existing users do not require fabricated verification data.

## Preconditions and risks

1. **Domain rows must still be absent.** The migration checks `public.school_domains` before changing the schema and raises an exception if any row exists. This correctly avoids guessing whether a hostname is a platform subdomain or a custom domain. The last repository-recorded empty-table check is historical; recheck the live row count immediately before any approved application.
2. **The migration is a one-time migration, not fully rerunnable SQL.** The email-verification column uses `IF NOT EXISTS`, but the new domain-kind column and replacement constraints do not. Check migration history and actual schema state before retrying after any interrupted attempt.
3. **Atomicity must be confirmed.** The SQL file contains no explicit `BEGIN`/`COMMIT`. Verify that the selected Supabase migration runner executes this migration transactionally. If it does not, a failure after a constraint is dropped could leave a partially altered schema. Do not infer rollback guarantees from the file alone.
4. **Existing constraints are relied upon.** The initial checks constrain school status and membership role to the old vocabulary, so the two updates cover the allowed legacy values. Any out-of-band constraint removal or schema drift should be detected during preflight rather than repaired implicitly by this migration.
5. **This migration does not establish tenant authorization.** It does not add RLS policies, change grants, provision a least-privilege runtime role, or prove cross-school access isolation. The initial migration's RLS and browser-role revocations remain a separate foundation; the `service_role` must not become the normal tenant-data runtime credential.

## Repository test coverage

`apps/api/test/identity-schema.test.ts` statically compares the initial/follow-up constraint values with the shared TypeScript constants, checks the new identity columns, and checks that the domain-row guard appears before the schema alterations.

`apps/api/test/identity-migration-postgres.integration.test.ts` executes the initial migration and then the alignment migration against the disposable PostgreSQL 17 CI service. It verifies the legacy value conversions, nullable `email_verified_at`, required/constrained `school_domains.kind`, the new school-status default and RLS enablement. It also checks all eight PostgreSQL 17 table privileges (`SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER` and `MAINTAIN`) for `anon`, `authenticated` and `service_role` across all five foundation tables: the browser roles receive none and `service_role` retains all grants from the migration. The test now includes an assertion that `anon`, `authenticated` and `service_role` lack direct `EXECUTE` on `public.set_updated_at()`; CI execution of this new assertion remains pending. This grant check is not a recommendation to use the RLS-bypassing service role for tenant-owned runtime queries. A second case seeds a domain row, expects the guard to reject the alignment migration, and verifies that the legacy school status, membership role, columns and domain row remain unchanged. GitHub Actions run [#473](https://github.com/blessings2008/Edumanager/actions/runs/46269001406) passed with 103 API tests, including all three migration integration subtests and the expanded privilege matrix.

The integration harness wraps each SQL file with `psql --single-transaction`. A third subtest injects a deterministic division-by-zero failure immediately after the first alignment DDL statement, then confirms that the added column, legacy school status, legacy membership role and original constraints remain unchanged. This demonstrates rollback for the disposable `psql` invocation only; it does not prove that the eventual hosted migration runner uses equivalent transaction semantics. The live database, its rows, migration history, grants and policies were not inspected by these tests.

## Required read-only preflight before an approved run

Run against the intended database and retain the output with the change record:

```sql
SELECT count(*) AS school_domain_rows
FROM public.school_domains;

SELECT status, count(*)
FROM public.schools
GROUP BY status
ORDER BY status;

SELECT role, count(*)
FROM public.school_memberships
GROUP BY role
ORDER BY role;

SELECT status, count(*)
FROM public.school_memberships
GROUP BY status
ORDER BY status;

SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'school_domains'
  AND column_name = 'kind';
```

Also verify the migration-history record and inspect the actual RLS/grant state for the five foundation tables. Do not use a hostname or a client-provided school ID as authorization.

## Acceptance gates before production application

- [ ] Founder confirms the database/provider and explicitly approves the migration.
- [ ] Current live schema and migration history match the expected initial migration.
- [ ] Current domain-row count is zero for this migration. If any rows exist, stop and prepare a separate explicit hostname-classification migration for founder review; this migration will abort.
- [ ] Migration-runner transaction/rollback behavior is verified.
- [x] A disposable PostgreSQL 17 database applies the initial migration and then this migration successfully in CI.
- [x] Clean-database integration tests verify the value conversions, school-status default, new nullable/required columns and school-domain kind constraints.
- [x] A populated-domain integration test confirms the guard rejects before changing the legacy schema under the test's `psql --single-transaction` execution.
- [x] A disposable PostgreSQL 17 test injects a failure after the first alignment DDL statement and confirms the `psql --single-transaction` harness rolls back the earlier DDL and preserves legacy values/constraints.
- [x] Disposable-database integration tests recheck RLS enablement and the complete table-privilege matrix across all five foundation tables after the migration.
- [ ] Disposable PostgreSQL 17 CI passes the assertion that `anon`, `authenticated` and `service_role` cannot directly execute the `public.set_updated_at()` trigger function.
- [ ] Verify transaction/rollback behavior of the selected hosted migration runner; the disposable `psql` harness is not a substitute for this check.
- [ ] Recheck live RLS enablement and grants during the approved live preflight.
- [ ] A backup/restore point is verified before any production change.

## Conclusion

**Repository review and disposable PostgreSQL 17 execution: complete. Live migration execution: pending.**

The checked-in SQL is consistent with the current shared identity value sets, applies successfully on a clean disposable PostgreSQL 17 schema, preserves the tested RLS/grant state, refuses to guess domain kinds when rows already exist, and rolls back the injected mid-file failure under the disposable `psql --single-transaction` harness. The remaining blockers are fresh live-state preflight, hosted migration-runner transaction/rollback verification, runtime-role/RLS policy design and explicit founder approval. No Supabase or production database action was taken.
