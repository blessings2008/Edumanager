# EduManager — Malawi School Feature Scope and Repository Gap Audit

**Status:** Historical implementation baseline — not a current production-status report  
**Audit date:** 2026-12-02  
**Audited ref:** `main` at `3b7a974f359bb59e18db42122735872a224a60f8`  
**Potential pilot discussed:** Day Star Academy (preschool and primary through Standard 6); this was not a provisioning authorisation or confirmation that the pilot school had been selected  
**Product model:** Multi-school SaaS; school data isolated by tenant  
**Explicit exclusion:** PocketVault is out of scope. No PocketVault dependencies, savings workflows, integrations, or references are part of this delivery scope.

This document records the requested school-management feature scope against the repository as it existed on the audited commit. It is a historical snapshot, not a statement of current implementation or production status. Use the current implementation status and roadmap documents for later changes. A feature is not considered implemented merely because a screen, navigation item, mock record, interface, or design note exists.

## 1. Product scope

EduManager is one connected school-management platform with role-specific experiences:

- School administration: headteacher, school administrator and bursar capabilities, with permissions separated.
- Teacher workspace: assigned classes, attendance, marks and relevant student information.
- Student portal: the student's own approved academic and school information.
- Parent portal: verified access to one or more linked children.
- Tambala platform administration: school onboarding, plans, support and audited platform-level operations.

The first delivery focus is the school operating workflow: school setup, staff and student records, class/term structure, attendance, results, fees, receipts and parent communication. School-specific branding and URLs are part of the platform model. The existing founder-approved direction for integrated learning remains a later product capability; it must share the same school, student, class, subject and academic-period records rather than become a disconnected product.

### Explicitly out of scope for this delivery

- PocketVault, parent savings pots, savings balances, savings-to-fees transfers or any PocketVault integration.
- Live Airtel Money or TNM Mpamba payment processing until provider access, callback verification and settlement rules are confirmed. The finance ledger and manual payment recording/reconciliation come first.
- Automatic exam/result blocking solely because a balance is unpaid. Any school-configured clearance policy must have authorised override and audit history.
- Full payroll, advanced HR, inventory, transport, boarding and AI-based student decisions in the first school-management release.

## 2. Repository baseline

The audited `main` commit is `3b7a974f359bb59e18db42122735872a224a60f8`. The repository currently contains a React/Vite web preview, a Fastify API foundation, shared TypeScript contracts, Supabase identity migrations and security-focused tests.

### What is genuinely present

- Multi-school identity and membership schema foundation: users, schools, school memberships, school domains and audit-event scaffolding.
- Shared identity and tenant-context contracts, fail-closed authentication and membership adapter seams, role/permission primitives and student relationship policy functions.
- PostgreSQL tenant transaction, runtime-role inspection and tenant SQL safety primitives.
- PostgreSQL 17 disposable integration tests that exercise a test-owned RLS policy across two schools, including read/write isolation and connection-context cleanup.
- A school profile read route behind injected authentication, tenant membership and a server-side reader.
- A React dashboard preview with navigation for students, attendance, academics, timetable, finance, staff, notices, reports and settings.
- Malawi defaults in the initial schema: country code MW and timezone Africa/Blantyre. The preview formats amounts as MWK.

### Important limitations

- The API server entry point does not configure a real authentication provider, membership resolver, database pool or school-data repositories. Protected routes remain closed or return an unavailable response when adapters are absent.
- The documented Supabase state has only the initial identity migration applied. The schema-alignment migration is still repository-only and requires review and a controlled migration process.
- The database has no student, guardian, staff, class, academic-period, attendance, assessment, fee, invoice, payment, receipt, messaging or notification tables.
- The web app uses local sample data and browser state. It is not connected to persistent school records. The school switcher, help centre and several actions explicitly report that the relevant service is not connected.
- The current preview data includes sample schools and people. It must never be mistaken for real school data.
- No live provider integration, offline sync engine, installable PWA workflow, SMS delivery pipeline or production API deployment is established by this audit.

## 3. Feature-by-feature gap assessment

Status meanings: **Foundation** = relevant security or design primitive exists, but not an end-user feature; **Preview only** = UI/sample interaction exists without persistent backend behaviour; **Missing** = no verified implementation found on the audited commit.

| Area | Requested capability | Current status | Required implementation |
|---|---|---|---|
| Tenancy | Separate school records and memberships | Foundation | Complete production auth, membership lookup, tenant-aware persistence, RLS policies and live cross-school tests |
| Tenancy | School branding and profile | Partial foundation | Persist logo, colours, contact details, address and report identity; enforce school-scoped editing |
| Tenancy | School-specific URL/subdomain | Partial foundation | Complete domain provisioning, verification, resolution and safe hostname ownership checks |
| Tenancy | School roles and permissions | Foundation | Connect permission checks to every route and resource; separate headteacher, admin, bursar, teacher, student and guardian scopes |
| Portals | Admin/headteacher/bursar | Preview only | Real role-aware dashboards and server-authorised workflows |
| Portals | Teacher | Preview only | Assigned classes, subjects, attendance, marks and notices |
| Portals | Student | Missing | Verified student-account link and self-only access |
| Portals | Parent with child switcher | Missing | Verified guardian-child links and multi-child scoped access |
| Students | Admissions, profiles and class assignment | Missing | Student, guardian, admission, enrolment and historical class-placement model |
| Students | Guardians linked to children | Policy foundation only | Persist guardian records and active relationship links; verify relationship changes |
| Students | Excel bulk import with preview/errors | Missing | Template, validation preview, duplicate detection, partial error report and auditable commit |
| Fees | Fee structures by class and term | Missing | Configurable fee items, schedules, waivers and effective academic periods |
| Fees | Invoices, part-payments, instalments and receipts | Missing | Immutable ledger, invoice/payment allocation, receipt numbering, reversals and audit events |
| Fees | Arrears and promise-to-pay | Missing | Derived balances, follow-up records, due dates and reminders |
| Fees | SMS fee reminders | Missing | Consent/preferences, templates, queue, provider adapter, retries and delivery states |
| Fees | Airtel Money and TNM Mpamba | Missing | Provider-specific adapters, verified callbacks, idempotency and unmatched transaction reconciliation |
| Fees | QR clearance and result-hold policies | Missing | Optional configurable policy, expiry/verification, audited overrides and safeguards against automatic punitive blocking |
| Attendance | Fast present/absent/late register | Preview only | Persistent class/date register, bulk save, correction history and duplicate prevention |
| Attendance | Offline attendance | Missing | Local queue, sync state, conflict handling and safe retry |
| Attendance | Parent absence alerts | Missing | Trigger only after validated attendance save; deduplicate corrections and track delivery |
| Attendance | Trends and chronic absence | Missing | Configurable thresholds and explainable reports |
| Results | Spreadsheet-style marks entry | Preview only/limited | Persisted assessments, class/subject/period scoping, validation and safe draft saving |
| Results | Primary/JCE/MSCE grading profiles | Missing | Versioned configurable grading profiles, with school-specific overrides |
| Results | Totals, grades and positions | Missing | Deterministic calculations, tie handling and optional ranking |
| Results | Teacher comment bank | Missing | Reusable comments with teacher and school scope |
| Results | Branded printable report cards | Missing | Approved result snapshot, print/PDF generation and school branding |
| Communication | SMS-first parent messages | Missing | Contact verification, templates, consent, provider adapter and delivery history |
| Communication | Announcements | Preview only | Persisted school/class-targeted notices with role checks |
| Communication | Receipts/balances by SMS/WhatsApp | Missing | Triggered messages based on committed finance records |
| Insights | Headteacher morning view | Preview only | Trusted finance and attendance aggregates with traceable source records |
| Insights | At-risk attendance/marks alerts | Missing | Transparent thresholds, human review and audit trail |
| Insights | Term cash-flow view | Missing | Ledger-derived expected/collected/outstanding and expense data |
| System | Offline-first sync | Missing | Explicit pending/synced/failed state, retry and conflict resolution |
| System | Mobile-first, low-bandwidth PWA | Partial UI only | Responsive performance, service worker, installability, caching policy and accessibility checks |
| System | MWK and Africa/Blantyre defaults | Partial foundation | Consistent server-side money representation and timezone-safe dates across all modules |

## 4. Delivery sequence and exit criteria

### Milestone 0 — Make the foundation deployable and safe

1. Select and implement the authentication provider and persisted identity mapping.
2. Review and safely apply the schema-alignment migration through a controlled migration process.
3. Configure a restricted runtime database role and connection pool; wire startup role inspection and tenant transaction execution.
4. Implement and test application-schema RLS policies using persisted membership, not request-supplied role claims.
5. Add live two-school tests for reads, inserts, updates, deletes and relationship changes.
6. Add a repeatable migration workflow and lockfile-based dependency installation.
7. Keep real student and financial data disabled until all security exit criteria pass.

**Exit:** two isolated schools can authenticate, resolve membership and safely read/write only their own permitted records using the production-equivalent runtime role.

### Milestone 1 — Real school setup and student records

1. School onboarding/profile, branding and school URL resolution.
2. Staff invitations and granular role assignments.
3. Academic years, terms, classes, streams and subjects.
4. Student admissions/profile, guardian links and enrolments.
5. Excel import with preview, validation and error report.
6. Audit events for sensitive record changes.

**Exit:** a pilot school can be configured and its student register imported without sample data or manual database edits.

### Milestone 2 — Daily academic operations

1. Teacher assignments and timetable.
2. Attendance register with corrections and offline-safe queue.
3. Assessment setup, marks entry, moderation and approval.
4. Configurable grading and report-card generation.
5. Parent/student portals with relationship-scoped access.

**Exit:** teachers can complete attendance and marks for assigned classes; authorised school users can publish accurate report cards; parents see only linked children.

### Milestone 3 — Fees and communication

1. Fee schedules, invoices, instalments and immutable payment ledger.
2. Manual payment recording, allocation, receipts and reversals.
3. Arrears, promise-to-pay and bursar reports.
4. SMS provider adapter, delivery history and reminder rules.
5. Unmatched payment queue and reconciliation controls.

**Exit:** balances and receipts reconcile exactly to ledger entries; messages are traceable; payment retries cannot create duplicate settlements.

### Milestone 4 — Payment rails and management insights

1. Airtel Money and TNM Mpamba integrations after provider credentials and technical requirements are confirmed.
2. Verified callback processing and automated reconciliation.
3. Headteacher morning view, cash-flow reports and explainable at-risk indicators.
4. Optional QR clearance and configurable result-release policies with override audit.

**Exit:** all payment states are evidence-based, reports trace to source records, and optional policies are tested and auditable.

## 5. Pilot acceptance measures

The first pilot should prove the complete school workflow, not the number of screens. Measure:

- Time and error rate to import/register the school's student population.
- Whether guardian-child relationships are verified and correctly scoped.
- Attendance completion time per class and successful offline recovery.
- Marks-entry correction rate and report-card accuracy.
- Invoice/payment/receipt reconciliation accuracy, including partial payments and reversals.
- SMS delivery outcomes where the provider exposes delivery receipts.
- Cross-school access denials for every student, guardian, attendance, academic and finance endpoint.

## 6. Engineering rules

- Every school-owned record carries a school scope and every query is authorised against trusted membership.
- Never trust a school ID, role, guardian relationship or payment status supplied by the browser as proof of authority.
- Financial balances are derived from immutable, auditable ledger entries; never overwrite a balance as the source of truth.
- Offline attendance and marks may queue locally, but financial settlement is never represented as confirmed until the server verifies it.
- Provider integrations are replaceable adapters. Do not assume Airtel Money and TNM Mpamba have identical APIs or callback semantics.
- Parent access is relationship-based; student access is self-scoped; teacher access is assignment- and academic-period-scoped.
- Subscription entitlements and user permissions are independent checks.
- No real school records until the security milestone passes.
- Do not add PocketVault to any EduManager schema, workflow, plan or integration in this delivery.

## 7. Historical next engineering task

At the audited commit, the recommended next code milestone was to complete the deployable tenant-safe runtime boundary before building further finance or student routes. This recommendation reflects the state of the repository on 2026-12-02 only. Subsequent implementation, production findings and current priorities are tracked in `docs/IMPLEMENTATION_STATUS.md` and `docs/ROADMAP.md`.
