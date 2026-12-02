# School-record schema foundation

This repository-only migration adds the first persistent school operating records. It is not approved for application to the hosted Supabase project.

## Tables

- `academic_years` and `academic_terms`: school-scoped academic calendar.
- `school_classes`: class/stream within one school and academic year.
- `students`: school-scoped student register with admission-number uniqueness.
- `guardians`: school-scoped guardian contacts, optionally linked to a global user.
- `student_guardians`: explicit school-scoped guardian/student relationship.
- `class_enrolments`: historical student placement, constrained to a class and academic year in the same school.

Composite foreign keys prevent a student, guardian, class, term or enrolment from being linked across schools. A partial unique index prevents a student having more than one active class placement at a time. A school may still retain historical enrolments.

## Tenant policies

RLS is enabled on all seven tables. The transaction-local `app.user_id` and `app.school_id` settings must match an active persisted `school_memberships` row. The membership policy exposes only the requesting user's own active membership in the installed school context. Missing context, mismatched school context and suspended/revoked membership return no rows or reject writes.

These policies enforce tenant boundaries only. They do not replace API-level role and relationship authorization (for example, teacher class assignment or guardian access to a particular child).

No grants are added to browser roles or Supabase `service_role`. A dedicated least-privilege application runtime role and its grants must be provisioned only after the runtime credential design is approved. The migration deliberately does not make the privileged service role the normal tenant-data connection.

## Verification

`apps/api/test/school-records-migration-postgres.integration.test.ts` applies all three migrations to disposable PostgreSQL 17 and tests:
- cross-school student reads are hidden;
- cross-school inserts are rejected;
- cross-school updates affect zero rows;
- guardian/student and class/student relationships cannot cross school boundaries;
- suspended membership loses tenant visibility.

The test uses a temporary non-superuser, non-BYPASSRLS role with explicit grants. It does not connect to Supabase or change production data.

## Not included yet

Student admission workflows, guardian verification UI, Excel import, staff/class teacher assignments, attendance, marks, fees, receipts, SMS, offline sync and parent/student portals remain subsequent implementation work. PocketVault remains explicitly out of scope.
