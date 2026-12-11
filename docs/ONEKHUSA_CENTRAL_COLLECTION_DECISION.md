# OneKhusa Central Collection Model — Decision Proposal

**Status:** Proposed only — pending written OneKhusa approval and Malawi regulatory/legal review  
**Date:** 2026-12-11  
**Scope:** EduManager multi-school payments

## Executive decision

The product direction under consideration is one Tambala Technologies OneKhusa merchant account collecting EduManager school payments, with an internal school-by-school subledger and controlled settlement requests to each school's verified bank account.

This is a proposal, not an approved funds-flow arrangement. Do not enable live collections, payouts, or production credentials until OneKhusa confirms the model in writing and Tambala obtains appropriate Malawi legal/regulatory advice and any required authorisations.

## Intended user experience

- Schools can onboard and use EduManager without activating online payments.
- Tambala handles the provider integration, webhook configuration, sandbox testing, and technical operations centrally.
- Each payment is tied to an immutable school ID, invoice ID, provider transaction ID, amount, currency, and idempotency reference.
- School finance users see only their own reconciled ledger and settlement history.
- A school may request settlement only to a bank account that has passed the required ownership and verification checks.
- Settlement requests are reviewed and approved under a maker-checker process; no school can initiate a payout to an arbitrary destination.
- Manual/cash/bank/mobile-money recording remains available independently of OneKhusa.

## Proposed financial controls

1. **No commingled accounting:** Each school has a separate double-entry-style subledger and reconciliation report. Internal ledger balances are not represented as funds held in a segregated bank account.
2. **Provider balance is authoritative:** Only confirmed provider transactions and settlement/payout confirmations change the reconciled provider position.
3. **Pending vs available:** Pending provider funds, available funds, reserved amounts, and settled-to-school amounts are separate states.
4. **Immutable history:** Payment, reversal, fee, adjustment, and settlement entries are append-only. Corrections use compensating entries, never destructive edits.
5. **No cross-school netting:** One school's funds cannot cover another school's refunds, fees, deficits, or payout.
6. **Reconciliation before payout:** Payout eligibility is calculated from confirmed receipts, reversals, provider fees, prior settlements, reserves, and disputes.
7. **Dual control:** Tambala staff roles and approvals must be separated for payout creation and approval. All actions are audited.
8. **Idempotency and replay safety:** Duplicate webhooks and payout retries must not duplicate ledger postings or transfers.
9. **Disputes and reversals:** A school balance can be frozen or reduced only through documented, auditable entries and the applicable contractual process.
10. **Clear disclosure:** School terms must state who legally receives funds, who holds them, settlement timing, fees, refund responsibility, dispute handling, and insolvency treatment.

## Mandatory external gates

### OneKhusa written confirmation

Obtain explicit answers to all of the following before implementing the live central-collection model:

- Does OneKhusa permit Tambala Technologies to collect tuition and other school fees as merchant of record through one Tambala merchant account for multiple legally independent schools?
- Does OneKhusa support an approved platform, marketplace, education-collection, aggregator, or payment-facilitator arrangement for this use case?
- Can each school be represented as a distinct beneficiary/sub-merchant without each school operating its own API integration?
- Can OneKhusa settle or disburse each school's net proceeds to that school's verified bank account? Which API/product and beneficiary verification process applies?
- Are intra-organisation transfers restricted to merchant accounts within one OneKhusa organisation? If so, can transfers to independently owned school bank accounts be made through external disbursements?
- What KYC is required from Tambala, each participating school, each beneficial owner, and each settlement beneficiary?
- Does OneKhusa require a Reserve Bank of Malawi PSP/PSO authorisation, a contractual sponsorship arrangement, or other approval from Tambala for this model?
- What are the settlement, reserve, refund, chargeback, reversal, payout, transaction-fee, and reconciliation rules?
- Can OneKhusa provide a written partner onboarding checklist and a sandbox certification/test plan for this specific model?

### Malawi legal and regulatory review

Obtain advice from a qualified Malawi payments/regulatory professional and, where appropriate, written clarification from the Reserve Bank of Malawi. The Payment Systems Act 2016 contains licensing/authorisation restrictions for operating payment systems and payment services. OneKhusa states that it is licensed as a Payment System Operator; that fact alone does not establish that Tambala may independently receive, hold, allocate, or transmit funds for third parties under Tambala's merchant account.

The legal character of the flow depends on the actual contracts, account ownership, control of funds, settlement arrangements, and operational role. Do not assume that internal school ledgers or a OneKhusa API integration resolve licensing or safeguarding requirements.

## Technical direction — only after approval

If OneKhusa and counsel approve the model, revise the current school-per-merchant assumption to:

- One provider merchant configuration for the Tambala collection account, held server-side.
- School-scoped payment intents and immutable ledger entries, with provider transaction IDs unique across the central merchant account.
- Explicit allocation records linking each confirmed receipt to one school and one invoice.
- Separate fee, reserve, reversal, refund, and payout accounting.
- A payout request workflow with verified beneficiary accounts, limits, maker-checker approvals, and provider confirmation webhooks.
- Daily provider-to-EduManager reconciliation, exception queues, and auditable statements per school.
- No direct school access to provider credentials or the central merchant portal.

Do not simply repurpose the current one-merchant-per-school implementation by changing a configuration value. Its uniqueness constraints, credential model, webhook matching, settlement processing, and authorization boundaries must be reviewed for a central merchant.

## Current implementation status and safeguards

The existing OneKhusa work in PR #124 was designed around one merchant account per school and separate provider balances. It is sandbox-only and remains unmerged. It is not yet compatible with this proposed central-collection model.

Until the external gates are passed:
- Keep all provider calls mocked or sandbox-only.
- Do not create production merchant accounts, credentials, webhooks, or payout schedules.
- Do not apply Supabase migrations or change Render/production configuration for this proposal.
- Do not represent an EduManager school ledger balance as a segregated or guaranteed cash balance.
- Do not accept real school payments through the central account.

## Go/no-go criteria

Proceed to a live implementation only when all are true:
1. OneKhusa gives written approval for the precise multi-school collection and payout arrangement.
2. Malawi legal/regulatory advice confirms Tambala's role and any licence, authorisation, safeguarding, or contractual requirements.
3. OneKhusa supplies the sandbox and production KYC/certification checklist.
4. The revised ledger and payout design passes security, reconciliation, replay, reversal, and tenant-isolation tests.
5. Founder explicitly approves production activation and the operating/financial policies.
