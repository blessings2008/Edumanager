# Production reconciliation review — 2026-12-13

## Scope and evidence

Read-only inspection of Supabase project `rtcpeatxwuisefdymocp`, GitHub `main`, open pull requests, GitHub Actions, and the connected Render account inventories. No production writes, migrations, Auth changes, deployments, or school provisioning were performed.

## Findings

### Production data conflicts with the current provisioning guardrail

The current project instruction says no pilot school has been selected and no school-specific production records should exist before explicit Founder authorisation. The live public-schema inventory does not match that state. Aggregate counts observed include:

- `schools`: 1 row
- `school_memberships`: 2 rows
- `students`: 2 rows
- `guardians`: 2 rows
- `student_guardians`: 2 rows
- `class_enrolments`: 1 row
- `school_invitations`: 1 row

No row contents or personal details were retrieved for this review. These counts do not establish whether the records are legitimate, test data, or authorised. Preserve them unchanged until the Founder authorises a controlled reconciliation and retention decision. Do not create additional records.

### Supabase security posture

- 68 migrations are recorded as applied; latest recorded migration is `20261210063048` (`recognize_forme_secondary_classes`).
- All 52 listed public tables had RLS enabled in the inventory returned for this review.
- Supabase security advisor reports 32 RLS-enabled tables without policies. This is generally default-deny for direct client access, not evidence by itself of public disclosure; verify intended server-only access paths before adding policies.
- Advisor also reports 66 SECURITY DEFINER functions executable by `authenticated`. Each requires function-by-function privilege and search_path review; do not bulk grant or revoke without dependency analysis.
- Leaked-password protection is disabled in Auth and should be enabled after compatibility and rollout review.

Remediation references:
- [RLS enabled without policies](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)
- [Authenticated SECURITY DEFINER execution](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable)
- [Leaked password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)

### Founder-gated provisioning change

PR [#122](https://github.com/blessings2008/Edumanager/pull/122) was subsequently merged into `main` at `a802df63729068b2eb0122b5da02b1e8fe0a8eb6`. GitHub Actions passed on the PR head before merge. Its migration revokes direct client execution of current and legacy school-provisioning routines while retaining service-role access for a future approved server path. **The migration has not been applied to production.** The live privilege exposure therefore remains until the Founder separately approves and the migration is applied through the controlled production migration process.

### Render deployment identity and latest deployment recheck

A follow-up read-only inspection of the Tambala organisation workspace identified the intended services:

- Web static site `edumanager-web` (`srv-dc89njetlv9c73erif1g`) is connected to `blessings2008/Edumanager`, branch `main`, with auto-deploy enabled. Its URL is `https://edumanager-web-mvtd.onrender.com`.
- API web service `edumanager-api-live` (`srv-dc89bv9ksfps73913130`) is connected to the same repository and branch, with auto-deploy enabled. Its URL is `https://edumanager-api-live.onrender.com`.
- The latest web and API deployments for commit `4b32b2a7654d93c7acca81b393ae98e26fb385fc` both reached Render status `live` on 2026-12-13.
- A separate older service `edumanager-api` (`srv-dc89bjmq1p3s73d1l620`) is suspended by the user and was left untouched.

This supersedes the earlier incomplete inventory result in this review. Render service identity and deployment status are now confirmed. Application-level smoke tests and service logs should still be checked separately; a Render `live` deployment status alone is not proof that every application route is healthy. No Render settings or deployments were changed manually.

## Required next actions

1. Founder to reconcile the unexpected production school-specific records and confirm their authorisation/retention without disclosing student data.
2. Obtain explicit Founder approval before applying the now-merged provisioning-privilege migration to production; the merge did not change the live database.
3. Review SECURITY DEFINER functions individually and define intended server-only access for the 32 no-policy tables.
4. Enable leaked-password protection after a controlled Auth compatibility review.
5. Run application-level smoke tests and inspect recent logs for the confirmed live web and API services; do not alter the suspended legacy API service.
6. Continue frontend authenticated-workspace and real-data journey work in a controlled non-production tenant; do not use production records as test fixtures.

## Verification limits

No local repository checkout or local install/lint/typecheck/test/build command was available in this review. No live migration, RLS policy, grant, Auth setting, Render setting, deployment, school record, membership, student, guardian, or administrator was changed.
