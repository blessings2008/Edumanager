import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { createPayChanguCheckout, verifyPayChanguPayment, verifyPayChanguWebhookSignature } from "../src/paychangu.js";

test("creates a hosted MWK checkout and binds it to the generated transaction reference", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const result = await createPayChanguCheckout({
    secretKey: "test-secret-key-123456789",
    amount: 150000, currency: "MWK", txRef: "edu_test_20261224_0001",
    callbackUrl: "https://api.example.com/api/v1/payments/paychangu/callback",
    returnUrl: "https://app.example.com/billing/payment-result",
    title: "EduManager Basic", description: "Termly subscription",
    fetcher: async (_url, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: "success", data: {
        event: "checkout.session:created",
        checkout_url: "https://test-checkout.paychangu.com/session/123",
        data: { tx_ref: "edu_test_20261224_0001", currency: "MWK", amount: 150000, mode: "sandbox", status: "pending" },
      } }), { status: 200 });
    },
  });
  assert.equal(result.txRef, "edu_test_20261224_0001");
  assert.equal(result.checkoutUrl, "https://test-checkout.paychangu.com/session/123");
  assert.equal(requestBody?.amount, "150000");
  assert.equal(requestBody?.currency, "MWK");
});

test("rejects a checkout URL outside PayChangu", async () => {
  await assert.rejects(() => createPayChanguCheckout({
    secretKey: "test-secret-key-123456789", amount: 1000, currency: "MWK",
    txRef: "edu_test_20261224_0002", callbackUrl: "https://api.example.com/callback",
    returnUrl: "https://app.example.com/return", title: "EduManager", description: "Test",
    fetcher: async () => new Response(JSON.stringify({ status: "success", data: {
      checkout_url: "https://evil.example/checkout",
      data: { tx_ref: "edu_test_20261224_0002", currency: "MWK", amount: 1000, mode: "sandbox", status: "pending" },
    } }), { status: 200 }),
  }), /invalid checkout URL/);
});

test("verifies reference, successful status, currency and amount with PayChangu", async () => {
  const result = await verifyPayChanguPayment({
    secretKey: "test-secret-key-123456789", txRef: "edu_test_20261224_0003",
    expectedAmount: 150000, expectedCurrency: "MWK",
    fetcher: async () => new Response(JSON.stringify({ status: "success", data: {
      tx_ref: "edu_test_20261224_0003", status: "success", currency: "MWK", amount: "150000",
      reference: "PC-123", mode: "test",
    } }), { status: 200 }),
  });
  assert.equal(result.providerReference, "PC-123");
  assert.equal(result.amount, 150000);
});

test("does not accept underpayment, wrong currency or pending status", async () => {
  for (const data of [
    { tx_ref: "edu_test_20261224_0004", status: "success", currency: "MWK", amount: 149999, reference: "PC-1" },
    { tx_ref: "edu_test_20261224_0004", status: "success", currency: "USD", amount: 150000, reference: "PC-1" },
    { tx_ref: "edu_test_20261224_0004", status: "pending", currency: "MWK", amount: 150000, reference: "PC-1" },
  ]) {
    await assert.rejects(() => verifyPayChanguPayment({
      secretKey: "test-secret-key-123456789", txRef: "edu_test_20261224_0004",
      expectedAmount: 150000, expectedCurrency: "MWK",
      fetcher: async () => new Response(JSON.stringify({ status: "success", data }), { status: 200 }),
    }));
  }
});

test("checks PayChangu HMAC signatures using the exact raw request bytes", () => {
  const raw = Buffer.from('{"status":"success"}');
  const secret = "webhook-secret-value-with-enough-length";
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyPayChanguWebhookSignature(raw, signature, secret), true);
  assert.equal(verifyPayChanguWebhookSignature(raw, "0".repeat(64), secret), false);
  assert.equal(verifyPayChanguWebhookSignature(raw, undefined, secret), false);
});


test("rejects a payment verified in the wrong PayChangu environment", async () => {
  for (const [expectedMode, returnedMode] of [["test", "live"], ["live", "sandbox"]] as const) {
    await assert.rejects(() => verifyPayChanguPayment({
      secretKey: "test-secret-key-123456789", txRef: "edu_test_20261224_0005",
      expectedAmount: 150000, expectedCurrency: "MWK", expectedMode,
      fetcher: async () => new Response(JSON.stringify({ status: "success", data: {
        tx_ref: "edu_test_20261224_0005", status: "success", currency: "MWK", amount: 150000,
        reference: "PC-MODE-1", mode: returnedMode,
      } }), { status: 200 }),
    }));
  }
});


test("rejects checkout creation when PayChangu returns the wrong environment or billing snapshot", async () => {
  await assert.rejects(() => createPayChanguCheckout({
    secretKey: "test-secret-key-123456789", amount: 150000, currency: "MWK",
    expectedMode: "test", txRef: "edu_test_20261224_0006",
    callbackUrl: "https://api.example.com/callback", returnUrl: "https://app.example.com/return",
    title: "EduManager", description: "Test",
    fetcher: async () => new Response(JSON.stringify({ status: "success", data: {
      checkout_url: "https://test-checkout.paychangu.com/session/123",
      data: { tx_ref: "edu_test_20261224_0006", currency: "MWK", amount: 150000, mode: "live", status: "pending" },
    } }), { status: 200 }),
  }));
});
