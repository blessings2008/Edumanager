# EduManager parent notices — TumaSend SMS

## Scope

This integration sends published whole-school and parent/guardian notices to guardians who have explicitly opted in to SMS. The parent portal remains read-only: parents can view notices but cannot reply.

SMS is dispatched by the EduManager API, never by the browser. The API obtains recipients through permission-checked database RPCs, sends batches to TumaSend, and records provider batch identifiers. Recipient phone numbers and API credentials are not returned to the web client.

## Render API environment

Configure these variables on the EduManager API service:

- `TUMASEND_API_KEY`: a TumaSend API key. Start with a `ts_test_` key; switch to `ts_live_` only after a successful test.
- `TUMASEND_SMS_SENDER_ID`: the approved Sender ID bound to that key.
- `TUMASEND_WEBHOOK_SECRET`: a webhook signing secret of at least 24 characters. Use the same secret in TumaSend's webhook settings.
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`: existing API Supabase settings.
- `SUPABASE_SECRET_KEY`: required for applying signed delivery webhook events. Keep it server-side only.

Do not put any TumaSend or Supabase secret in a `VITE_*` variable or in the web service.

## TumaSend webhook

Configure this HTTPS endpoint in TumaSend:

`https://edumanager-api-live.onrender.com/api/v1/webhooks/tumasend`

Subscribe to `message.delivered` and `message.failed`. The API verifies `X-TumaSend-Signature` using HMAC-SHA256 over the exact raw request body before applying a status update. Other event types are acknowledged and ignored.

## Delivery behaviour

1. Publishing a whole-school or parent/guardian notice creates one queue record per opted-in guardian. Guardians linked to multiple active students receive one message for that notice.
2. Publishing triggers the API dispatch request. Staff with `notices:write` can also retry failed deliveries from the notice detail view.
3. TumaSend accepts batches of up to 1,000 E.164 phone numbers. Malawi local numbers beginning with `0` are normalized to `+265`.
4. A successful provider response is recorded as `sent`; signed delivery webhooks update it to `delivered` or `failed`.
5. A network timeout or provider 5xx is treated as ambiguous and left queued. Check the TumaSend dashboard before retrying, to avoid duplicate messages.
6. Notices remain available in the parent portal even when external SMS delivery fails.

The SMS is intentionally a concise alert containing the notice title and a reminder to open the Parent Portal. The full notice remains in the authenticated portal; this keeps SMS costs lower and avoids sending long multi-segment messages. Batches are capped at 1,000 recipients and paced to respect TumaSend's rate limits.

## Safe rollout

- Apply the database migrations through the normal reviewed migration workflow.
- Configure a TumaSend test key and approved test Sender ID.
- Configure the webhook secret and verify a signed delivery event.
- Test only with consenting test guardian numbers first.
- Confirm opt-in flags and phone-number accuracy with the school.
- Review TumaSend credits and the message length/cost before switching to a live key.

This integration does not yet send email or WhatsApp. Those channels should be added as separate delivery adapters after SMS is verified end-to-end.
