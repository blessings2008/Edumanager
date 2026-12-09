# Implementation status

## Current milestone: trusted tenant context and database foundation

### Application foundation already present
- pnpm workspace for the web app, API and shared contracts.
- React + TypeScript + Vite web application.
- Fastify + TypeScript API with validated configuration, explicit CORS allowlist, safe error responses and request IDs.
- API tests for health/version routes, 404 handling and configuration validation.
- Shared identity contracts for users, schools, memberships, domains and trusted tenant request context.
- Platform-subdomain resolver and hostname validation tests.
- Shared fail-closed membership validation and trusted tenant-context builder.
- Coarse role-permission matrix and resource-level student access policy building blocks.
- GitHub Actions workflow for tests, type-checking and builds.

### Verified authentication boundary seam
- The Fastify API accepts an optional, injected provider-neutral authentication adapter.
- Protected `GET /api/v1/me` accepts only a runtime-validated active global user identity from that adapter and returns `Cache-Control: no-store`.
- Tenant IDs, school roles and permissions are not accepted as authenticated-principal claims; they must be resolved separately from trusted school records.
- With no adapter configured in the server entry point, the endpoint fails closed with 401.
- API tests cover missing adapters, forged identity headers, malformed/inactive principals, discarded tenant/role claims and sanitized adapter failures. Adapter exceptions are normalized to a generic 503 response so provider-supplied status codes and internal messages cannot control the public response. Runtime principal parsing snapshots identity fields once and rejects throwing accessors, preventing mutable adapter objects from changing the user ID between validation and use.
- This is an integration seam only: no credential verifier, authentication provider, session lifecycle, account recovery or persisted identity mapping is implemented.

### Verified partial school-membership boundary
- Added a provider-neutral tenant-context resolver seam after authentication.
- Protected `GET /api/v1/schools/:schoolId/context` passes only the authenticated global user ID and the requested path school ID to the resolver; successful context responses also set `Cache-Control: no-store`.
- The API rejects resolver contexts whose user or school IDs do not exactly match the request, whose membership ID is blank, or whose role is outside the shared school-role vocabulary. It snapshots each resolver field once and rejects throwing accessors, preventing mutable resolver objects from changing tenant identity or role between validation and use. Unknown fields are discarded.
- A missing resolver returns 503; missing authentication returns 401; a mismatched or malformed context returns 403. Resolver exceptions are normalized to a generic 503 response, independent of status codes attached to persistence errors.
- Shared contracts now provide `createTenantContextResolver`, which adapts a server-only membership reader, validates the actual persisted user/school/membership IDs and statuses, and delegates the final active-state and relationship checks to `buildTenantRequestContext`. The resolver snapshots each persisted record and field exactly once, rejects throwing accessors and revoked proxies, and passes only detached values into the context builder so a changing membership role cannot be elevated between validation and use.
- A PostgreSQL membership-reader adapter now performs one parameterized join across the persisted user, school and membership tables. It rejects malformed UUID inputs and returns no snapshot for missing, duplicate or malformed query results; it deliberately returns inactive statuses for the shared policy to reject. It snapshots authenticated-user and requested-school IDs once before validation/query dispatch, captures the server-side executor query method once while preserving its receiver, and snapshots the returned row collection and persisted fields once; accessor-backed or malformed results fail closed.
- Unit tests exercise the SQL parameters, school/user relationship joins, fail-closed result handling, persistence errors, request-identifier snapshots, executor-method capture and single-read result snapshots through an injected query executor.
- API integration coverage composes the authenticated school-context route with the shared resolver and a trusted membership-reader fixture: an active School A membership succeeds for School A and is denied for School B despite forged query/header and extra principal claims. This does not replace live database isolation tests.
- Added an unconfigured PostgreSQL transaction helper that snapshots the validated user/school/membership identifiers before awaiting pool acquisition, installs them through parameterized transaction-local settings, and runs repository work through a frozen query-only executor that does not expose pooled-connection release. The executor is active only during callback work; it closes when the callback settles, waits for all callback-started queries to settle before commit/rollback, including when the callback itself rejects, and rejects queries through retained references after closure. A conservative SQL guard rejects multiple statements, top-level transaction/session commands, non-data commands, Unicode-escaped identifiers and direct `set_config` calls before forwarding callback SQL. The guard is defense-in-depth rather than a complete SQL parser and cannot prevent indirect side effects inside arbitrary database functions. The helper alone controls commit, rollback and release. It also shallow-copies each query parameter array when the executor is called, preventing later caller changes to array slots or length from changing the dispatched parameter vector; nested parameter objects are not deep-cloned. Tests cover successful commit, context and query-parameter array snapshotting against caller mutation, restricted and expired executor capabilities, in-flight query draining, unawaited query failure, blocked transaction/session commands, multiple statements, direct tenant-setting mutation, work failure, context-installation failure, malformed context and failed rollback connection disposal.
- The server entry point does not configure the membership adapter, transaction helper or a connection pool. No live membership lookup or school-data route is connected yet. The transaction-local settings are only a context propagation primitive; they do not enforce RLS or make a privileged database role safe.

### Verified student relationship policy foundation
- Student records are modelled as school-owned records without a required login user ID.
- Student portal access is optional and requires a separate active, school-scoped account link.
- Guardian access is tied to an active guardian-to-student-record link, not a student login identity.
- Teacher access is derived from an active teacher/class/subject/academic-period assignment matched to the student's active enrolment in the same school, class and academic period.
- Unit tests cover mismatched actors, schools, student records, classes, periods and inactive/revoked relationships.
- Resource-policy inputs and relevant portal, guardian, teacher-assignment and enrolment rows are detached into one-time snapshots before authorization; malformed rows, throwing accessors and revoked proxies fail closed.
- These remain pure shared policy functions. They are not yet connected to authenticated school-data routes or database-backed repositories.

### Supabase foundation applied and verified
- Supabase project provisioned with PostgreSQL 17.
- Migration `20261111174756_initial_school_tenancy_foundation` applied.
- Created `users`, `schools`, `school_memberships`, `school_domains` and `audit_events`.
- Added school/user membership uniqueness, status and role constraints, hostname uniqueness, lookup indexes and updated-at triggers.
- Enabled RLS on all five tables.
- Revoked browser-role access and granted table access only to the Supabase `service_role`; no end-user RLS policies are installed yet.
- Confirmed all five tables exist and RLS is enabled; all five tables currently contain zero rows.
- Security advisor reports only the expected informational finding that RLS is enabled without policies. This is intentional until the auth and tenant policy model is implemented.
- Performance advisor reports unused indexes; the database is empty, so usage cannot yet be meaningfully evaluated.

### Schema/contract alignment drafted — not applied
- Follow-up migration `20261112153700_align_identity_schema_contracts` aligns school lifecycle values and membership roles with the shared TypeScript contracts.
- Adds explicit school-domain kind and the email-verification timestamp required by the identity contract.
- Shared role/status unions are now exported from one source, including the distinct `school_owner` role and revoked membership state.
- Static schema-contract tests compare the SQL constraint values with the shared TypeScript constants.
- The migration is repository-only and has **not** been applied to Supabase. It includes a guard that refuses to guess domain kinds if domain rows already exist.

### Deliberately not implemented yet
- Authentication provider, credential/session lifecycle and application-user identity mapping.
- Runtime database client, connection pool and startup wiring remain unconfigured. The provider-neutral safety contract now has a concrete PostgreSQL 17 catalog inspector that uses one parameterized query through an injected server-only executor. It reports the current role, the session login's complete `SET ROLE` closure, RLS enablement and ownership for configured ordinary/partitioned tenant tables, and whether any settable role inherits table-owner privileges. Unit tests use a fake executor; a disposable PostgreSQL 17 CI integration test now exercises the verified transaction runner against temporary runtime/owner roles and a test-owned RLS policy. No production/runtime role has been inspected, no production credentials or pool are configured, and the Supabase project's policy expressions, grants and application-schema cross-school isolation remain unverified. The membership reader and transaction helper remain unconfigured adapters; do not wire tenant-owned operations through a privileged RLS-bypass credential.
- Production tenant-aware RLS policies and cross-school integration tests against the approved application schema.
- Student, guardian, staff, class, academic or finance tables.
- Database-backed repositories and API routes.
- Production deployment configuration.

### Verified per-checkout PostgreSQL role verification primitive — not wired
- Added `createPostgresVerifiedTenantTransactionRunner`. Each tenant transaction checks out one physical pool connection, snapshots its query/release methods, executes the PostgreSQL role/RLS catalog inspection on that same connection, and only then passes the captured connection into the tenant transaction helper.
- An unsafe, malformed or uninspectable connection is released with an error before `BEGIN`; the repository callback is not invoked. The configured tenant-table list and pool checkout method are snapshotted when the runner is created.
- This verifies every connection when it is checked out for tenant work; it does not proactively enumerate idle pool connections. It adds one catalog inspection query per tenant transaction. The server entry point still has no configured runtime pool or credentials, and RLS policy correctness and live cross-school isolation remain pending.


### Verified disposable PostgreSQL 17 integration coverage for verified tenant transactions
- Added a test-only integration suite for the per-checkout transaction runner using a temporary PostgreSQL 17 CI service and a development-only node-postgres dependency.
- The suite creates disposable runtime/owner roles, a temporary school-record table and an explicit test RLS policy. It exercises two concurrent physical pool connections and checks that each school sees only its own rows, cross-school updates/deletes affect no rows, cross-school inserts are rejected, and a runtime role that can assume the table owner is rejected before repository work. After successful commits, a rejected cross-school INSERT rollback, and a repository callback failure rollback, it also confirms that the user, school and membership transaction-local settings are absent from both reused pool connections.
- CI supplies `EDUMANAGER_POSTGRES_TEST_URL` from the disposable service. The test does not connect to the Supabase project or use production credentials/data.
- The GitHub Actions PR workflow passed on 2026-11-27: 110 tests passed, zero failed and zero skipped; the PostgreSQL 17 integration test executed rather than being skipped, including repository callback-failure rollback and context cleanup.
- This covers the runner against a test-owned schema and policy only. It does not configure the API server, verify the project's production RLS policies/grants, or complete runtime tenant isolation.

### Remaining integration blockers
The live database still has only the initial migration applied, so its persisted role/status vocabulary does not yet fully match the updated shared contracts. The follow-up migration must be reviewed and explicitly applied before the membership reader can safely be wired. The membership reader, transaction helper and PostgreSQL 17 role inspector have no configured production runtime query executor, pool or credential; the inspector has not examined a production role and is not wired into startup. The disposable PostgreSQL 17 CI suite does inspect temporary roles and verifies a test-owned RLS policy across two schools, but it does not validate the Supabase project's policy expressions, grants or application-schema isolation. Authentication architecture, secure identity mapping, tenant-scoped production database access, production RLS policies and cross-tenant integration against the approved application schema remain pending.

The database foundation is not a production-ready application data layer. Do not add real student or school data or enable browser access until authentication, a non-bypass least-privilege runtime role, tenant-scoped runtime access, resource relationship checks, production RLS policies and cross-tenant integration tests against the application schema are implemented and verified.

## Local development

Requirements: Node.js 22.12+ and pnpm 10+.

1. Copy .env.example to .env.
2. Install dependencies with pnpm install.
3. Run both applications with pnpm dev.
4. Web app: http://localhost:5173
5. API health: http://localhost:4000/health

Run checks with pnpm test, pnpm typecheck and pnpm build. GitHub Actions must pass before a branch is considered validated and merged.


### Verified frontend expansion — academic workspace preview
- The web preview now separates academic overview, classes/streams, subject catalogue and assessment schedule into navigable sections, with a school-year timeline, class summaries, level filtering and responsive layouts.
- All displayed academic records are illustrative client-side sample data. No academic API, persistence, grading, mark entry, learner result publication, or authorization capability is implied by this UI work; those items remain pending until the tenant-safe identity and persistence dependencies are complete.


### Verified frontend expansion — student directory preview
- The student directory preview now supports combined name/ID/class/guardian search with class and enrolment-status filters, a clear-filters action, and a read-only sample student profile dialog.
- These interactions operate only on illustrative in-browser sample records. Student editing, guardian verification, enrolment history, persistence, and school-scoped authorization remain unimplemented.


### Verified frontend expansion — staff directory preview
- The staff directory preview now includes combined name/employee ID/role/department/subject search, department and status filters, clear filters, and a read-only sample staff profile dialog.
- Staff invitation, identity verification, employment history, payroll, contacts, role grants, persistence and school-scoped authorization remain unimplemented; all displayed staff profiles are illustrative sample data.


### Verified frontend expansion — attendance register preview
- The attendance register now includes a date and session selector, combined student/ID/class search, class and status filters, clear filters, explicit per-student status selection, and a mark-all-present preview action.
- Counts and register summaries recalculate from the in-memory sample records. Date/session selections do not load historical registers; all changes remain temporary and are not persisted.
- Historical attendance, class rosters, staff verification, audit trails, and school-scoped storage remain pending.


### Verified frontend expansion — finance preview
- Expanded the finance screen into Overview, Fee structures, Student statements and Payments sections, with period selection, sample collection totals, fee breakdowns, searchable/filterable statements and recent transaction history.
- Statement balances are calculated from the in-memory illustrative billed and paid amounts. The sample data is not connected to a finance ledger; payment recording, fee schedule editing, receipts, exports and persistence remain disabled.
- Live finance work remains gated on authenticated school-scoped access, auditable ledger operations, reconciliation, adjustment/reversal controls and cross-school isolation verification.


### Frontend expansion — timetable workspace preview
- Added a dedicated Timetable navigation section with weekday switching, class and teacher filters, lesson search, and read-only lesson detail previews.
- Added an in-browser lesson creation flow with basic overlapping class, teacher and room checks. These checks are convenience validation only and are not authoritative scheduling controls.
- All timetable entries and newly added lessons are illustrative browser-session data. Publishing, substitutions, teacher availability, room capacity, persistence, school-scoped authorization and server-side conflict checks remain unimplemented.
- PR #43 was merged into `main` on 2026-11-23 after its CI validation passed. The timetable workspace is now part of the repository default branch; deployment status is tracked separately and is not implied by this merge.


### Frontend expansion — notices and announcements preview
- Added a school communication workspace with searchable notices, category/status filters, pinned updates, detail views, and a compose/publish preview.
- Added in-browser archive and pin interactions. All changes are temporary preview state; no email, SMS, WhatsApp or in-app delivery is configured.
- Recipient targeting, consent, moderation, read receipts, delivery tracking, persistence and school-scoped authorization remain pending.


### Verified frontend expansion — timetable and notices previews
- PR #43 merged the timetable and notices workspaces into `main` on 2026-11-23. The timetable preview includes weekday switching, class/teacher filters, lesson search and read-only details, plus temporary in-browser lesson creation with convenience-only overlap checks.
- The notices preview includes search, category/status filters, pinned updates, detail views, compose/publish preview, and temporary archive/pin interactions.
- All timetable and notice content is illustrative client-side state. No persistent school data, recipient authorization, actual message delivery, audit history, server-side timetable validation or tenant isolation is implemented by these previews.


## Verified live-platform snapshot — 2026-12-03

This dated snapshot supersedes older statements above wherever they describe the live authentication, migration, or academic read foundation. It does not imply that the full product or production tenant write paths are complete.

- **Repository:** default branch is `main`. Draft PR #78 adds the authenticated school workspace; it remains open, unmerged and undeployed. Its frontend displays only API-returned academic records and provides loading, error, empty and school-switching states. GitHub Actions run `47058078479` for head `dbb39545341f6063227bb2249d7f3693580e3eb2` completed successfully on 2026-12-04: PostgreSQL migration tests, school-record integration tests, the full test command, TypeScript type-check and production build all passed. This is CI evidence for the PR branch, not a live authenticated end-to-end test.
- **Authentication:** Supabase Auth is the selected provider. The web login/session flow, authenticated identity mapping, school-membership discovery and password-recovery UI/API are merged to `main`; the live web deployment includes the password-recovery commit. Supabase Auth URL settings and public-signup restriction were confirmed in the current setup notes. Password-recovery email delivery has not been end-to-end verified.
- **Live Supabase:** project `rtcpeatxwuisefdymocp` is `ACTIVE_HEALTHY`, PostgreSQL 17.11. Seven migrations are recorded: initial tenancy foundation, identity-contract alignment, Supabase Auth identity mapping, school-record foundation, authenticated read policies, transaction RLS role scoping, and school-record foreign-key indexes.
- **Current public schema:** 12 tables are present: `users`, `schools`, `school_memberships`, `school_domains`, `audit_events`, `academic_years`, `academic_terms`, `school_classes`, `students`, `guardians`, `student_guardians`, and `class_enrolments`. RLS is enabled on all 12. Every table currently reports zero rows. No school, student, guardian, membership, or first administrator has been provisioned.
- **Read boundary:** authenticated, RLS-scoped read endpoints exist for academic years, academic terms, classes, students, guardians, student-guardian links and enrolments. The current workspace UI consumes only the academic-years, academic-terms and classes endpoints. Write workflows, verified teacher assignment access, guardian relationship portals, and student login linking remain unimplemented.
- **Security advisor:** two informational `rls_enabled_no_policy` findings remain for `school_domains` and `audit_events`. These tables remain closed; do not add broad policies simply to silence the linter. Performance advisor unused-index notices are expected while the schema contains no application rows.
- **Runtime limitation:** the current read-only path is not a complete production application data layer. Production role inspection, least-privilege runtime-role verification, policy/grant review, and application-schema two-school isolation tests remain required before any writes or real school provisioning.
- **Render:** `edumanager-api-live` is attached to `main` and its latest recorded deployment is live. Its logs show the process listening and root requests returning HTTP 200. `edumanager-web-mvtd` is attached to `feature/web-auth-session-onboarding`, not `main`; its latest recorded deployment is live at the password-recovery commit. PR #78 is not deployed. No Render configuration or deployment was changed during this session.

The first pilot school and first administrator remain Founder-controlled decisions. Keep production school data empty until explicit provisioning approval.


### Verification refresh — 2026-12-04
- PR #78 CI is now green (GitHub Actions run `47058078479`): tests, type-check and build all completed successfully. The PR remains draft and is not merged or deployed.
- Current Render service inspection confirms `edumanager-api-live` is attached to `main` and its latest deployment is `live`; `edumanager-web-mvtd` remains attached to `feature/web-auth-session-onboarding` and its latest deployment is `live`. The authenticated workspace PR is therefore not present in the deployed web branch.
- Current Supabase inspection still reports 12 public tables with RLS enabled and zero rows. Security advisor informational findings remain on `audit_events` and `school_domains`; keep both closed until specific safe access patterns are designed.
- No production migration, deployment, school provisioning, membership creation or administrator invitation was performed.


### Verified academic workspace pagination hardening — 2026-12-05
- The authenticated academic workspace now follows the API's `limit`/`offset` contract in pages of 100 for academic years, terms and classes instead of silently treating the first page as the complete dataset.
- The loader stops only when a short page is returned. At the 10,000-record safety ceiling it performs a one-row probe, allowing exactly 10,000 records while failing explicitly if more exist rather than presenting truncated counts as complete.
- Requests remain authenticated, uncached and school-scoped; every page is independently checked by the API and Supabase policies. This is a frontend completeness improvement only; it adds no write paths or production data.
- Automated frontend component tests are not yet configured. The branch's GitHub Actions type-check and production build are required to validate this change; no local execution result is claimed.


### Frontend Supabase invitation and recovery callback UX — implementation added, live verification pending
- The web client now recognises explicit `/auth/accept-invite` and `/auth/reset-password` callback routes, plus Supabase callback type markers in query/hash parameters.
- Invitation callbacks with an established Supabase session display a password-creation form; recovery callbacks display the password-reset form. The identity/membership lookup is paused while a credential setup flow is active, then resumes after a successful password update.
- Password-reset emails now target the dedicated reset route. The invitation redirect target must be configured to the dedicated invite route in Supabase; see [AUTH_CALLBACK_SETUP.md](./AUTH_CALLBACK_SETUP.md).
- This is frontend callback handling only. It does not change Supabase Dashboard URL/template settings, create Auth users, provision a school or membership, configure a production identity adapter, or prove live invitation delivery. Production callback verification remains pending.


## Live product verification refresh — 2026-12-07

This dated snapshot supersedes earlier statements above wherever they conflict with the current main branch or live services. Historical notes are retained as history, not current-state claims.

### Repository and delivery
- Default branch: `main`; latest inspected commit: `4bc88db84b5bda5151342ba34977424bee3eaf69` (PR #99, class attendance reports).
- Merged product increments inspected: PRs #85–#99, including student identity/transfer work, onboarding/invitations, member-level permissions, student profiles/class placement, attendance registers and class attendance reports.
- Open draft PRs at this inspection: #64 (feature-scope audit) and #77 (API test type-check repair). No open implementation PR for the latest deployed release was identified.
- GitHub Actions push run `47769083972` for the inspected main commit completed successfully.

### Frontend and API product state
- The deployed entry point renders `AuthApp`, which restores the Supabase session and routes authenticated users into `SchoolWorkspace`; the old `App.tsx` sample-data preview is not the application entry point.
- The authenticated workspace now includes school switching, membership-aware navigation, student records/profiles, class placement, transfers, schedules, invitations, people/access management, academic records, attendance registers and class attendance reports. The workspace consumes authenticated API endpoints and Supabase-backed operations; do not treat the legacy sample preview modules as production workflows.
- Attendance reporting is a school-scoped read path. The report function checks `attendance:read`, validates date range and confirms the class belongs to the supplied school before aggregating sessions and records.
- This is not a claim that every product module is complete. Finance, timetable authoring, staff records, communications, advanced assessments/results and reporting beyond attendance still require persistent, permission-checked end-to-end workflows.

### Live Render verification
- Both Render services now track `main` with automatic deploy-on-commit enabled.
- Web service `edumanager-web-mvtd`: latest deploy for `4bc88db` is `live` (2026-12-07 07:06 UTC). Build logs show successful Vite build and publication. Vite emitted a chunk-size warning: the main JS bundle is approximately 544 kB before gzip; consider route/component code splitting.
- API service `edumanager-api-live`: latest deploy for `4bc88db` is `live` (2026-12-07 07:07 UTC). Startup logs show the server listening; root health requests returned HTTP 200.
- These checks establish deployment and process health, not authenticated browser-level acceptance testing.

### Live Supabase verification
- Project `rtcpeatxwuisefdymocp` is `ACTIVE_HEALTHY`, PostgreSQL 17.11.
- The database records 33 migrations and 22 public tables (rechecked 2026-12-08). Current counts include 1 school, 1 student, 1 guardian, 2 memberships, 1 academic year, 1 class, 1 school invitation and 5 audit events. These are observations only; no production records were created, edited or deleted during this review.
- **Founder guardrail reconciliation required:** production now contains school-specific data, whereas the earlier project instructions said no pilot school had been selected and no school-specific production records should exist. Do not provision, alter or delete anything until the Founder confirms the intended status and authorises the next operation. This note does not infer that the existing school is the selected pilot.
- Security advisor reports two tables with RLS disabled: `public.student_number_counters` and `public.student_stage_counters`. Supabase classifies this as critical because browser roles may access rows through exposed APIs. Do not apply the advisor's simple enable-RLS SQL blindly: enabling RLS without a reviewed policy may break identifier allocation. First inspect grants, function owners, execution paths and intended access, then prepare a reviewed migration and test it outside production.
- Security advisor also reports 11 `SECURITY DEFINER` functions executable by `authenticated`. The advisor is a review signal, not proof that each function is exploitable: inspect each function's authorization checks, search path, ownership and grants. The current attendance report function explicitly checks `attendance:read` and validates class/school scope.
- Leaked-password protection is disabled in Supabase Auth; enable it through the Auth security configuration after checking the intended policy.
- Performance advisor reports 15 foreign-key constraints without covering indexes. Review workload and existing composite indexes before adding indexes.
- Eight RLS-enabled tables have no policies, including attendance tables, audit events, school domains, invitations, counters and student transfer requests. These may intentionally be server/function-only. Verify grants and function paths; do not add broad browser policies merely to clear the linter.

### Verification still required
- Controlled browser E2E for invitation acceptance, email confirmation, password recovery, multi-school switching, member permission changes, student registration/class placement, attendance submission and report filtering.
- Cross-school denial tests against the live policy/function design using a dedicated non-production test tenant; do not manufacture production tenants for testing.
- Review the two RLS-disabled counter tables and all authenticated-executable privileged functions.
- Backup/restore drill, monitoring/alerting, data export/offboarding and accessibility/performance review.
- No first-school or first-administrator provisioning was performed or authorised by this verification run.


### 2026-12-08 security verification clarification
- Rechecked the live migration history: 33 migrations are recorded (not 34 as stated in the earlier 2026-12-07 snapshot). The 22-table count remains verified.
- Supabase's security advisor continues to report both student counter tables as RLS-disabled and critical. A separate read-only catalog ACL inspection showed only the table owner role `postgres` in the explicit table ACL for SELECT/INSERT/UPDATE; no explicit `anon` or `authenticated` table grants were present in that ACL. This does not make the RLS-disabled state acceptable: confirm effective privileges, default privileges, API exposure and the SECURITY DEFINER call chain before changing it. The advisor's exposure warning and the direct ACL result should be reconciled before remediation.
- No production SQL, policies, grants, data, or Auth settings were changed.

## Live verification correction — 2026-12-09

This dated snapshot supersedes any earlier live-state counts or statements in this document. It is a read-only inspection; no production data, schema, Auth settings, secrets or deployments were changed.

- The connected Supabase project is healthy on PostgreSQL 17.11. The migration ledger contains **40 applied migrations** and the public schema contains **32 tables**.
- The current schema contains school-specific records: 1 school, 2 user identities, 2 memberships, 1 academic year, 1 class, 1 student, 1 guardian, 1 student–guardian link, 1 invitation and financial/parent-access records. These counts are aggregate only; no record values are copied here. This conflicts with the current project guardrail that no pilot school has been selected or provisioned. Treat the existing records as an unresolved production-state discrepancy, not as Founder authorisation. Do not add, alter, export or delete school records, and do not invite/create an administrator until the Founder explicitly resolves the discrepancy and authorises provisioning.
- Supabase currently flags **critical RLS-disabled exposure** on public.student_number_counters and public.student_stage_counters; both contain rows. The advisor reports these tables as accessible through browser roles. Do not run the bare RLS-enabling SQL: without reviewed policies it could break required counter routines. A least-privilege policy/grant review and a safe migration plan are required before any remediation.
- The security advisor also reports 20 exposed SECURITY DEFINER functions callable by authenticated (each needs individual review of search_path, internal permission checks and EXECUTE grants), and leaked-password protection is disabled. These findings have not been remediated in this session.
- Eleven tables with RLS enabled but no policies and 36 unindexed foreign keys are also reported by the linter. The no-policy tables must be assessed by their intended server-only access path; index findings require workload-aware review rather than automatic index creation.
- GitHub main is e1acccd0284ab513650c8d306d16607d468e5072. PR #104 (offline attendance) remains open/draft against main; PR #105 is open/draft and stacked on #104. PR #105 CI completed successfully on head 5f25c894ecfbfdc59fdb4e378330e7b47144c671 (two successful EduManager CI runs). PR #104 still requires the documented manual offline/online browser verification before production rollout.
- Render service configuration and latest deployments were verified in the correct workspace. Both web and API track `main`, use automatic deploy on commit, and their latest deployments are **live** on commit `e1acccd0284ab513650c8d306d16607d468e5072` (web deploy `dep-dcc8l8tg1s2s73e5ddtg`; API deploy `dep-dcc8l8lg1s2s73e5ddj0`). The API service has no configured HTTP health-check path; a live deploy status is not an end-to-end application health check. Per-service logs were inspected: the latest available API log window includes successful HTTP 200 responses for finance catalog/invoice/adjustment reads; the web build completed and published successfully. The web build emitted a Vite chunk-size warning for a minified JavaScript chunk of about 591 kB, so code-splitting remains a frontend performance task. Logs inspected were dated 2026-12-08.
- No local install, lint, typecheck, test or build command was run in this inspection. The successful CI evidence above is specific to PR #105's head and does not validate main or PR #104.

### Required follow-up
1. Founder decision on the unexpected existing school-specific production records and the intended status/ownership of that data.
2. Security review and policy design for the two counter tables before changing RLS or grants.
3. Review all exposed SECURITY DEFINER functions and enable leaked-password protection after confirming the Auth configuration impact.
4. Reconnect the correct Render workspace/account context and verify both service deployments and logs before making deployment claims.