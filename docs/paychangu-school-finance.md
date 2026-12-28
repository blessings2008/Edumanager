# PayChangu school fee collections

## Integration model

EduManager uses **PayChangu Connect** for school collections. Each school connects its own PayChangu merchant account; fee checkout requests use that school's encrypted Connect access token. EduManager does not route all schools' collections through one central merchant account.

PayChangu documentation:
- [PayChangu Connect](https://developer.paychangu.com/docs/paychangu-connect)
- [Connect Link API](https://developer.paychangu.com/reference/connect-link)
- [Access token / connected account](https://developer.paychangu.com/reference/access-token)
- [Hosted checkout](https://developer.paychangu.com/docs/standard-checkout)
- [Transaction verification](https://developer.paychangu.com/docs/transaction-verification)

## Required PayChangu setup

Each school must already have its own PayChangu account. PayChangu Connect links that merchant account to EduManager; it does not require the school to share its API keys. EduManager does not add a platform commission or split—the connected school's funds are paid into that school's PayChangu wallet.

Create a Connect app in the PayChangu dashboard and configure:

- Redirect URL: `${API_PUBLIC_URL}/api/v1/payments/paychangu/connect/callback`
- Requested scopes: `payments:write payments:read`
- Webhook URL: `${API_PUBLIC_URL}/api/v1/payments/paychangu/school-fees/webhook`

Set these API environment variables on the Render API service:

- `PAYCHANGU_CONNECT_CLIENT_ID`: the Connect app client ID.
- `PAYCHANGU_CONNECT_WEBHOOK_SECRET`: a random secret used for the Connect webhook. Generate with `openssl rand -hex 32`.
- `PAYCHANGU_TOKEN_ENCRYPTION_KEY`: 32 random bytes encoded as 64 hex characters. Generate separately with `openssl rand -hex 32`. Keep this key stable; rotating it requires reconnecting existing school accounts.
- `PAYCHANGU_SECRET_KEY`: the server-side PayChangu key used to generate Connect authorization links.
- `PAYCHANGU_MODE=test` while testing.
- `API_PUBLIC_URL`: the public HTTPS origin of the API.

Do not put these values in browser-side environment variables or commit real secrets.

## School workflow

1. A school owner/admin with `finance:write` opens Student Fee Accounts and chooses **Connect PayChangu**. Cashiers and ordinary finance operators cannot connect or disable the merchant account.
2. The school owner/admin authorizes EduManager on PayChangu. The merchant account should belong to the school, not an individual staff member. The returned access token is verified against PayChangu and encrypted with AES-256-GCM before storage.
3. A finance user selects a student account, enters an integer MWK amount not exceeding the outstanding balance, and generates a hosted checkout link.
4. The parent/payer opens the hosted PayChangu checkout and pays the school directly.
5. EduManager verifies the transaction server-side against the school's connected token, expected transaction reference, MWK currency, amount and mode.
6. Only after successful verification does EduManager create a PayChangu receipt and allocate it to the student's fee account. The payment appears in the school payment register and reduces the outstanding balance.

## Safeguards

- Connect state is random, hashed in storage, short-lived and one-time.
- Connected tokens are encrypted at rest; they are never returned to the browser. Each checkout snapshots the credential version it started with, so reconnecting or switching test/live mode cannot silently change the merchant token used to verify an existing checkout. Superseded versions are pruned after their pending intents settle.
- The school is derived from the authenticated tenant context, not from client-supplied school metadata.
- Only active `school_owner` and `school_admin` memberships can connect or disable the school's merchant account; this is checked in both the API and database.
- A student/year balance lock and pending-intent reservation prevent multiple checkout links from oversubscribing the balance.
- Provider webhook signatures are checked against the exact raw request body.
- Webhooks and return-page status checks both verify with PayChangu; browser redirects alone never confirm a payment.
- Duplicate provider callbacks are idempotent.
- Failed-attempt webhooks do not close the checkout intent because PayChangu may keep the hosted checkout open for retries. The receipt is created only after a successful server-side verification.
- Amount mismatches or balance changes after checkout move the intent to `review_required`; EduManager does not silently over-allocate or invent a refund.
- Disabling PayChangu in EduManager blocks new checkout creation but preserves the encrypted credential so already-issued sessions can still be verified. To revoke the authorization itself, the school must remove EduManager from PayChangu Settings → Developer → Connect → Connected Apps.
- PayChangu fee receipts use the school's mobile-money clearing account in the existing fee-receipt ledger workflow.

## Accounting boundary

A successful provider payment is immediately recorded as a confirmed student-account receipt and updates the fee balance/payment register. The existing Finance Fee Accounting workspace remains responsible for allocating the receipt against posted fee charges and posting the balanced receipt journal. This initial integration does not silently post a journal into a closed/missing financial period.

## Deployment sequence

1. Configure the PayChangu Connect app and Render API secrets.
2. Review the migration `20261227110000_school_paychangu_fee_payments.sql` and run its database tests in a disposable PostgreSQL environment.
3. Apply the migration to the existing EduManager Supabase project only after review and explicit approval.
4. Deploy the API and web changes.
5. Connect a test-mode school account and run the payment, duplicate webhook, mismatch, disconnect and reconciliation tests.
6. Switch to live mode only after PayChangu live credentials and the school's own live merchant account are approved.
