# PayChangu school fee integration test cases

These checks must pass in a disposable database and PayChangu test mode before production migration or deployment.

| Area | Test | Expected result |
|---|---|---|
| Tenant isolation | School A connects an account and creates a checkout | Only School A's connection and intent are used |
| Tenant isolation | School B attempts to read School A's intent/status | Not found / denied |
| Connect state | PayChangu returns the original OAuth state on the redirect; unknown, expired or replayed state is tested | Valid state connects once; unknown/expired/replayed state is rejected. The published Connect guide does not explicitly document state passthrough, so verify this in sandbox before production |
| Connect token | Invalid access token is returned by PayChangu | No token is stored |
| Token storage | Inspect connection row and browser responses | Token is encrypted in database; plaintext never reaches browser |
| Checkout | Amount is zero, decimal, above int32 or above outstanding balance | Request rejected |
| Checkout | Multiple concurrent links reserve more than the remaining balance | The excess checkout is rejected |
| Checkout | School has not connected PayChangu | Checkout is rejected |
| Checkout | School is disabled/disconnected | New checkout is rejected |
| Verification | Browser returns without a successful provider verification | No receipt is created |
| Verification | Wrong tx_ref, currency, mode or amount | No receipt is created; intent requires review when provider confirms mismatched payment |
| Verification | PayChangu sends a failed-attempt webhook while hosted checkout remains open | Intent stays retryable; no receipt is created and the reservation remains until success or expiry |
| Checkout | EduManager fails to create or attach a hosted checkout URL | Local intent becomes failed and its reservation is released |
| Verification | Same successful webhook is delivered more than once | One fee receipt and one student-account allocation only |
| Verification | Student balance changes after checkout and payment now exceeds balance | Intent becomes review_required; no over-allocation occurs |
| Payment register | Verified payment is confirmed | Receipt appears as PayChangu in the register and student account balance decreases |
| Accounting | Cashier allocates receipt to posted fee charges and posts it | Balanced journal debits mobile-money clearing and credits student fee receivables |
| Disconnect | School disables PayChangu with a pending checkout | New links stop; the pending session can still be verified |
| Reconnect | School reconnects in a different mode while an older checkout is pending | New intents use the new mode and credential version; the older checkout continues to verify with its original mode and credential snapshot |

## Manual sandbox acceptance

1. Connect one test-mode school merchant.
2. Create a payment link for a student with a known outstanding balance.
3. Complete a successful test payment and verify the receipt, payment register and student balance.
4. Replay the webhook and confirm no duplicate receipt is created.
5. Test a checkout-creation failure or let a local reservation expire; confirm the reservation is released. A failed payment-attempt webhook must remain retryable until success or expiry.
6. Disconnect the school and confirm new checkouts are blocked.
7. Reconnect and test a second school to verify tenant isolation.
8. Allocate and post a PayChangu receipt through the existing Finance Fee Accounting workspace.
