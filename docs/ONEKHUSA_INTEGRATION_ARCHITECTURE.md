# OneKhusa integration architecture (sandbox-first)

## Status

Design and implementation boundary only. No OneKhusa credentials have been supplied, no merchant accounts have been created, no provider requests have been sent, and no database migration or production setting has been changed.

## Product decision

Preferred direction: Tambala operates as an approved technology/platform partner, while each independently registered school is separately onboarded and recognised by OneKhusa as the merchant receiving its own school-fee collections. Each school's merchant account and settlement destination must remain isolated. Tambala must not pool school funds or receive tuition into its own merchant/bank account under this model.

This structure is **not yet confirmed by OneKhusa**. The public documentation proves that an organisation can create merchant accounts, but does not establish whether independent legal entities may sit under Tambala's organisation ID. OneKhusa must confirm whether this requires a platform/sub-merchant arrangement, separate organisation IDs, or another approved structure.

The OneKhusa merchant account remains the provider-side source of truth for payment and settlement status. EduManager keeps a mirrored, auditable school finance ledger for reconciliation and reporting; it is not a custodial wallet and must never imply that Tambala holds the funds.

## Verified provider flow

The OneKhusa documentation describes:
- Sandbox base URL: `https://api.onekhusa.com/sandbox/v1`; production base URL: `https://api.onekhusa.com/live/v1`.
- OAuth 2.0/OIDC access tokens with a five-minute lifetime, generated using an active merchant account's API key and API secret. OneKhusa explicitly forbids sharing an access token between merchant accounts or organisations; token caches must be isolated per merchant account.
- Organization ID and merchant account number are required identifiers.
- Request-to-pay creates a timed account number (TAN) that expires after 15 minutes.
- Collection notifications include `payrequest.success` and `payrequest.reversed`. The webhook headers include `X-OneKhusa-Webhook-Event`, `X-OneKhusa-Webhook-Signature`, and `X-OneKhusa-Merchant-Account-Number`.
- Financial requests require `X-Idempotency-Key`; keys must be 15–80 alphanumeric/hyphen characters and are retained by OneKhusa for 24 hours.
- Sandbox collections must be simulated only after the request-to-pay has been initiated.

Reference documentation:
- https://docs.onekhusa.com/api-reference/get-started/introduction
- https://docs.onekhusa.com/api-reference/get-started/quick-integration
- https://docs.onekhusa.com/api-reference/get-started/idempotency
- https://docs.onekhusa.com/api-reference/collections/request-to-pay-initiate

## School onboarding and credentials

1. Tambala first obtains written approval from OneKhusa for the platform-partner and independent-school merchant structure.
2. A school owner requests payment activation from EduManager. No automatic live merchant creation or activation occurs before provider approval.
3. The school completes its own OneKhusa KYC, beneficial-ownership verification and settlement-bank setup through the approved onboarding process. API-driven or co-branded onboarding is used only if OneKhusa explicitly provides it.
4. OneKhusa approves the school as a merchant and confirms the permitted organisation ID, merchant account number and settlement destination.
5. An authorised platform operator verifies the school-to-merchant mapping and records only the required identifiers and server-side secret references.
6. Each school's API key/secret and webhook secret are isolated in server-side secret storage. Never put credentials in browser code, ordinary school tables, logs or Git.
7. Enable the school only after sandbox verification and separate Founder approval for production activation. Tokens must be fetched and cached separately for each merchant account; never reuse a token across schools.

The organisation relationship, KYC workflow and merchant ownership remain provider-confirmation gates. Do not assume that a merchant account created under Tambala's organisation can legally represent an independent school.

## Collection lifecycle

1. An authenticated school finance user with `finance:write` selects an issued invoice and starts a collection request.
2. The API derives school and invoice context from the verified tenant membership; it never accepts a caller-supplied merchant account number.
3. The server checks that the invoice belongs to the resolved school, is issued, has a positive outstanding balance, and that the requested amount does not exceed the balance.
4. Create a local pending payment-intent record and unique provider reference before making the provider call. Enforce local idempotency so retries return the same pending intent rather than creating a second charge.
5. Obtain/refresh a short-lived OneKhusa token server-side and call Request To Pay with the school's merchant account and an idempotency key. Store the TAN and expiry on the intent.
6. Return only the payment instructions (TAN, amount, expiry, reference) to the school/parent UI.
7. Treat the TAN as pending until a verified provider notification or provider-side reconciliation confirms the collection.
8. On verified `payrequest.success`, atomically deduplicate the event, verify merchant account, reference, amount, currency, invoice, and intent state, then record the fee payment through a dedicated provider-settlement database operation.
9. On `payrequest.reversed`, record the reversal as a compensating ledger event and reverse/adjust the fee payment through a dedicated audited operation. Never delete the original payment record.
10. Expired, duplicate, malformed, unknown-reference, wrong-merchant, wrong-amount, or unverifiable events must not mark an invoice as paid. Quarantine them for reconciliation.

## Webhook security and reconciliation

- Verify the provider's documented HMAC-SHA512 signature over the exact raw request body using the secret configured for that specific webhook event, before parsing or trusting event fields. Use constant-time signature comparison. Resolve the event code and merchant account from the documented headers, then select the corresponding event-specific secret.
- Keep a unique provider event identifier (or a deterministic provider event fingerprint where the provider does not supply one) so webhook retries cannot post twice.
- Acknowledge quickly only after the event is durably accepted into an internal inbox; process the financial mutation asynchronously, transactionally, and idempotently. OneKhusa recommends a lightweight receiver and a prompt HTTP 200 response.
- Verify the provider's current transaction status when an event is missing, delayed, contradictory, or cannot be safely applied.
- Never trust a browser redirect, screenshot, TAN entry, client callback, or unverified webhook as proof of payment.
- Store raw webhook payloads only with strict access controls and retention limits; redact secrets and sensitive payer data from logs.

## School balance and disbursement

- Show each school's available balance from its own OneKhusa merchant account, with an as-of timestamp and reconciliation status.
- A school payout can target only the settlement account verified for that same merchant account.
- Payout requests require school-level finance permission, step-up confirmation, a unique idempotency key, a pending/approved/processing/succeeded/failed/reversed lifecycle, and a full audit trail.
- Do not promise instant withdrawals until OneKhusa confirms the relevant connector, limits, fees, settlement timing, and approval requirements.
- Do not let school users change the destination bank account through an ordinary payout request.

## Database boundaries

The first server-only schema migration is now present in `20261211140000_onekhusa_school_payment_intents_and_webhook_inbox.sql`. It adds the school-to-merchant mapping, payment-intent records, and verified webhook inbox. It deliberately does not store raw API keys or webhook secrets; only server-side secret references are stored. The migrations are repository-only and have not been applied to any hosted database.

A public `POST /api/v1/webhooks/onekhusa` intake route now captures the raw request bytes, verifies the event-specific HMAC secret, validates the event payload, and delegates durable inbox insertion to an injected server-side writer. The route returns 503 until its secret resolver and inbox writer are configured. It never marks an invoice as paid.

An authenticated tenant-scoped `POST /api/v1/schools/:schoolId/finance/invoices/:invoiceId/onekhusa-request` route has also been added. It requires `finance:write`, accepts only a validated idempotency key, derives the school from the verified membership, and delegates to an injected server-side requester. It returns only the payment-intent/TAN instruction fields and does not mark an invoice paid. The route currently fails closed with 503 because its persistence, per-school secret-resolution, and provider orchestration adapter is not yet wired in `server.ts`.

The schema includes:
- Per-school provider merchant configuration references (never raw API secrets).
- Payment intents with school, invoice, amount, currency, provider reference, merchant account, TAN, expiry, status, idempotency key, and timestamps.
- A provider-event inbox with a unique `(merchant_account_number, event_code, transaction_reference)` key, verified-event marker, processing status, and parsed payload metadata.
- An append-only provider transaction ledger for successful collections and reversals. This is now implemented in migration `20261211160000_onekhusa_atomic_settlement_and_reversal.sql`.
- Provider-only atomic settlement/reversal processing. It verifies the service role, active merchant, provider reference, exact amount, invoice state, and payment intent before inserting the existing fee payment/allocation records. Unmatched or inconsistent events are quarantined.
- Duplicate replay protection: a processed event returns `duplicate` without creating another payment. A reversal creates a compensating ledger entry and reverses the original fee payment instead of deleting it.
- The new settlement migration and disposable PostgreSQL integration test are repository-only and are not applied to production.
- Payout requests and immutable payout lifecycle/audit records remain outstanding.
- Strict RLS and service-role-only grants keep OneKhusa tables inaccessible to browser roles.

Provider webhooks do not call the manual `record_fee_payment` RPC. The dedicated private `process_onekhusa_webhook_event(uuid)` operation writes the fee payment, allocation, audit event, intent state, and append-only provider ledger atomically.

## Delivery sequence

1. Obtain written OneKhusa confirmation of the platform-partner, independent-school merchant, KYC, payment-routing and settlement model.
2. Complete independent Malawi legal/regulatory review and record the permitted roles and contractual obligations.
3. Finish and review the Founder-gated school-provisioning security change separately.
4. Review the current sandbox client, merchant mapping, webhook intake and atomic settlement/reversal routines against the provider-approved structure. The collection requester and webhook dependencies remain injection points and are not fully wired to Supabase in `server.ts`.
5. Extend the sandbox-only client to include documented transaction inquiry, typed provider errors and mocked HTTP tests.
6. Complete the sandbox harness for request-to-pay, simulated collection, webhook success, duplicate replay, reversal, expiry and reconciliation.
7. Only after provider and legal gates pass, complete security and tenant-isolation review, then request separate Founder approval for production credentials, school merchant activation and live deployment.

## Explicitly out of scope until approved

- Production OneKhusa credentials, KYC submission, merchant account creation, live collections, live payouts, production webhook configuration, and any production migration.
- Any commingling of school funds or automatic transfer of funds between schools.
- Any change to current school pricing, subscriptions, or launch-trial policy.
