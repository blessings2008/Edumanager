# OneKhusa Platform Partner and Independent School Merchant Model

**Status:** Preferred proposal for provider discussion — not approved for production  
**Date:** 2026-12-13  
**Scope:** EduManager multi-school fee collection

## Executive position

Tambala Technologies prefers to operate as the technology/platform provider for EduManager, while each participating school is independently onboarded and recognised by OneKhusa as the merchant receiving its own school-fee collections.

The intended arrangement is:

- Tambala provides the EduManager software and technical integration.
- Each school completes its own merchant KYC and is associated with its own merchant account.
- Parents initiate payments for invoices belonging to that school.
- OneKhusa processes the payment and credits the relevant school's merchant account.
- OneKhusa settles funds to the bank account verified for that school, according to its settlement process.
- EduManager receives authenticated payment notifications and updates the relevant school's invoice and finance ledger.
- Tambala bills schools separately for EduManager subscriptions and services.

This is the preferred direction for discussion, not a confirmed OneKhusa-approved structure. In particular, the public API documentation does not establish whether unrelated legal entities can be represented as merchant accounts under Tambala's organisation ID.

## Questions that must be answered by OneKhusa

### 1. Organisation and legal merchant structure

- Can Tambala register as an approved technology/platform partner?
- Can independent schools, each a separate legal entity, be created as merchant accounts under Tambala's `organisationId`?
- Or must every school have its own OneKhusa organisation ID?
- Who is the legal merchant and account holder in each permitted structure?
- Can Tambala manage the technical integration without owning or controlling school funds?

The Create Merchant API demonstrates that an organisation can create merchant accounts. It does not by itself prove that the accounts may represent unrelated legal entities. Obtain written compliance approval for the exact structure.

### 2. School KYC and settlement-bank ownership

- Can each school complete its own KYC and beneficial-ownership checks?
- Can each merchant account link a commercial bank account legally owned by that school?
- Which documents, signatories and verification steps are required?
- Can OneKhusa expose KYC status and outstanding-document requirements to EduManager?
- What happens when a school's registration, ownership or bank details change?

### 3. API-driven onboarding

- Does OneKhusa provide partner APIs for submitting KYC documents and creating/activating independent school merchants?
- If not, can it provide a co-branded onboarding link or partner-assisted onboarding process?
- Which parts of merchant activation must be completed in the OneKhusa portal?
- Can each school be approved independently before live collections are enabled?

Creating a merchant account through an API is not the same as completing KYC or receiving production approval.

### 4. Payment routing and settlement

- Can EduManager initiate a collection using the specific school's merchant account and merchant-scoped credentials?
- Is the payment credited to that school's own merchant balance?
- Can the school be settled to its own verified bank account without funds passing through Tambala's merchant balance or bank account?
- Is settlement automatic or manually initiated, and what schedules, fees, reserves, limits and holds apply?
- Can Tambala view transaction status for support and reconciliation without withdrawal authority?

The documented settlement process includes merchant balances and settlement operations. Do not assume immediate direct-to-bank routing for each parent payment without provider confirmation.

### 5. Credentials, permissions and platform operations

- Does every school merchant receive its own API key and secret?
- Can Tambala securely operate the integration server-side on behalf of each school under a partner agreement?
- Is there a platform-level delegated permission model?
- Can a school revoke Tambala's integration independently?
- How are key rotation, webhook secrets, staff permissions and audit trails handled?

OneKhusa documents merchant-scoped access tokens. EduManager must never share a token across merchant accounts or expose API secrets in browser/mobile code.

### 6. Commercial and operational terms

Obtain the complete partner and school pricing schedule for collections, cards, mobile money, bank transfers, settlement, payouts, refunds, reversals, chargebacks and any monthly or onboarding fees. Clarify who pays each fee and whether the school or parent is charged.

## Regulatory and contractual gate

Ask OneKhusa to identify Tambala's proposed contractual role: technology provider, platform partner, payment agent, marketplace operator or another category. Request written details of the obligations that apply to Tambala and each school.

Do not conclude that Tambala is automatically exempt from Reserve Bank of Malawi authorisation merely because OneKhusa processes and settles the payments. The legal classification depends on the real contracts, account ownership, control of payment instructions, access to funds and operational activities. Obtain independent Malawi legal/regulatory advice before production launch.

Tambala's EduManager subscription revenue should be billed separately from school-fee collections. An accountant should confirm the correct tax and revenue-recognition treatment.

## Technical direction after written approval

If OneKhusa approves the partner/sub-merchant structure and legal review supports it:

- Maintain a school-to-merchant mapping with a unique merchant account association for every enabled school.
- Keep each school's API credentials and webhook secrets isolated in server-side secret storage.
- Create payment intents tied to the authenticated school, issued invoice, amount, currency and idempotency key.
- Initiate payment requests using the selected school's merchant context.
- Verify webhook signatures against the correct merchant/event secret before parsing or accepting the event.
- Atomically reconcile confirmed collections and reversals into the existing school finance ledger.
- Keep provider transaction references and immutable audit entries for every event.
- Prevent one school from viewing another school's transactions, balances, statements or settlement details.
- Keep subscription invoices and Tambala service charges separate from school tuition transactions.

Do not implement pooled balances, school-to-school transfers, or a Tambala-controlled payout workflow as a fallback.

## Current PR #124 implementation status

PR #124 contains an early sandbox prototype with a school-to-merchant mapping, merchant-scoped token/client logic, a fail-closed collection route, signed webhook intake and atomic settlement/reversal database routines.

The prototype is not production-ready:
- Provider persistence and secret-resolution adapters are not fully wired into the server.
- No real OneKhusa credentials or merchant accounts have been used.
- The current code and schema require review against OneKhusa's written answer on the organisation and independent-merchant structure.
- The current PR has not been merged and its migrations have not been applied to a hosted database.

## Go/no-go criteria

Do not merge or deploy the payment implementation for production activation until all are satisfied:

1. OneKhusa confirms in writing how independent schools can be represented and onboarded.
2. OneKhusa confirms school-level KYC, merchant ownership and settlement-bank arrangements.
3. OneKhusa confirms the payment-routing and settlement lifecycle.
4. OneKhusa supplies the partner agreement, fees, KYC checklist and sandbox certification process.
5. Independent Malawi legal/regulatory advice confirms Tambala's permitted role and obligations.
6. The revised implementation passes security, tenant-isolation, webhook replay, reversal and reconciliation tests.
7. The Founder separately approves production credentials, merchant activation and live collections.
