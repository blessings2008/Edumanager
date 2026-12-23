# Founder Control Centre — Product Roadmap

**Status:** Planning baseline  
**Product:** EduManager platform administration  
**Audience:** Founder / authorised platform operators  
**Architecture principle:** Platform control is separate from school administration.

This document defines the intended long-term scope of the Founder Control Centre. It is a roadmap, not a claim that these capabilities are already implemented. Ship the platform in small, reviewable phases. Prefer read-only visibility before introducing privileged actions.

## 1. Product goals and operating principles

The Control Centre is the platform command centre for operating EduManager across all schools. It should answer:

- Is the platform healthy?
- Which schools, users, subscriptions and integrations need attention?
- What has changed, who changed it, and why?
- What action is safe and authorised to take next?
- Can the action be reversed or recovered if something goes wrong?

Non-negotiable principles:

1. **Tenant isolation:** every school-scoped query and mutation must enforce school scope server-side. Never rely on UI filtering.
2. **Founder ghost mode:** Founder identity and platform privileges remain intact, but Founder is excluded from ordinary school staff directories and school operational lists. Founder actions remain attributable in audit history.
3. **Least privilege:** platform endpoints require verified authentication and a database-side Founder/platform-role check. Never expose service-role credentials to the browser.
4. **Read-only first:** visibility and diagnostics precede mutation tools.
5. **Safe operations:** privileged actions require explicit confirmation, a reason, server-side permission checks, idempotency where applicable, audit events and a recovery path.
6. **No fake monitoring:** display a status only when backed by a real health check, metric or recent timestamp. Unknown is a valid status.
7. **Data preservation:** no destructive school, user, billing or data action without impact preview and recovery planning.
8. **Honest state:** distinguish active, pending, suspended, expired, unavailable, stale and unknown states.
9. **Observability:** privileged actions and sensitive reads should be attributable, with secrets and sensitive personal data redacted.
10. **Progressive delivery:** feature flags, staged rollout, automated tests and explicit production approval for migrations/deployments.

## 2. Global application shell

The shell should persist across all Control Centre sections.

### Global header
- Product identity and environment indicator (production/staging/development).
- Global search across schools, users, student references, invoices, audit events and support cases, subject to permission and privacy rules.
- Alert inbox with severity, timestamp, affected service/school and acknowledgement state.
- Pending approvals count.
- System-health summary with last-checked time.
- Founder profile, session security and sign-out.

### Navigation
Use a collapsible, searchable navigation grouped by operational domain:

1. Overview
2. Schools
3. Users & access
4. Billing & subscriptions
5. Security & audit
6. Infrastructure
7. Product & feature controls
8. Support operations
9. Data governance
10. Communications
11. Analytics
12. Integrations & developer tools
13. Approvals
14. Platform settings

Navigation should support direct URLs, breadcrumbs, saved filters and deep links. Every page needs loading, empty, error, stale-data and permission-denied states. Long tables need server-side search, filters, sorting and pagination.

## 3. Platform overview

A live operational dashboard, not just a collection of totals.

### Core metrics
- Total schools, active schools, onboarding schools, suspended schools and archived schools.
- Total platform users, active users and recently active users.
- Students enrolled, with date range and school filters.
- Active memberships by role and status.
- Trials, paid subscriptions, expired subscriptions and schools at risk of losing access.
- Recent platform activity and audit volume.

### Health and trends
- API availability, response latency and error rate.
- Web application availability.
- Database connectivity and query health where measurable.
- Redis connectivity and rate-limit store health.
- Background job/queue health if a queue system is introduced.
- Email, SMS and payment provider health only where real provider checks exist.
- Deployment status and last successful deployment.
- Time-series trends (24 hours, 7 days, 30 days, custom range).

### Alert cards
- Critical service outage.
- Sudden API error or latency increase.
- Redis unavailable or rate-limit store failing closed.
- Trial expiry and subscription entitlement mismatch.
- Failed background jobs.
- Suspicious authentication or rate-limit activity.
- Database backup or restore-readiness warning.
- Stale monitoring data.

Every metric must show its source, time window and last-updated time. Avoid implying uptime guarantees from a single successful health request.

## 4. School and tenant operations

### School directory
- Search by name, school ID, contact, status, plan and creation date.
- Filters for active, onboarding, trialing, paid, suspended, archived and attention-needed.
- School profile with verified identity, configuration, subscription, usage, users and recent activity.
- School-specific operational diagnostics that do not expose unrelated tenant data.

### School lifecycle
Future controlled actions:
- Provision a school.
- Activate or complete onboarding.
- Suspend and reactivate a school.
- Archive a school.
- Correct approved metadata.
- Transfer ownership or designate a new primary administrator.

Safeguards:
- Preview affected users, students, subscriptions, integrations and data.
- Require a reason and explicit typed confirmation for high-impact actions.
- Explain exactly what access changes and what data remains preserved.
- Do not hard-delete school data as a side effect of suspension or archival.
- Use reversible state transitions where possible; define retention and restoration windows.
- Require a second approval for irreversible or financially consequential operations where feasible.

## 5. Global users and access management

### Directory and profile
- Search by name, email, user ID or school.
- Show account state, creation date, last activity where reliably available, and all school memberships.
- Show each membership's school, role, status, invitation state and dates.
- Clearly distinguish account status from membership status.
- Show pending invitations, revoked memberships and suspended access.

### Access operations
Potential later actions:
- Invite or resend invitation.
- Revoke or restore a school membership.
- Change a school role, subject to policy and school ownership.
- Trigger a secure account recovery workflow.
- Review multi-school access and dormant accounts.

Controls:
- Never allow platform tools to silently bypass school ownership rules.
- Do not display password hashes, access tokens, parent PINs or raw secrets.
- Avoid direct password editing; use the identity provider's secure recovery process.
- Require reason capture and audit events for access changes.
- Keep Founder ghost-mode intact in school-facing lists.

## 6. Billing and subscriptions

### Platform billing view
- Plans, pricing versions and billing intervals.
- Trial start/end dates and remaining days.
- Paid subscription period, renewal date and entitlement status.
- Invoices, line items, payment attempts, receipts and reconciliation state.
- Failed, pending, reversed and disputed payments.
- Add-ons and custom quotes, clearly distinguished from persisted billing records.

### Operational capabilities
- Identify schools with no valid entitlement.
- Detect disagreement between subscription status and entitlement evaluator.
- Show trial reminders and delivery status.
- Track payment provider references and reconciliation timestamps.
- Support future plan changes, renewals, cancellations and invoice corrections only after the billing backend supports them.

### Financial safety
- No marking an invoice paid without verified payment evidence.
- No editing historical financial records without immutable adjustment history.
- No payment reversal/refund unless the provider integration supports it and the action is authorised.
- Separate estimates/quotes from actual invoices.
- All monetary values carry currency and billing-period context; Malawi default currency is MWK, but do not hard-code assumptions into global calculations.

## 7. Security and audit centre

### Audit explorer
- Search actor, action, school, entity type, entity ID and time range.
- Filter by severity/category and outcome where recorded.
- Show actor identity, timestamp, school context, action and affected entity.
- Keep raw metadata hidden by default; expose only safe, redacted fields.
- Preserve immutable attribution; never rewrite or erase Founder audit identity.

### Security visibility
- Authentication failures and unusual login patterns, if the identity provider exposes them.
- Parent portal failed attempts and lockouts.
- Rate-limit events and top affected routes/subjects.
- Circuit-breaker state, dependency and recovery transitions.
- Session and token revocation visibility where supported.
- Suspicious access patterns and cross-tenant access denials.
- Security configuration and privileged-role changes.

### Incident response
- Create incident record with severity, owner, timeline and affected services.
- Record investigation notes and linked audit events.
- Track mitigation, resolution and post-incident review.
- Provide a safe emergency procedure for disabling a compromised integration or rotating a credential.
- Never show secret values in logs or UI.

## 8. Infrastructure and reliability

### Services to monitor
- Render API and web services.
- Supabase project and Postgres availability.
- Redis availability, latency and memory/eviction signals where available.
- Storage provider and upload pipeline.
- Background workers/queues if introduced.
- Email, SMS and payment integrations.
- DNS/domain and certificate status where a reliable source exists.

### Metrics
- Request rate, latency percentiles and error rate.
- Database connection/pool health and slow-query indicators where available.
- Redis command latency, connection state and memory.
- Job queue depth, retries and dead-letter count if applicable.
- Deployment history, build status and current commit.
- Dependency circuit-breaker states.

Each component should show: current status, last successful check, last failure, recent trend, owner/runbook and relevant deployment. If no metric integration exists, show **Not monitored** rather than a fabricated green status.

## 9. Product controls and feature management

- Global feature registry with owner, purpose, rollout state and dependencies.
- Feature flags by environment, school cohort or percentage.
- Module availability and plan entitlements.
- Controlled rollout, pause and rollback.
- Configuration history and change audit.
- Kill switches only for clearly defined safety-critical features.

Feature flags must not become an alternative to authorisation. Every server-side feature remains permission-checked.

## 10. Platform configuration

- Platform identity and branding.
- Supported countries, currencies and locale formats.
- Timezone and date conventions.
- Default academic configuration templates.
- Billing defaults and trial policy.
- Email/SMS sender configuration and templates.
- Security policies and session settings.
- Global maintenance and incident banners.

Configuration changes need validation, preview, version history and rollback. School-specific settings remain school-owned unless explicitly defined as platform defaults.

## 11. Support operations

- Search a school and inspect safe diagnostic information.
- View school configuration, entitlement state, recent errors and relevant audit events.
- Maintain support cases, notes, status, owner and response history.
- Link cases to incidents and deployments.
- Generate a redacted diagnostic bundle for engineering support.

### Impersonation policy
Impersonation is **not** part of the initial scope. If ever introduced, it must require explicit reason and approval, be time-limited, show a persistent visible banner, restrict sensitive actions, log every action and provide immediate termination. Prefer read-only support access over impersonation.

## 12. Data governance and continuity

- Backup status and last successful backup.
- Restore-test history and recovery objectives.
- Data retention policy by data category.
- Export requests and status.
- Privacy/data access and deletion request workflow.
- Data integrity checks and orphan-record detection.
- Migration history and schema version.
- Storage usage and attachment lifecycle.
- Audit retention and tamper-resistance controls.

Never claim backups are restorable until a restore test has succeeded. Destructive data operations require a reviewed runbook, verified backup and explicit approval.

## 13. Communications and announcements

- Platform-wide announcements with audience targeting.
- School-specific operational notices where authorised.
- Maintenance windows and incident updates.
- Email/SMS delivery status and failure summaries.
- Draft, approval, schedule and publish workflow.
- Delivery receipts and opt-out/compliance controls.

Do not send messages to synthetic test contacts or unverified addresses. Preview audience and recipient counts before sending.

## 14. Analytics and product intelligence

- School onboarding funnel and activation.
- Active schools and user engagement over time.
- Module adoption by school cohort.
- Student, guardian and staff workflow usage.
- Retention and churn indicators.
- Trial conversion and subscription renewal.
- Feature adoption and support burden.
- Performance and reliability correlated with product usage.

Use aggregated reporting by default. Restrict personally identifiable data and small cohorts where re-identification is possible. Clearly label estimates and incomplete telemetry.

## 15. Integrations and developer operations

- Connected provider inventory and ownership.
- API key and webhook registry with scopes, status, last-used timestamp and rotation date.
- Webhook delivery history, retries and failures.
- Integration health and credential expiry alerts.
- API usage and rate-limit analytics.
- Versioned API documentation and deprecation notices.
- Environment separation for development, staging and production.

Never display raw API keys after creation. Store secrets in managed secret storage, rotate safely and audit access.

## 16. Founder approval centre

A single inbox for high-impact actions awaiting approval.

Each approval item should show:
- Requested action and target school/user/service.
- Requester and timestamp.
- Reason and business context.
- Impact preview and affected record counts.
- Risk level and reversibility.
- Evidence or linked incident/ticket.
- Proposed execution and rollback plan.

Possible approval categories:
- School suspension/archive.
- Privileged access changes.
- Billing corrections or refunds.
- Platform-wide announcements.
- Feature rollouts and kill switches.
- Data exports/deletion.
- Credential rotation and integration shutdown.

Approval must be separate from execution. The server revalidates permission and current state at execution time. Use idempotency keys and prevent stale approvals from applying to changed records.

## 17. Shared design and interaction requirements

- Responsive desktop-first operational interface that remains usable on mobile.
- Clear status labels with text and icon, not colour alone.
- Dense but readable tables with column controls and saved filters.
- Search, pagination and filtering performed server-side.
- Contextual detail drawers for quick inspection.
- Confirmation dialogs that explain impact in plain language.
- Reason capture for privileged actions.
- Skeleton loading, retry states and clear error messages.
- Accessible keyboard navigation and contrast.
- Consistent timestamps with timezone displayed.
- Currency and numeric formatting localised without losing exact values.
- Every data panel shows when it was last updated.

## 18. Delivery phases

### Phase 0 — Finish current read-only oversight (in progress)
- Complete platform overview, user directory and audit explorer.
- Show membership statuses.
- Add user-directory pagination.
- Search audit entity IDs.
- Count subscriptions only when currently within the entitlement date window.
- Add regression tests and a fresh code/security review.
- Apply migration only after review and explicit approval.
- Deploy and perform browser-level Founder access verification.

### Phase 1 — Operational visibility
- Add real health checks and source timestamps.
- Add alert inbox and service health overview.
- Improve school directory and school profile read-only views.
- Add support-safe diagnostics.
- Add subscription/trial operational visibility and reconciliation warnings.

### Phase 2 — Controlled school and access operations
- School lifecycle actions with impact previews and recovery plans.
- Membership and invitation operations.
- Account recovery hand-offs.
- Approval workflow, immutable audit trail and idempotency.
- No hard delete by default.

### Phase 3 — Security and infrastructure operations
- Rate-limit and circuit-breaker telemetry.
- Session/security events.
- Render, Supabase, Redis and integration health.
- Incident management and runbooks.
- Backup and restore verification.

### Phase 4 — Billing, product controls and governance
- Complete subscription lifecycle operations as backend capabilities mature.
- Payment reconciliation and controlled financial adjustments.
- Feature flags and staged rollouts.
- Data governance, exports and retention workflows.

### Phase 5 — Analytics, communications and automation
- Product adoption and retention analytics.
- Announcements and incident communications.
- Integration/API operations.
- Carefully scoped automation with approval gates.

## 19. Definition of done for every phase

A phase is not complete until:
- Requirements and permission boundaries are documented.
- API authorization is enforced server-side.
- Tenant isolation tests pass.
- Unit, integration and migration tests pass.
- Security review has no unresolved blocking findings.
- UI has loading, empty, error and permission-denied states.
- Audit events exist for sensitive actions.
- Metrics show real source and freshness.
- Rollback/recovery instructions exist for state changes.
- Staging verification is complete.
- Production migration and deployment are explicitly approved and verified.

## 20. Explicit exclusions until separately designed and approved

- Founder account deletion or removal of Founder memberships.
- Hiding or anonymising Founder audit activity.
- Cross-tenant data browsing without explicit platform-level authorization.
- Direct password/PIN/token inspection.
- Unlogged impersonation.
- Hard deletion of schools or users as a routine operation.
- Fake uptime, provider status or backup claims.
- Automatic messaging to synthetic test records.
- Production data seeding for demonstrations.
- Any client-side use of service-role credentials.

---

**Current implementation boundary:** the existing Founder Control Centre foundation is deployed. PR #154 is still a separate read-only oversight change under review. The modules in this roadmap are future work until delivered, tested, reviewed and deployed individually.
