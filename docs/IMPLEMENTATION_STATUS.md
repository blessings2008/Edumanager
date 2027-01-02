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

### Finance fee-ledger foundation — draft PR #102, 2026-12-08
- Added a repository-only migration for school-scoped fee categories and fee structures, draft/issued/void invoices, immutable issued invoice lines, scholarship/discount/waiver/credit/debit adjustments, confirmed receipts and payment allocations.
- Invoice totals, confirmed payments and outstanding balances are derived in a security-invoker view; balances are not stored as independently mutable values.
- Added permission-checked database operations to issue invoices, approve/reject draft-invoice adjustments and record partial manual payments atomically. Payment recording locks the invoice while checking the remaining balance to prevent concurrent over-allocation.
- Payment and allocation tables are read-only to browser roles; direct payment inserts/updates are not granted. Provider callbacks, mobile-money settlement, payment reversals, expense accounting and reconciliation are not implemented in this slice.
- School currency now defaults to MWK, with a currency code retained on fee structures, invoices and receipts.
- PostgreSQL 17 integration coverage exercises scholarship-adjusted totals, partial and final payments, overpayment rejection, issued-line immutability, finance read/write permissions, teacher denial and cross-school invoice isolation. GitHub Actions run #905 for head `0c26b2a7` passed tests, type-check and production build.
- This work is in draft PR #102 on `feature/parent-access-portal`; it is not merged, deployed or applied to production. No school or student data was provisioned.
- The parent portal still returns its explicit unavailable state for fee records. Connecting the verified parent session to issued invoice balances and payment history remains a follow-on task; assessment/results data is also not implemented.

### Parent fee statement read model — draft PR #102 update, 2026-12-08
- The validated parent-session read now obtains the student's issued-invoice balances and confirmed payment allocations from the fee ledger. Draft and void invoices, pending payments, reversed payments and other students' records are excluded.
- The parent login flow now establishes the secure session, then loads the dashboard from the session endpoint. The portal can display the calculated outstanding balance, total paid and confirmed receipt history without creating a parent Auth account.
- The internal finance snapshot function is not directly executable by browser roles. It is called only from the backend-restricted parent-session function after the active access code, session, school, student and guardian relationship have been revalidated.
- The API uses the server-only Supabase secret as both the Data API key and bearer credential for these restricted RPC calls. It is never sent to the web client; parent access remains fail-closed until that secret is configured on the API service.
- PostgreSQL 17 CI run #911 passed tests, type-check and build with the parent fee snapshot and dashboard-session flow. CI run #913 is validating the additional bearer-header assertion.
- Published examination results remain unavailable until the assessment/gradebook module and publication workflow are implemented. This branch has not been merged, deployed or applied to production; no production data or secrets were changed.

### Finance currency integrity and latest validation — 2026-12-08
- Fee structures and invoices inherit the school's configured currency; mixed-currency fee ledgers are rejected so parent totals cannot accidentally add different currencies together.
- The school currency can be selected before financial records are created, then becomes immutable once a fee structure or invoice exists. This keeps historical invoice and receipt values consistent.
- PostgreSQL integration coverage verifies the school-currency default, rejects mismatched fee currency, and prevents changing currency after finance setup.
- GitHub Actions run #919 for head `fa3be076` passed the PostgreSQL integration tests, full test command, TypeScript type-check and production build.
- The implementation remains in draft PR #102 only; no production migration, deployment, school data or secret changes were made.


### Staff Finance workspace and API — draft PR #102 update (2026-12-08)
- Added an authenticated, school-scoped Finance API for reading issued invoice balances, creating draft invoices, issuing invoices and recording manual payments.
- Finance routes require the resolved tenant context plus the explicit `finance:read` or `finance:write` permission. The caller cannot choose a different school through request-body fields; every persistence call receives the validated school ID from the tenant context.
- Added Supabase adapters that use the staff member's verified JWT. Database RPCs independently recheck active user, school membership, finance permission, same-school student/year/invoice relationships and payment balance.
- Added `create_fee_invoice_draft` as a transactional RPC. It creates the invoice and all its line items together, assigns a school-currency invoice number, accepts planned or active academic years, and refuses inactive/cross-school students. Failed line validation rolls back the whole draft.
- Added the first staff Finance workspace page to the deployed SchoolWorkspace navigation. Staff with finance access can view live issued invoice balances, create a draft, explicitly issue it, and record cash, bank transfer, mobile money, cheque or other manually confirmed payments. The payment RPC remains the atomic balance authority and prevents over-allocation.
- No sample finance figures are displayed. The workspace currently starts with one manually entered invoice line; fee-category and fee-structure management, invoice adjustments/review UI, receipt printing, payment reversals, reconciliation and provider callbacks/mobile-money settlement remain future work.
- The parent portal continues to consume the same issued-invoice balance and confirmed-payment ledger; draft invoices remain hidden from parents until issued.
- Added API route tests for tenant scoping, finance permissions, input validation and invoice/payment actions, plus PostgreSQL integration coverage for atomic draft creation and cross-school student rejection.
- The migration is repository-only. No production Supabase migration, deployment, merge, school data or production secret changes were made. CI must pass on the final branch head before this slice is considered validated.


### Finance write-boundary hardening — repository-only migration
- Added a follow-up migration that revokes direct browser-role INSERT/UPDATE/DELETE access to fee categories, fee structures, student invoices, invoice lines and fee adjustments.
- Finance tables remain readable under the existing `finance:read` RLS policies. Mutations are restricted to permission-checked, audited database RPCs; the draft-invoice, issue-invoice, adjustment-review and payment-recording functions run as their controlled database owner.
- PostgreSQL integration coverage now checks that authenticated browser roles cannot write directly, while invoice creation, adjustment review, invoice issue and payment allocation still succeed through the approved RPC path. The issued-line immutability test is run as the disposable database owner so it specifically exercises the trigger rather than merely checking table grants.
- This is a repository migration only; production remains unchanged.


### Fee category and structure management — draft PR #102 update
- Added audited `create_fee_category` and `create_fee_structure` RPCs. They derive the creator from the authenticated session, enforce `finance:write`, validate same-school academic year/class/category relationships and inherit the school's configured currency.
- Added tenant-scoped Finance catalog read and create endpoints, plus Supabase adapters and route tests.
- Extended the staff Finance workspace with read-only category/structure listings and forms for creating categories and class-level or school-wide fee structures.
- Invoice creation can now select an active fee structure for the chosen academic year. The database verifies the structure's school, year, active category, exact amount and (for class-specific fees) the student's active class enrolment before attaching it to the invoice.
- Fee categories and structures are still read-only after creation in this slice; editing, deactivation, recurring billing, bulk invoice generation and fee adjustment creation/review screens remain future work.


### Latest Finance validation
- CI run #1035 passed on the current Finance implementation snapshot: 201 tests passed, TypeScript type-check passed, and production build passed.
- The migration and UI work remain in the draft PR branch only. No production migration or deployment was performed.


## Founder-controlled first-school provisioning gate (2026-12-11)

- The authenticated no-membership workspace is invitation-only. It no longer exposes self-service school creation or calls the `complete_school_onboarding_v2` onboarding RPC.
- Existing-school invitation acceptance remains available to users who have a valid invitation.
- School registration and first-administrator provisioning remain pending explicit Founder selection and approval of the pilot school.
- A frontend regression test asserts that the no-membership flow cannot self-provision a school. This UI restriction is not a substitute for server/database authorization; any future provisioning path must retain independent Founder-controlled authorization.
- No production school records, memberships, Auth accounts, migrations, or settings were changed.


### Additional provisioning security blocker discovered (2026-12-11)

A read-only production SQL inspection confirmed that both the public and private current/legacy school-onboarding routines are `SECURITY DEFINER` functions. The production database grants `EXECUTE` to `authenticated` on all four routines, including the legacy onboarding RPC. The v2 function can create a school, an active `school_owner` membership, an academic year, and an initial class without checking Founder approval.

The no-membership UI gate is now paired with a repository migration that revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` on all four current/legacy public/private routines, while retaining explicit `service_role` access for a future server-side Founder-authorized workflow. A dedicated PostgreSQL integration test checks role privileges and verifies that authenticated calls are rejected while service-role calls remain possible. These changes are committed on the open draft provisioning PR and require CI and review. They have **not** been applied to production; the live RPC exposure remains until the Founder approves and the migration is applied.

## Read-only live-state reconciliation — 2026-12-26

This section supersedes older live-state statements above where they conflict with the connected project's current observed state. Checks were read-only; no production data, settings, migrations, secrets, or deployments were changed.

- Supabase project `rtcpeatxwuisefdymocp` reports `ACTIVE_HEALTHY` on PostgreSQL 17.11. Migration history reports 110 applied migrations, latest version `20261224213020`.
- The public schema currently reports 54 tables, all with RLS enabled. Aggregate counts show the connected database is **not empty**: it contains 2 school records and populated student, guardian, enrolment, attendance, assessment, finance and other school-owned tables. No row-level student or guardian data was inspected.
- This conflicts with the earlier 2026-12-11 statement that no production school records existed and with the current Founder guardrail that no pilot school has yet been selected or authorized. Do not infer that the existing records are approved pilot data, test data, or safe to delete. Founder review must classify the dataset and confirm the intended project/environment before any provisioning, cleanup, or further school-specific production changes.
- Supabase advisors currently report three warning groups: leaked-password protection is disabled; 30 RLS policies have per-row auth/current-setting evaluation warnings; and 78 `SECURITY DEFINER` functions are executable by `authenticated`. The function warning requires function-by-function authorization review; it is not, by itself, proof that every function is exploitable. No policy/function changes were made.
- Render's connected web static site and API service are configured on `main` and are not suspended. Their latest observed live deployments use commit `06780a886c8b5b51fcae2926a9a500ac8d7169c9` (2026-12-26). The API service has no Render health-check path configured. Sampled API logs for 2026-12-26 06:45–07:45 UTC contained successful 200/201 responses and no error/warning-level API entries. The web build completed, but emitted a bundle-size warning for a minified JavaScript chunk above 500 kB.
- Pull request #223 remains open for workspace loading and payment-record attribution. Its first CI run failed on two stale finance assertions: an optional `studentId` key was passed as `undefined`, and the frontend finance-scope test did not include the existing `studentScopeId` dimension. The branch now omits the optional key when absent, aligns the scope assertion with the actual student-scoped implementation, and removes a duplicate receipt timestamp type member. Re-run CI is pending; do not mark the PR validated until the final head's tests, type-check and build all pass.

## Read-only live-state reconciliation — 2026-12-27

This dated checkpoint supersedes earlier live-state figures in this document where they differ. Inspection was read-only. No production rows, Auth settings, grants, RLS policies, migrations, secrets, Render configuration, or deployments were changed.

### GitHub repository and CI

- Repository default branch is main; inspected main head: df9d1045a380012ea82c7bb7638d3e31df98b13b (frontend bundle splitting and lazy-loaded authenticated/portal entry points).
- PRs #228 (advanced finance foundation), #229 (Render finance build corrections), #230 (frontend CSS warning and bundle splitting), and #223 (workspace loading and payment attribution) are merged. PR #231 (finance approval limits and maker-checker controls) remains open and draft.
- PR #231 head 3dea5d77d91f0bcd29985b9fa872ed3ee639732e has a GitHub Actions failure on job initialization: runner ID 0 and no steps. Retry attempt 2 failed in the same pre-step state. This is inconclusive runner/infrastructure failure, not evidence that code tests failed. Keep the PR draft until a real runner completes tests, type-check, and build.
- The most recent sampled main-branch Actions runs also failed before reporting steps. The latest known successful main run in the sampled window was 2026-12-26 11:30 UTC (commit c04d4f33a576c5295583c7158cc2531fee2e3929). Revalidate CI after runner availability returns.

### Supabase project — read-only inspection

- Project rtcpeatxwuisefdymocp reports ACTIVE_HEALTHY, PostgreSQL 17.11.
- Migration history reports 139 applied migrations; latest version 20261226195044 (financial_period_closure_audit).
- The public schema reports 76 tables, and every returned table has RLS enabled.
- Aggregate-only row counts confirm this database is populated: 2 schools, 3 global users, 5 school memberships, 178 students, 179 guardians, 177 guardian-student links, 177 class enrolments, 70 attendance sessions, 880 attendance records, 224 assessments, 2,816 assessment scores, 42 fee payments, and 43 audit events. No student or guardian row contents were read.
- This remains a material conflict with the Founder instruction that the first school has not been selected and school-specific production data must not be provisioned without explicit authorization. Do not infer that these records are approved pilot data, test data, or safe to delete. Do not create, invite, seed, clean up, or modify school data until the Founder classifies the existing dataset and confirms the intended environment.
- Current Supabase issue checks report: 2 anonymous-executable SECURITY DEFINER warnings; 110 authenticated-executable SECURITY DEFINER warnings; 30 RLS init-plan performance warnings; and leaked-password protection disabled. These are current advisor findings, not proof that every function is exploitable.
- The two anonymous-executable functions are trigger functions: assign_active_class_fee_packages_to_enrolment() (trigger on class enrolments) and seed_school_chart_of_accounts_after_school_insert() (trigger on schools). Both currently have execute privileges inherited by PUBLIC, anon, and authenticated. Review a narrowly scoped privilege-revocation migration with disposable PostgreSQL tests proving trigger behavior remains intact before any production approval. No grants were changed.
- Review authenticated-executable security-definer functions individually against intended API use, explicit authorization checks, search paths, and tenant boundaries. Do not blanket-revoke them. Leaked-password protection and the 30 RLS performance findings also remain pending; no Auth settings or policies were changed.

### Render deployment and operational checks

- The connected Render web static site edumanager-web-mvtd and API service edumanager-api-live are configured on main, not suspended, and both have a live deployment for commit df9d1045a380012ea82c7bb7638d3e31df98b13b from 2026-12-26 around 20:02 UTC.
- The API service has no health-check path configured.
- A filtered API request-log query for HTTP 5xx responses from 2026-12-26 09:00 UTC through 2026-12-27 08:00 UTC returned no matching entries. This is a bounded log query, not a full uptime or end-to-end workflow test.
- The Render public status page reported all systems operational and no incident on 2026-12-27. Provider-wide status does not prove EduManager-specific health.

### Current full-product review and next work

- The active web entry point lazy-loads AuthApp and ParentPortal; the school workspace is a real Supabase-backed route rather than the legacy local-preview component in App.tsx. The web package uses React 19, TypeScript, Vite 7, and Supabase JS 2.120.0.
- The API server wires Supabase-backed school, parent, finance, academic, and subscription adapters. Finance approval governance is being developed in draft PR #231 and still needs CI validation and review before merge.
- Highest-priority safe next work: prepare and test the two-function anonymous EXECUTE revocation in a repository migration; continue function-by-function review of authenticated SECURITY DEFINER findings; then verify Auth leaked-password protection and RLS policy performance changes in a disposable environment. Keep all production changes behind Founder review and approval.

## Read-only live-state reconciliation — 2026-12-28

This checkpoint supersedes the 2026-12-27 snapshot where newer observations differ. All production inspection below was read-only; no production rows, migrations, grants, RLS policies, Auth settings, secrets, Render configuration, or deployments were changed.

### GitHub and application state

- Default branch remains `main` at `df9d1045a380012ea82c7bb7638d3e31df98b13b`. The repository has 19 open draft PRs at this checkpoint; relevant current work includes finance/reconciliation PRs #235–#241, PayChangu Connect PR #233, and security PR #234.
- PR #234 now has head commit `dc711304469ac1c0bbbfa55059af40410d298655`. It proposes revoking direct `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` on two internal SECURITY DEFINER trigger functions. Its disposable PostgreSQL test now checks direct RPC denial for both API roles, confirms both triggers remain enabled, and confirms the school-insert trigger still seeds chart-of-accounts rows for the synthetic fixture schools after all migrations have run.
- GitHub Actions run #52245334255 for PR #234 completed as failure before any job steps were reported. The job has no step details and its downloadable log is unavailable (GitHub returned BlobNotFound). Treat this as an inconclusive CI startup failure, not a code-test result. GitHub's official status page reported no incidents on 2026-12-28, so no platform-wide outage has been established; the cause of this repository's pre-step failures remains unknown. Do not mark PR #234 validated until a real runner executes the test, type-check, and build.
- PR #144 remains open and draft, with `mergeable=false` against an older base SHA. Its diff removes public self-signup, but the current `main` version of `apps/web/src/AuthApp.tsx` still contains `supabase.auth.signUp`, signup state and the public account-creation form. The invitation-only change is therefore not live on main. Rebase/refresh PR #144 against current main and validate it before considering the authentication journey complete.
- Frontend package scripts include build, typecheck and Node tests; API package scripts include build, typecheck and Node tests. No local install, test, type-check or build commands were executed during this checkpoint.

### Supabase project — current read-only state

- Project `rtcpeatxwuisefdymocp` remains `ACTIVE_HEALTHY`, PostgreSQL 17.11.
- Migration history remains at 139 applied migrations; latest applied version is `20261226195044` (`financial_period_closure_audit`). The proposed PR #234 migration `20261227130000_revoke_public_trigger_function_execute` is not applied.
- The public schema currently has 76 tables; every listed table has RLS enabled.
- Aggregate counts still show populated production school data, including 2 schools, 5 memberships, 178 students and 179 guardians. Do not classify these as approved pilot or disposable data, and do not modify, clean up, provision, or invite anyone until the Founder resolves the environment/data discrepancy.
- A read-only privilege query confirmed that both `public.assign_active_class_fee_packages_to_enrolment()` and `public.seed_school_chart_of_accounts_after_school_insert()` currently have `EXECUTE` available to `anon`, `authenticated`, and `service_role`. The two anonymous-executable warnings and 110 authenticated-executable SECURITY DEFINER warnings remain present. The PR #234 migration has not changed production.
- Current advisor warnings also include 30 RLS auth-init-plan performance findings and disabled leaked-password protection. The performance advisor reports 145 unindexed foreign keys. These require targeted review; no blanket grants or policy changes were made.

### Render deployment and request-log checks

- The connected web service `edumanager-web-mvtd` and API service `edumanager-api-live` are configured to deploy from `main` and are not suspended.
- The latest observed live deployment for both services is commit `df9d1045a380012ea82c7bb7638d3e31df98b13b` from 2026-12-26. No deployment was initiated.
- The API service's Render `healthCheckPath` remains empty.
- Filtered request-log queries for 2026-12-27 07:06 UTC through 2026-12-28 07:06 UTC returned no HTTP 5xx entries for either service. Filtered API application logs returned no error/warning-level entries. These are bounded queries, not proof of uninterrupted uptime or end-to-end workflow health.

### Next dependency-aware work

1. Obtain a functioning GitHub Actions runner and validate PR #234 before any production approval.
2. Refresh PR #144 against current main; public signup remains present on main until that change is merged and deployed through the approved process.
3. Review authenticated SECURITY DEFINER functions individually and address RLS performance findings with isolated tests.
4. Configure API readiness monitoring only through a reviewed change and Founder-approved deployment.
5. Keep first-school provisioning and production-data cleanup blocked pending Founder reconciliation.


## Read-only live-state reconciliation — 2026-12-29

This checkpoint supersedes earlier snapshots where newer observations differ. The inspection was read-only. No production data, migrations, grants, RLS policies, Auth settings, secrets, Render configuration, deployments, merges, or school provisioning were changed.

### GitHub and application state

- The repository default branch remains `main` at `df9d1045a380012ea82c7bb7638d3e31df98b13b`. The current open work includes:
  - PR #144: invitation-only authentication; still draft and not mergeable against its recorded base SHA. The current `main` version of `apps/web/src/AuthApp.tsx` still contains `supabase.auth.signUp`, `authMode`, and `setAuthMode`. The signup-removal diff exists only on the PR branch; public signup remains in the main-branch source until reviewed and merged.
  - PR #233: PayChangu Connect for school fee collections; still draft. External sandbox checks remain pending, including Connect state passthrough, exact hosted-checkout webhook payload shape, and end-to-end test-mode checkout/retry/reconnect.
  - PR #234: direct EXECUTE revocation for two internal SECURITY DEFINER trigger functions; still draft and mergeable. Its migration has not been applied to production.
  - PR #245: finance period-close safeguards and readiness checklist; draft.
  - PR #246: payroll accounting integration; draft and stacked on PR #245.
  - PR #247: payroll liability remittances; draft and stacked on PR #246.
  - PR #248: configured-currency enforcement for finance documents; draft and stacked on PR #246.
  - PR #249: unique bank-reconciliation matching; draft and stacked on PR #248.
  - PR #250: fee-charge ledger posting and support for the `other` payment deposit method; draft.
- PR #250 includes coordinated changes across PostgreSQL migrations, the finance API/integration test and the finance UI. Its UI limits deposit-account choices to active, postable cash, bank or mobile-money accounts, with named payment methods mapped to the corresponding account class and `other` allowing an explicit selection. The PostgreSQL integration test has been added but is not confirmed as executed.
- The latest observed main-branch GitHub Actions run (#52329979546, run number 4855) completed with failure. Its only job, `validate`, has `steps: null` and no downloadable job log. This is an inconclusive runner/job-initialization failure, not evidence that application tests ran or failed. Do not mark the affected PRs validated until a real runner executes the checks.
- Repository scripts declare `pnpm -r test`, `pnpm -r build`, and `pnpm -r typecheck`; the web package additionally declares Node tests, build and typecheck scripts. No local install, test, type-check or build command was executed during this checkpoint.

### Supabase project — current read-only state

- Project `rtcpeatxwuisefdymocp` is `ACTIVE_HEALTHY`, PostgreSQL 17.11.
- The migration-history query returned 139 applied migrations. The latest applied version remains `20261226195044` (`financial_period_closure_audit`). The PR #234 trigger-function privilege migration is not applied.
- The public schema contains 76 listed tables, all with RLS enabled.
- Aggregate production counts include 2 schools, 3 global users, 5 school memberships, 178 students, 179 guardians, 177 class enrolments, and 43 audit events. These records are not classified as an approved pilot or disposable test data. Do not modify, clean up, provision, or invite anyone until the Founder resolves the environment/data discrepancy.
- Current security issues query reports 2 anonymous-executable SECURITY DEFINER functions, 110 authenticated-executable SECURITY DEFINER functions, and disabled leaked-password protection. The performance issues query reports 30 auth RLS initialization-plan findings. The health issues query returned no warning-level findings. These are current advisor outputs, not proof that every security control is correct.
- No individual student or guardian records were queried. No production changes were made.

### Render deployment and public status

- The connected static-site service has Render ID `srv-dc89njetlv9c73erif1g`, slug `edumanager-web-mvtd`, and URL `https://edumanager-web-mvtd.onrender.com`. It deploys from `main`, is not suspended, and its latest listed live deployment is commit `df9d1045a380012ea82c7bb7638d3e31df98b13b` from 2026-12-26.
- The API service `edumanager-api-live` has Render ID `srv-dc89bv9ksfps73913130`, deploys from `main`, and is not suspended. Its latest listed live deployment is the same commit from 2026-12-27. Its configured health-check path remains empty.
- The most recent returned API application log entries are from 2026-12-27 and show the process listening and successful root requests. This is not a current-day probe or end-to-end test. Public web and API URL opens through the available web reader were inaccessible, so direct external HTTP verification was not established in this checkpoint.
- Render's official status page reports all systems operational and no incident on 2026-12-29: https://status.render.com/. Provider-wide status does not prove EduManager-specific health.

### Next dependency-aware work

1. Restore reliable GitHub Actions execution and obtain real test/typecheck/build results for finance and security PRs.
2. Refresh PR #144 against current `main` and validate invitation-only sign-in, invitation acceptance, session restoration and password recovery; public signup remains present on `main` until the reviewed change is merged and deployed.
3. Validate PR #234 against its dedicated disposable PostgreSQL test database before considering a production privilege migration.
4. Review authenticated SECURITY DEFINER functions individually; do not blanket-revoke the 110 findings without checking each function's intended caller and server-side authorization.
5. Complete PayChangu sandbox verification before treating PR #233 as an operational payment integration.
6. Keep production school data, first administrator creation, migrations and deployments behind Founder review and explicit approval.
