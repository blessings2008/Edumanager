# EduManager — Delivery Roadmap

> **Scope update (2026-11-19):** Use [PRODUCT_AND_IMPLEMENTATION_SPECIFICATION.md](./PRODUCT_AND_IMPLEMENTATION_SPECIFICATION.md) as the current founder-approved delivery plan. This earlier roadmap records historical progress and partial foundations; its narrower phase ordering and deferred-module scope must not override the new specification.

This roadmap is dependency-aware. Dates will be added only after the scope and daily progress are verified.

## Phase 0 — Product and engineering foundation
- [x] Create repository overview.
- [x] Document product vision and MVP boundaries.
- [x] Document proposed architecture and tenant model.
- [x] Define security and privacy baseline.
- [ ] Confirm initial school workflows with at least one prospective school.
- [ ] Confirm stack and deployment constraints.
- [ ] Establish app workspace, linting, formatting, and test commands.

**Exit criteria:** the first implementation can begin without unresolved foundational decisions that would force a major rewrite.

## Phase 1 — Application foundation
- [x] Create web and API applications.
- [x] Add shared contracts and environment validation.
- [ ] Set up PostgreSQL and a repeatable migration workflow.
- [ ] Implement users, schools, memberships, and school onboarding.
- [ ] Implement authentication, sessions, and account recovery.
- [ ] Add role/permission checks and tenant-isolation tests.
- [ ] Build initial school setup wizard.
- [ ] Review and apply the schema-contract alignment migration, then verify it against a clean database before runtime integration.
- [ ] Wire the PostgreSQL 17 runtime-role inspector into fail-closed startup checks, provision and verify a least-privilege runtime role, and confirm the live connection cannot assume privileged or tenant-table-owner roles.

**Exit criteria:** two test schools can be created, users can be assigned to each, and cross-school access tests pass.

**Verified partial foundation (not phase-complete):** shared identity contracts, fail-closed membership/context checks, role-permission primitives, and student relationship policy functions exist with unit tests. Student records are independent of optional portal accounts; guardian links target student records; teacher access is derived from class/subject/academic-period assignments and active enrolment. Resource-policy inputs and relevant relationship rows are now snapshotted once before evaluation; malformed rows, throwing accessors and revoked proxies fail closed. These functions are not yet connected to authenticated school-data routes, database repositories, or tenant-isolation integration tests.

**Verified partial authentication boundary (not authentication complete):** the API has an injected provider-neutral adapter seam and a protected `/api/v1/me` endpoint. Missing or invalid adapters fail closed, the accepted principal contains only an active global user ID, identity fields are snapshotted once (throwing accessors are rejected), and the identity response sets `Cache-Control: no-store`. No credential verifier, provider, session lifecycle, account recovery or school-membership middleware is configured; the authentication roadmap item remains pending.

**Verified partial tenant-membership boundary (not persistence integration):** a protected `/api/v1/schools/:schoolId/context` route now requires authentication and an injected resolver. The API validates that the returned user and school match the authenticated user and requested scope, snapshots each resolver field once, rejects throwing accessors, validates the membership ID and role, discards extra claims, and sets `Cache-Control: no-store` on successful school-context responses. Shared contracts now include a provider-neutral resolver factory that validates a server-loaded user, school and membership snapshot through `buildTenantRequestContext`. It snapshots every persisted record and field exactly once, rejects throwing accessors and revoked proxies, and passes detached values into the context builder to prevent role changes between validation and use. A PostgreSQL membership-reader adapter performs a single parameterized join and fails closed on malformed IDs or non-singleton results. It snapshots request identifiers, the executor query method and the result row collection once, with regression tests for accessor-backed inputs/results and executor replacement. API integration tests now compose the authenticated school-context route with the shared resolver and trusted membership snapshots, proving a School A membership cannot obtain School B context even when query/header/principal extras are forged. A PostgreSQL transaction helper now pins the validated user, school and membership identifiers with transaction-local settings, runs repository callbacks through a frozen query-only executor that does not expose pooled-connection release, and limits that executor to the callback lifetime. A conservative SQL guard rejects multiple statements, top-level transaction/session commands, Unicode-escaped identifiers and direct `set_config` calls before forwarding callback SQL; it is defense-in-depth, not a complete SQL parser, and cannot prevent indirect side effects inside arbitrary database functions. The executor shallow-copies query parameter arrays at invocation so later slot/length mutation cannot alter dispatched arguments (nested parameter objects are not deep-cloned). It waits for callback-started queries to settle before commit/rollback, including when the callback itself rejects, and rejects later calls through retained executor references. These are adapter and policy-path tests only, not live database isolation. Neither adapter nor transaction helper is configured in the server entry point; no runtime pool, role validation, RLS policies, live membership lookup or school-data route is connected. Membership resolver exceptions are normalized to generic 503 responses regardless of status codes attached to persistence errors. The schema-alignment migration, school-membership integration and tenant-isolation roadmap items remain pending.

**Verified partial runtime-role safety foundation (not live startup enforcement):** a PostgreSQL 17 catalog inspector now supplies the provider-neutral safety contract through one parameterized query. It checks the current role, the login's complete `SET ROLE` closure, RLS enablement, table ownership and inherited owner privileges. Unit tests use an injected fake executor. A separate disposable PostgreSQL 17 CI integration test now exercises the per-checkout runner with real temporary roles and a test-owned RLS policy across two schools; it verifies connection-level role inspection and test-policy isolation, but not the Supabase project's policy expressions, grants or application-schema isolation. The inspector and runner are not wired to a production pool or startup path.


**Verified per-checkout PostgreSQL connection guard (not runtime wiring):** a provider-specific runner now inspects each physical connection immediately after pool checkout and before tenant work, using the same captured query/release methods for inspection and the transaction. Unsafe or unknown leases are discarded before transaction start. This is per-checkout verification, not proactive inspection of idle connections, and it adds one catalog query per tenant transaction. The runner is not configured in the server entry point; the Phase 1 startup, least-privilege production role, application-schema RLS and two-school isolation exit criteria remain pending.



**Verified disposable PostgreSQL 17 runner integration coverage (test-only):** an opt-in CI integration test now exercises the verified transaction runner with temporary roles, a test-owned RLS policy and two concurrent physical pool connections. It checks school-scoped reads, cross-school update/delete filtering, cross-school insert rejection and rejection of a runtime role that can assume the table owner. It also verifies that user, school and membership transaction-local settings are cleared on both reused pool connections after commits, a rolled-back cross-school insert, and a repository callback failure rollback. The CI workflow provisions an ephemeral PostgreSQL 17 service; the 2026-11-27 pull-request run passed all 110 tests with no skips, including the callback-failure rollback path. This does not configure the server entry point or verify the Supabase project's policies/grants; production runtime wiring and Phase 1 application-schema isolation exit criteria remain pending.

## Phase 2 — School administration
- [ ] School profile and branding.
- [ ] Academic years and terms.
- [ ] Classes, streams, and subjects. (Frontend preview sections exist; school-scoped persistence remains pending.)
- [ ] Staff profiles and teacher assignments.
- [ ] Student enrolment and student records.
- [ ] Guardian profiles and verified student links.
- [ ] Student promotion and historical class records.

**Exit criteria:** a school can configure its structure and maintain complete student/staff records.

## Phase 3 — Academic operations
- [ ] Attendance registers.
- [ ] Assessment categories.
- [ ] Grading scale configuration.
- [ ] Mark entry and validation.
- [ ] Review and approval workflow.
- [ ] Result calculation and report cards.
- [ ] Secure result publication.

**Exit criteria:** a school can complete a term's attendance and assessment workflow with reproducible results.

## Phase 4 — Role-based portals
- [ ] Administrator workspace.
- [ ] Teacher workspace.
- [ ] Student portal.
- [ ] Parent/guardian portal.
- [ ] Notices and school announcements.
- [ ] Responsive and low-bandwidth usability review.

**Exit criteria:** each role sees only its permitted functions and records on mobile and desktop.

## Phase 5 — Fees and finance
- [ ] Fee structures by academic period.
- [ ] Student fee statements/invoices.
- [ ] Manual payment recording.
- [ ] Receipts and payment history.
- [ ] Outstanding balance reports.
- [ ] Reversal and adjustment workflow.
- [ ] Financial audit tests.

**Exit criteria:** balances and receipts are traceable, consistent, and auditable.

## Phase 6 — School identity and domains
- [ ] School subdomains.
- [ ] School branding and portal identity.
- [ ] Custom-domain verification.
- [ ] TLS and domain lifecycle handling.
- [ ] Domain collision and tenant-routing tests.

**Exit criteria:** a school can use a readable platform subdomain and, after verification, its own domain without weakening tenant isolation.

## Phase 7 — Pilot and launch readiness
- [ ] Pilot with a small number of schools using test or consented data.
- [ ] Accessibility and performance checks.
- [ ] Security review and tenant-isolation retest.
- [ ] Backup and restore drill.
- [ ] Data export and offboarding procedure.
- [ ] Admin and school user documentation.
- [ ] Monitoring, alerting, and incident response notes.
- [ ] Production deployment and onboarding checklist.

**Exit criteria:** pilot feedback is addressed, critical security tests pass, and operational recovery is demonstrated.

## Later backlog

Admissions, online exams/CBT, timetables, assignments, library, payroll, transport, boarding, mobile applications, provider payment integrations, and advanced analytics will be evaluated after the MVP is proven.


### Verified frontend progress
- [x] Add an interactive academic workspace preview with overview, classes/streams, subject catalogue and assessment schedule sections.
- [x] Add sample academic-year timeline, class-level filtering and responsive academic summary cards.
- [ ] Connect academic workspace to authenticated, school-scoped repositories and APIs.
- [ ] Implement persistent academic years, terms, class/subject relationships, assessment setup, grading and results only after tenant isolation and identity boundaries are verified.


### Verified frontend preview progress
- [x] Add student directory search, class/status filters, and read-only sample profile details.
- [ ] Implement authenticated student records, guardian verification, enrolment history, and school-scoped persistence.


### Verified frontend preview progress — staff
- [x] Add searchable staff directory with department/status filters and read-only sample profiles.
- [ ] Implement verified staff identity, school-scoped access, employment records and authorised staff administration.


### Verified frontend preview progress — attendance
- [x] Add sample attendance date/session controls, student/class search, class/status filters and explicit status updates.
- [ ] Implement historical registers, school-scoped attendance persistence, authorised corrections and audit history.


### Verified frontend preview progress — finance
- [x] Add illustrative finance overview, fee schedule breakdowns, student fee statements, outstanding-balance filters and recent payment activity.
- [ ] Implement approved school-specific fee schedules, persistent student ledgers, payment reconciliation, receipts, adjustments/reversals and financial audit history after tenant-safe access is verified.


### Verified frontend preview progress — timetable
- [x] Add timetable weekday switching, class/teacher filters, lesson search and read-only lesson details.
- [x] Add temporary in-browser lesson creation with convenience-only class, teacher and room overlap checks.
- [ ] Implement school-scoped timetable persistence, authoritative server-side conflict checks, teacher availability and controlled publishing.


### Verified frontend preview progress — notices
- [x] Add searchable notices, category/status filters, pinned updates, detail views and compose/publish preview.
- [x] Add temporary in-browser archive and pin interactions.
- [ ] Implement verified recipient targeting, consent/preferences, delivery adapters, read receipts, delivery history, persistence and school-scoped authorization.


## Verified delivery update — 2026-12-03

- Supabase Auth login/session handling, global identity mapping, authenticated membership discovery and the password-recovery implementation are merged to `main`. Recovery email delivery still needs an end-to-end verification.
- The live Supabase project has seven recorded migrations and 12 RLS-enabled public tables; all currently contain zero rows. The Auth identity and school-record read-policy migrations are applied. No school or first administrator has been provisioned.
- Authenticated read-only endpoints now cover academic years, academic terms, classes, students, guardians, student-guardian links and enrolments. The draft authenticated workspace PR #78 consumes the academic-years, academic-terms and classes endpoints with real loading/error/empty states; it remains unmerged and undeployed pending CI and Founder review.
- The remaining Phase 1 gates are production least-privilege runtime-role verification, a complete policy/grant review, application-schema cross-school integration tests, and a safe school provisioning workflow. Read-only endpoints do not satisfy write-path or pilot-readiness criteria.
- Render API is attached to `main`; Render web is still attached to `feature/web-auth-session-onboarding`. Neither service was changed in this session. Do not switch deployment branches or deploy PR #78 without Founder approval.
- The Supabase security advisor currently reports informational no-policy findings for `school_domains` and `audit_events`. Keep them closed until a narrowly scoped server-side policy/use case is designed and tested.

**Next dependency-aware work:** finish CI and review for PR #78; then add component-level tests for the authenticated workspace and verify the web/API journey in a controlled test tenant. Production school provisioning remains blocked on the Founder's pilot-school and administrator authorisation.


### Verification refresh — 2026-12-04
- [x] PR #78 authenticated academic workspace branch passes GitHub Actions tests, type-check and production build.
- [ ] Founder review and merge of PR #78.
- [ ] Controlled authenticated end-to-end verification using an explicitly authorised test tenant; do not create production school data for this check.
- [ ] Align the live Render web deployment with an approved reviewed branch only after Founder approval. The live web service currently tracks `feature/web-auth-session-onboarding`; the API tracks `main`.
- [ ] Complete runtime database-role/grant verification and application-schema cross-school tests before enabling school-record writes.


### Verified workspace completeness improvement — 2026-12-05
- [x] Fetch academic years, terms and classes using the API pagination contract instead of silently displaying only the first 100 records.
- [x] Verify the 10,000-record safety ceiling with a one-row probe, accepting exactly 10,000 records and rejecting overflow rather than reporting incomplete totals as complete.
- [ ] Add a dedicated frontend component-test setup and cover multi-page responses, malformed pages, membership switching and session expiry.
- [ ] Complete controlled authenticated end-to-end verification; this remains blocked on an authorised test tenant/account and is not a reason to provision production school data.


## Founder-controlled pilot provisioning gate (2026-12-11)

- [x] Keep the no-membership application journey invitation-only until the Founder selects and authorises the pilot school.
- [ ] Implement the Founder-approved pilot provisioning workflow with server-side authorization, auditability, and an explicit first-administrator approval step.
- [ ] Verify provisioning against an isolated test environment before any production school data is created.


### Provisioning authorization blocker (2026-12-11)

- [x] Prepare a Supabase migration revoking direct `PUBLIC`, `anon`, and `authenticated` execution of current and legacy public/private school-provisioning RPCs; retain service-role access for a future approved server path.
- [x] Add disposable PostgreSQL integration coverage for denied authenticated execution and retained service-role access.
- [x] Pass GitHub Actions tests, TypeScript type-check, and production build for the migration and test.
- [ ] Complete Founder review and approve the production migration separately.
- [ ] Design a separate audited, Founder-authorized provisioning path before enabling pilot setup.
- [ ] Apply the reviewed migration to production only after explicit approval.


## Live production readiness checkpoint — 2026-12-17

This checkpoint is based on a read-only inspection of Supabase project `rtcpeatxwuisefdymocp` and the repository default branch. It supersedes older roadmap notes that describe production as having only the initial migration or an empty school schema.

- [x] Confirm live migration history: 71 migrations applied; latest `20261217072026_fix_student_transfer_expiry_and_enumeration`.
- [x] Inventory public schema: 50 base tables.
- [x] Obtain aggregate counts without retrieving student/guardian row contents: 2 schools, 2 users, 3 memberships, 2 students, 2 guardians, 2 student-guardian links, 1 class enrolment, 1 invitation and 13 audit events.
- [ ] Reconcile the origin and authorization of the two existing school records. They are not evidence of a Founder-selected pilot school. Preserve records until reviewed; no new provisioning is authorized.
- [ ] Review 65 authenticated-executable SECURITY DEFINER functions individually; validate caller identity, membership, permission, school scope, ownership and fixed search path. Do not blanket-revoke.
- [ ] Review 32 RLS-enabled/no-policy tables and document the intended server-only or policy-controlled access path for each.
- [ ] Enable Supabase leaked-password protection through an approved Auth configuration change.
- [ ] Independently verify Render web/API service revisions, health and logs; this run could not verify them through public web inspection or an unambiguous connected Render account.
- [ ] Run a controlled end-to-end smoke test using an explicitly authorized non-production tenant; do not create production school data for testing.
- [ ] Obtain a fresh passing GitHub Actions result for the current default-branch head before treating the release as validated; the status endpoint returned no check entries for the inspected commit.

**Release gate:** production contains school-specific records whose origin is not yet reconciled. Do not select a pilot from those records, create another school, invite the first administrator, delete data, apply further production migrations, or change production Auth/security settings without the applicable Founder approval. Malawi defaults remain MWK and Africa/Blantyre.


### Render and authentication UX verification — 2026-12-17
- [x] Identify the intended Render web/API services in the Tambala org account. Both track `main`, have auto-deploy enabled and are not suspended.
- [x] Verify latest web and API deployments both run commit `59390367475315cee2f7f2858a18b95292664aa6`; Render logs report successful web build and API startup. API root HEAD/GET returned 200.
- [ ] Configure an API health-check path after implementing and testing a dedicated readiness endpoint; current Render `healthCheckPath` is empty.
- [ ] Reduce/split the 816.26 kB minified web entry bundle (208.91 kB gzip); Vite warns above the 500 kB threshold.
- [ ] Review and merge invitation-only authentication UX correction in draft PR #144; the public create-account UI contradicts the Founder-controlled onboarding gate. This correction is not deployed.
