# EduManager launch pricing and add-on catalogue

**Status:** Founder-approved launch pricing direction  
**Currency:** Malawi Kwacha (MWK)  
**Subscription billing period:** Per academic term  
**Implementation status:** Commercial catalogue and pure pricing rules are implemented in shared contracts. Subscription activation, invoices, payment collection and entitlement enforcement are separate follow-up work.

This document supersedes the older proposed tier names and feature matrix in the initial product specification for launch pricing. It does not change school records or activate subscriptions.

## 1. Launch subscription prices

| Active students | Basic | Standard | Premium |
|---|---:|---:|---:|
| Up to 200 | K150,000 | K220,000 | K300,000 |
| 201–500 | K280,000 | K400,000 | K550,000 |
| 501–1,000 | K450,000 | K650,000 | K900,000 |
| 1,001+ | Custom quote | Custom quote | Custom quote |

Student count determines the subscription band. Staff accounts and parent portal users do not increase the student count. The school must not be encouraged to restrict staff or parent access to avoid a seat charge.

## 2. Included features

| Capability | Basic | Standard | Premium |
|---|:---:|:---:|:---:|
| Student records | Yes | Yes | Yes |
| Classes | Yes | Yes | Yes |
| Attendance | Yes | Yes | Yes |
| Exams and report cards | Yes | Yes | Yes |
| Parent portal | Add-on | Included | Included |
| Fee management | — | Included | Included |
| Timetables | — | Included | Included |
| Announcements | — | Included | Included |
| Mobile money collection | Add-on | Add-on | Included |
| Multi-campus capability | Add-on | Add-on | Included |
| Priority support | — | — | Included |

A plan entitlement and a user's permission are separate checks. Purchasing a tier or add-on never grants an individual staff member permission to view or change a record.

## 3. Add-on catalogue

| Add-on | Launch price | Availability and rules |
|---|---:|---|
| Parent portal | K50,000 per term | Basic only; included in Standard and Premium. |
| Mobile money fee collection | K50,000 per term | Basic and Standard; included in Premium. Provider transaction, settlement and withdrawal fees are separate. |
| Additional campus | K100,000 per campus per term | Basic and Standard; multi-campus capability is included in Premium. Complex campus groups may require a custom quote. |
| Additional staff training | K50,000 per session | One-off charge; travel or venue costs, if applicable, quoted separately. |
| SMS bundles | Verified provider cost + 20% markup | Prepaid; final bundle price must not be published until a provider and its current rates are verified. |

Do not charge for a feature already included in the school's active plan. Add-on purchases must have a start date, end date, price snapshot and audit event once subscription management is implemented.

## 4. Implementation and payment terms

- Initial implementation fee: K150,000–K250,000, quoted according to data migration complexity and training scope.
- Waiver: first five schools, only after an authorised approval is recorded. The waiver is not automatic and does not imply that every future school receives free setup.
- Annual prepayment: 10% discount when all three terms are paid upfront.
- The annual discount applies to recurring EduManager subscription and fixed recurring add-on charges. It does not apply to provider pass-through charges, SMS usage, one-off implementation, or additional training.
- Trial: up to 30 days, controlled and explicitly provisioned. Trial access is not a paid subscription and must not trigger payment collection.
- All prices are launch prices and may be revised for new contracts. Existing paid terms must retain their agreed price snapshot.

## 5. Commercial and product safeguards

1. Preserve school data if a school changes plan, downgrades, expires or cancels.
2. Never silently delete records or detach financial, academic or student records because a paid module becomes unavailable.
3. After any agreed grace period, restrict new writes to unavailable paid modules while retaining safe read/export access to existing school data.
4. Do not activate a subscription, charge a school, or change an existing school's entitlements without an authorised commercial action.
5. Record the plan version, student band, price, billing period, add-ons, discount, waiver and approval actor for every contract.
6. Payment-provider fees and settlement timing must be disclosed separately from EduManager's own charges.
7. No live payment-provider credentials, provider integration or recurring charge behaviour is introduced by the pricing catalogue.

## 6. Shared pricing contract

The canonical pure pricing rules live in `packages/contracts/src/pricing.ts`. API and web code should consume this shared source rather than duplicating tier names, prices or feature keys.

The contract includes:
- student-band selection and term price quotes;
- tier feature keys;
- add-on availability and included-in-plan checks;
- SMS cost-plus-markup calculation; and
- three-term annual prepayment discount calculation.

This contract is not, by itself, subscription enforcement. The next engineering phase must add versioned plan records, school subscription lifecycle, add-on assignment, audited platform administration and server-side entitlement checks before the plans are used to gate production modules.


## 7. Subscription database foundation

Migration `20261210070000_subscription_catalogue_and_school_subscriptions.sql` adds:
- Versioned global plans and term price bands.
- A feature catalogue and plan-to-feature mapping.
- Add-on catalogue and plan-specific included/optional availability.
- School subscription snapshots with plan version, student count, agreed per-term price, dates, status, trial, discount and implementation-fee details. Annual billing automatically snapshots three terms, the 10% discount and the resulting payable total.
- Add-on assignments with price/markup snapshots, annual prepayment discount totals for fixed recurring add-ons, and lifecycle status.
- School-scoped subscription lifecycle audit events.

The migration seeds only the global catalogue. It creates **zero** school subscriptions. All billing tables have RLS enabled; browser roles receive no direct table privileges. The trusted server role can read the catalogue and manage subscription records, but cannot modify the catalogue. Subscription audit events are immutable. No subscription mutation API or payment integration is enabled by this schema migration.\n\nThe API also contains a fail-closed entitlement resolver at `apps/api/src/domain/subscription-entitlements.ts`. It grants feature keys only for an in-date active subscription or unexpired trial, then adds features from active add-ons. It deliberately does not replace school membership or staff-permission checks, and it is not yet wired into live module routes.


## 8. Global platform administrator boundary

Migration `20261210080000_platform_administrator_access.sql` adds a global platform-administrator assignment table and append-only grant/revocation audit events. This permission is independent of school membership and school roles.

- No administrator is automatically seeded. A verified user must be explicitly granted the role through an approved provisioning process.
- The assignment and audit tables have RLS enabled and no browser-role grants. Grant and revocation events are generated automatically by database triggers and the event log is immutable.
- Only the server-side Supabase secret key can resolve active platform-administrator assignments.
- The API exposes `GET /api/v1/platform/access`, which requires a verified authenticated identity and an active global assignment. School owners and staff receive a denial unless separately appointed.

- Platform administrators can grant or revoke other users through protected server-side API actions; each action requires an actor, reason, and is automatically recorded. Self-revocation is blocked to reduce accidental lockout.
- Missing configuration or lookup errors fail closed. User-editable metadata and school roles are not accepted as proof of global access.

This establishes the authorization boundary. Audited plan and add-on assignment APIs, the restricted platform billing console, and the administrator grant/revoke screen are implemented in the subsequent sections. The migration does not appoint the founder or any other user and is not applied to production.


## 9. Controlled subscription feature enforcement

The API now has a server-side subscription feature resolver that reads the school's current subscription, plan-feature catalogue and active add-ons using the server-only Supabase secret. It evaluates lifecycle dates and trial expiry through the shared entitlement resolver.

- Finance API endpoints require `finance.fee_management` when enforcement is enabled.
- Schools without an active entitled plan are denied before finance handlers run.
- Entitlement lookup failures fail closed with a service-unavailable response.
- Enforcement is opt-in through `EDUMANAGER_SUBSCRIPTION_ENFORCEMENT=true`; it remains disabled unless explicitly enabled after production migration and a school-by-school subscription assignment/transition plan.
- Existing school access is therefore not changed by this code deployment alone.


## 10. Platform billing controls API

Migration `20261210090000_platform_billing_controls.sql` adds server-only, transactional procedures for assigning a school plan and assigning an optional add-on.

- `GET /api/v1/platform/billing/schools` lists active schools and their current active-student counts for plan assignment. `GET /api/v1/platform/billing/subscriptions` lists subscription snapshots and add-ons. Both require verified authentication and an active global platform-administrator assignment.
- `POST /api/v1/platform/billing/subscriptions` assigns a plan using the school's current active-student count, the effective plan version and the matching price band. It snapshots the price, billing period, annual discount, implementation fee and any approved waiver. The database enforces the first-five-school waiver cap. Replacing a current subscription cancels the old record and writes an audit event in the same transaction.
- `POST /api/v1/platform/billing/subscriptions/:subscriptionId/addons` assigns an available optional add-on. Included add-ons are rejected to prevent double charging. Fixed recurring add-ons follow the subscription's annual or term billing period; annual recurring add-ons receive the 10% discount. SMS assignments require verified provider cost and snapshot provider cost, 20% markup and final unit price.
- Every assignment requires an authenticated platform administrator actor and a reason. Database functions are executable only by `service_role`; browser roles have no direct billing-table access.
- The API supports pending, active and trialing subscription states. A trial requires an explicit future end date. A plan assignment requires an active school and at least one active student; student bands above the published price table require a custom quote.
- These endpoints do not issue invoices, process payments, connect to OneKhusa or charge a school. The restricted platform billing web console is available to verified platform administrators. Subscription cancellation/renewal workflows, invoicing, reconciliation and payment-provider integration remain follow-up work.


## 11. Platform administrator management and first-admin bootstrap

- `GET /api/v1/platform/administrators?search=` returns active EduManager application accounts matched by email, display name or exact application user UUID, alongside current platform access state and the latest 100 immutable grant/revoke events. It is restricted to verified platform administrators and uses server-only Supabase Auth Admin and database APIs.
- The platform billing workspace now includes an administrator directory, explicit grant/revoke actions, reason capture, confirmation prompts and a recent audit history. The API prevents self-revocation.
- Granting or revoking access is immediately effective because the API checks the active assignment on each protected request. Changes are recorded by the database audit trigger.
- The first administrator cannot use the normal console because no administrator exists yet. The one-time script `scripts/bootstrap-platform-admin.mjs` invokes the serialized database function `platform_bootstrap_first_administrator`. The function takes a transaction-level advisory lock, requires an active application user, refuses to run if any active platform administrator exists, and relies on the audit trigger to record the bootstrap event.
- Run the script manually only after the Founder explicitly approves the exact target account and reason. It requires `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_USER_ID` and `EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_REASON`. Do not put the secret in source control, frontend environment variables or chat. The script has not been run and no administrator has been appointed.
- The script is a one-time bootstrap path, not an API endpoint. Once the first administrator exists, all subsequent appointments and revocations must use the authenticated, audited administrator console.


## Subscription lifecycle controls

Platform administrators can suspend, resume, cancel and renew subscriptions through the protected billing workspace. Each transition is executed by the server-only `platform_transition_school_subscription` RPC, locks the subscription row, validates the current status and appends an immutable `school_subscription_events` record with the actor, reason, prior status and date snapshot.

- Suspension immediately blocks entitlements while preserving the contract and add-on snapshots.
- Resumption is allowed only for a suspended subscription whose paid/trial period has not elapsed.
- Cancellation immediately revokes entitlements, stamps `cancelled_at`, and cancels pending/active add-ons.
- New term subscriptions default to a four-month period and annual subscriptions to twelve months when no explicit end date is supplied (trial records remain governed by their trial end date).
- Renewal is allowed for past-due or expired subscriptions, or an active subscription whose recorded period has ended. It extends one term by four months or one annual period by twelve months and records the old/new end dates.
- Invalid transitions are rejected; browser roles cannot execute the lifecycle RPC.
- Renewal is a contract-record operation only. It does not create an invoice, collect payment, or confirm settlement.
- Migration `20261210120000_subscription_expiry_and_history.sql` adds a server-only, idempotent expiry processor. Supabase projects with `pg_cron` installed schedule it daily; platform administrators can also trigger a run from the billing workspace. Expiry events use a null actor to distinguish system automation from a human decision.

Migration: `20261210110000_platform_subscription_lifecycle.sql`.


## Billing history and expiry processing

Migration `20261210120000_subscription_expiry_and_history.sql` adds a server-only expiry processor that:
- Expires trials at their trial end date and active, past-due or suspended subscriptions at their paid period end date.
- Marks pending/active add-ons expired when the parent subscription expires.
- Appends an immutable `subscription.expired` event with the previous status, dates, timestamp and system source. The actor is null because expiry is automatic.
- Uses row locks with `SKIP LOCKED` and only selects due, non-expired records, making concurrent and repeated runs safe.
- Schedules a daily run when the Supabase `pg_cron` extension is installed. A protected platform administrator endpoint and billing-workspace action are available as a manual fallback.

The billing workspace also exposes a paginated, school-filtered history view through `GET /api/v1/platform/billing/history?schoolId=...`. It reads the immutable event ledger, including actor ID, event type, metadata, reason and timestamp. History is not a payment ledger: payment receipts, settlements, refunds and reconciliation require the separate payment integration and must not be inferred from contract events.

Expiry processing changes subscription entitlements but does not issue invoices, charge schools or alter payment records.
