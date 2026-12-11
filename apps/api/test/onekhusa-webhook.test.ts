import assert from "node:assert/strict";
import testCase from "node:test";
import { createHmac } from "node:crypto";
import {
  authenticateOneKhusaWebhook,
  parseOneKhusaWebhookHeaders,
  parseOneKhusaCollectionWebhook,
  verifyOneKhusaWebhookSignature,
} from "../src/integrations/onekhusa-webhook.js";

const body = Buffer.from('{"transactionReferenceNumber":"EDU20261200001","amount":125000,"status":"success"}');
const secret = "event-specific-sandbox-webhook-secret";
const signature = createHmac("sha512", secret).update(body).digest("hex");
const headers = {
  "x-onekhusa-webhook-event": "payrequest.success",
  "x-onekhusa-webhook-signature": signature,
  "x-onekhusa-merchant-account-number": "12345678",
};

testCase("OneKhusa webhook verifies exact raw bytes with HMAC-SHA512", () => {
  assert.equal(verifyOneKhusaWebhookSignature(body, secret, signature), true);
  assert.equal(verifyOneKhusaWebhookSignature(Buffer.from(body.toString() + " "), secret, signature), false);
  assert.equal(verifyOneKhusaWebhookSignature(body, "wrong-secret", signature), false);
});

testCase("OneKhusa webhook parser requires supported event, signature and merchant headers", () => {
  assert.deepEqual(parseOneKhusaWebhookHeaders(headers), {
    eventCode: "payrequest.success",
    signature,
    merchantAccountNumber: 12345678,
  });
  assert.equal(parseOneKhusaWebhookHeaders({ ...headers, "x-onekhusa-webhook-event": "unknown.event" }), null);
  assert.equal(parseOneKhusaWebhookHeaders({ ...headers, "x-onekhusa-webhook-event": "payment.success" }), null);
  assert.equal(parseOneKhusaWebhookHeaders({ ...headers, "x-onekhusa-merchant-account-number": "1234" }), null);
  assert.equal(parseOneKhusaWebhookHeaders({ ...headers, "x-onekhusa-webhook-signature": "abc" }), null);
});

testCase("OneKhusa webhook selects the secret for the exact event and merchant account", async () => {
  const calls: Array<{ eventCode: string; merchantAccountNumber: number }> = [];
  const authenticated = await authenticateOneKhusaWebhook({
    rawBody: body,
    headers,
    secrets: {
      resolve: async (input) => {
        calls.push(input);
        return input.eventCode === "payrequest.success" && input.merchantAccountNumber === 12345678
          ? secret : null;
      },
    },
  });
  assert.equal(authenticated?.eventCode, "payrequest.success");
  assert.equal(authenticated?.merchantAccountNumber, 12345678);
  assert.deepEqual(calls, [{ eventCode: "payrequest.success", merchantAccountNumber: 12345678 }]);
});

testCase("OneKhusa webhook rejects wrong event secret and never falls back", async () => {
  const calls: string[] = [];
  const authenticated = await authenticateOneKhusaWebhook({
    rawBody: body,
    headers,
    secrets: {
      resolve: async ({ eventCode }) => {
        calls.push(eventCode);
        return eventCode === "payrequest.reversed" ? secret : null;
      },
    },
  });
  assert.equal(authenticated, null);
  assert.deepEqual(calls, ["payrequest.success"]);
});

testCase("OneKhusa webhook rejects invalid headers before looking up secrets", async () => {
  let lookups = 0;
  const authenticated = await authenticateOneKhusaWebhook({
    rawBody: body,
    headers: { ...headers, "x-onekhusa-webhook-event": "not-supported" },
    secrets: { resolve: async () => { lookups += 1; return secret; } },
  });
  assert.equal(authenticated, null);
  assert.equal(lookups, 0);
});


testCase("OneKhusa authenticated collection payload maps provider reference and exact amount", async () => {
  const raw = Buffer.from(JSON.stringify({
    transactionReferenceNumber: "250905SLFVXD",
    transactionAmount: 320500.75,
    transactionDate: "2026-12-11T10:15:00Z",
    transactionStatusCode: "S",
    metaData: { referenceNumber: "EDU20261200001" },
  }));
  const signed = createHmac("sha512", secret).update(raw).digest("hex");
  const authenticated = await authenticateOneKhusaWebhook({
    rawBody: raw,
    headers: { ...headers, "x-onekhusa-webhook-signature": signed },
    secrets: { resolve: async () => secret },
  });
  assert.ok(authenticated);
  assert.deepEqual(parseOneKhusaCollectionWebhook(authenticated), {
    eventCode: "payrequest.success",
    merchantAccountNumber: 12345678,
    transactionReferenceNumber: "250905SLFVXD",
    merchantReferenceNumber: "EDU20261200001",
    amount: 320500.75,
    transactionStatusCode: "S",
    transactionDate: "2026-12-11T10:15:00Z",
  });
});

testCase("OneKhusa webhook rejects status/event mismatch and malformed transaction values", () => {
  const makeAuthenticated = (payload: Record<string, unknown>, eventCode: "payrequest.success" | "payrequest.reversed" = "payrequest.success") => ({
    eventCode,
    merchantAccountNumber: 12345678,
    rawBody: Buffer.from(JSON.stringify(payload)),
  });
  const base = {
    transactionReferenceNumber: "250905SLFVXD",
    transactionAmount: 320500.75,
    transactionDate: "2026-12-11T10:15:00Z",
    transactionStatusCode: "S",
    metaData: { referenceNumber: "EDU20261200001" },
  };
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated(base))?.amount, 320500.75);
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated({ ...base, transactionStatusCode: "S" }, "payrequest.reversed")), null);
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated({ ...base, transactionAmount: -10 })), null);
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated({ ...base, transactionAmount: 10.123 })), null);
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated({ ...base, metaData: {} })), null);
  assert.equal(parseOneKhusaCollectionWebhook(makeAuthenticated({ ...base, transactionReferenceNumber: "x" })), null);
});
