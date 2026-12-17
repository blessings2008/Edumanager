# EduManager Platform Subscriptions — Implementation Plan

**Status:** Engineering plan; no subscription prices or commercial terms approved.
**Scope:** Tambala-operated SaaS billing for schools. This is separate from each school's collection of tuition and other school fees.

## Product boundary

A school subscription controls access to EduManager platform capabilities. It must not be represented as a school fee invoice, payment, receipt, or balance. School fee collection remains inside the school workspace and is scoped to that school.

The subscription system is a platform-administration capability operated by Tambala. School owners may view their subscription and invoices, but cannot change plan prices, grant entitlements, mark invoices paid, extend grace periods, or suspend/reactivate an account.

## Proposed domain model

1. **Plans** — versioned plan catalogue with code, display name, description, currency, optional configured price, billing interval, status, feature entitlements and quantitative limits. Draft plans may have no price. A plan cannot be offered for purchase until its commercial fields are explicitly configured and activated.
2. **Plan versions** — preserve the terms attached to existing subscriptions. Editing a live plan must not silently change existing schools' entitlements or historical invoices.
3. **School subscriptions** — school, plan version, lifecycle status, start date, current billing period, renewal date, optional grace deadline, cancellation metadata and actor/audit references. Keep history; never overwrite old subscription periods.
4. **Subscription invoices** — immutable issued invoice snapshots containing school, subscription, line items, currency, amount, issue/due dates, status and document number. Drafts may be edited; issued invoices may not.
5. **Subscription payments** — append-only records of manually confirmed or provider-reconciled payments, with external reference, amount, currency, received date, method/provider and reconciliation status. Never treat a browser-submitted success message as proof of payment.
6. **Subscription events** — append-only lifecycle and administrative audit trail: plan assignment, renewal, payment confirmation, grace-period change, suspension, reactivation, cancellation and correction.
7. **Entitlement resolution** — compute the effective feature set and limits from the school's current subscription and plan version. User permissions remain a separate authorization layer. A user cannot gain access merely because a feature is included in a plan.

## Security and tenant isolation

- Platform billing records must live in a non-exposed schema and must not be readable or writable by `anon` or `authenticated` database roles.
- All platform mutations must pass through trusted API code and a Founder authorization check backed by the existing private platform-founder registry. Do not accept a client-supplied role, founder flag or school ID as proof of platform authority.
- School-facing subscription reads must resolve the authenticated user's active school membership and restrict results to that school.
- Never expose service-role credentials to the browser.
- Log every privileged change with actor, target school, reason, before/after values and request identifier.
- Use idempotency keys for payment confirmation, invoice issuance and provider webhooks.
- Subscription enforcement must fail closed for new privileged writes when status is suspended, but must not delete school records or block data export/appeal workflows.
- A billing outage must not accidentally mark schools paid, suspend schools, or extend access.

## Lifecycle

Proposed technical states: `draft`, `trialing`, `active`, `past_due`, `grace`, `suspended`, `cancelled`, `expired`.

Transitions must be explicit and audited. Scheduled expiry/suspension should be a deterministic server-side job with dry-run visibility and idempotent execution. No automatic suspension should be enabled until the grace-period and notification policies are approved.

## Payment-provider boundary

Start with controlled manual payment confirmation behind Founder-only administration. Keep provider integration behind an adapter interface. Do not activate live Airtel Money, TNM Mpamba, OneKhusa or other gateway collection until provider documentation, credentials, sandbox testing, settlement/reconciliation, refunds, dispute handling and written responsibilities have been verified.

A payment record is not a bank settlement. Reconciliation must compare provider/bank evidence with EduManager records.

## Commercial decisions deliberately left unconfigured

The following must be approved before plans can be offered to schools:
- Plan names, included modules and quantitative limits.
- Prices, currency and tax treatment.
- Billing interval and invoice due-date rules.
- Trial availability and length.
- Grace-period length and notification schedule.
- Suspension, reactivation, cancellation and refund rules.
- Whether prices are tax-inclusive and who bears payment-provider fees.

No guessed price, trial, billing period or grace period should be inserted into production configuration.

## Current implementation status

The draft PR now contains:
- Private schema for plans, immutable plan versions, school subscriptions, subscription invoices, payment evidence and lifecycle events.
- A school-owner/admin-only subscription and invoice read RPC, with a matching authenticated API route.
- Founder-only plan catalogue and school subscription overview RPCs.
- Founder-only draft plan creation, draft version creation, explicit plan-version activation and school subscription assignment endpoints. All mutations require request IDs and persist replay-safe results.
- Subscription assignment requires an active priced plan version, a school, explicit start/period dates and an audit reason. The database rejects a second current subscription for the same school and records an immutable administrative event.
- The Founder billing workspace can assign an active priced plan version to a school. Assignment does not issue an invoice or confirm payment.
- A school Subscription page shows the school's current platform plan and subscription invoices to school owners/admins.
- A Founder-only Platform billing workspace lists schools and subscriptions, creates draft plans and versions, and activates explicitly priced versions.
- CI provisions a separate PostgreSQL database for subscription integration tests and pulls the PostgreSQL service from the public ECR mirror to avoid the observed Docker Hub registry failures.
- Integration tests for schema permissions, school membership isolation, Founder checks, unpriced draft plans, activation constraints and idempotency.
- API tests for school subscription visibility and Founder plan commands.

Implemented in the current draft branch: Founder-only invoice issuance for an active subscription's current period; invoice numbers and immutable issued line-item snapshots; explicit due date and tax amount inputs; and Founder-only manual payment confirmation with payment reference, received date, idempotency, partial-payment support and outstanding-balance checks. Invoice and payment evidence are append-only after issuance/recording. Founder invoice listing shows confirmed payment totals and outstanding balances.

A proposed module-to-entitlement mapping and direct Supabase access-surface audit is documented in [PLATFORM_ENTITLEMENT_MODULE_MAP.md](./PLATFORM_ENTITLEMENT_MODULE_MAP.md). It identifies the current API and browser-to-Supabase paths that must be protected. The mapping is an engineering proposal, not approved plan packaging. No individual module route or database policy is yet protected by the evaluator.

The entitlement evaluator is now included in this draft branch. It verifies active school membership and, when its rollout switch is explicitly enabled, checks school status, subscription status, current billing-period boundaries and the plan version's feature flags. The enforcement switch is initialized OFF and remains OFF; the migration does not change existing school access. Initial API enforcement is wired for school-record resources (students and academic setup) and all school finance routes, using the trusted server-side evaluator after tenant resolution. A separate server environment switch (`PLATFORM_SUBSCRIPTION_ENFORCEMENT_ENABLED=true`) is required before API guards call the evaluator; it defaults OFF so a not-yet-applied production migration cannot interrupt existing school access. A separate module map documents the proposed canonical keys and direct Supabase/RPC access surfaces. Direct Supabase/RPC modules and parent portal are not yet protected by subscription checks; quantitative limit enforcement and a controlled school-by-school rollout remain outstanding. The global switch must stay OFF until every access path is covered. No lifecycle automation is implemented.

Manual payment confirmation records an operator-reviewed payment reference only; it does not move money or independently verify bank/mobile-money settlement. Tax is not calculated: the Founder must enter an explicit amount for each invoice. No plan prices or tax policy are approved by this code, no production migration has run, and no real invoice/payment has been created.

## Delivery sequence and acceptance gates

1. **Schema and database tests:** plan versions, subscriptions, invoices, payment records and event log; foreign keys, uniqueness, immutable issued records, role denial and idempotency.
2. **Founder administration API:** plan configuration, assignment, invoice issuance and manual payment confirmation are implemented in draft branches. Renewal, lifecycle mutations and commercial policy remain separate gates.
3. **School subscription view:** current plan/status and invoice history are read-only for school owners/admins.
4. **Entitlement resolver:** database evaluator and default-off Founder rollout switch are implemented in this draft branch with PostgreSQL coverage. Next: map approved feature keys to API module route groups, enforce quantitative limits, and test cross-school isolation at the API boundary. Do not enable the switch before this work and product policy review.
5. **Billing operations:** bank/provider reconciliation, reminders, grace-period processing and suspension dry-run before any automatic enforcement.
6. **Provider adapter:** only after provider readiness and commercial/legal approval.
7. **Production rollout:** migration review, backup/rollback plan, tax and invoice policy approval, and no school subscriptions or charges created without explicit Founder approval.

## Not included in this first implementation

This system does not process school tuition, staff payroll, school expenses, school fee refunds, or school-to-bank transfers. It does not imply an active subscription, a paid invoice, or a live payment integration for any school.
