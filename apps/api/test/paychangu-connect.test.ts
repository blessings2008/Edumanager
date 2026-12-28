import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import {
  createPayChanguConnectLink,
  decryptPayChanguAccessToken,
  encryptPayChanguAccessToken,
  verifyPayChanguConnectedAccount,
} from "../src/paychangu-connect.js";

const key = randomBytes(32).toString("hex");

test("creates a PayChangu Connect authorization link with the requested scopes and webhook", async () => {
  let requestedUrl = "";
  const link = await createPayChanguConnectLink({
    clientId: "client-123", secretKey: "platform-secret-123456789",
    redirectUri: "https://api.example.com/api/v1/payments/paychangu/connect/callback",
    webhookUrl: "https://api.example.com/api/v1/payments/paychangu/school-fees/webhook",
    webhookSecret: "connect-webhook-secret-123456789",
    mode: "test",
    fetcher: async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ status: "success", data: { authorization_url: "https://paychangu.com/connect/authorize/abc" } }), { status: 200 });
    },
  });
  const parsed = new URL(requestedUrl);
  assert.equal(parsed.searchParams.get("client_id"), "client-123");
  assert.equal(parsed.searchParams.get("scope"), "payments:write payments:read");
  assert.equal(parsed.searchParams.get("mode"), "test");
  assert.equal(link, "https://paychangu.com/connect/authorize/abc");
});

test("accepts PayChangu Connect subdomains", async () => {
  const link = await createPayChanguConnectLink({
    clientId: "client-123", secretKey: "platform-secret-123456789",
    redirectUri: "https://api.example.com/callback",
    webhookUrl: "https://api.example.com/webhook", webhookSecret: "connect-webhook-secret-123456789",
    mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      status: "success", data: { authorization_url: "https://connect.paychangu.com/authorize/abc" },
    }), { status: 200 }),
  });
  assert.equal(link, "https://connect.paychangu.com/authorize/abc");
});

test("rejects a Connect URL outside PayChangu", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "client-123", secretKey: "platform-secret-123456789",
    redirectUri: "https://api.example.com/callback",
    webhookUrl: "https://api.example.com/webhook", webhookSecret: "connect-webhook-secret-123456789",
    mode: "test",
    fetcher: async () => new Response(JSON.stringify({ status: "success", data: { url: "https://evil.example/authorize" } }), { status: 200 }),
  }));
});

test("verifies the school account with its connected token", async () => {
  let authorization = "";
  const account = await verifyPayChanguConnectedAccount({
    accessToken: "school-access-token-123456789",
    fetcher: async (_url, init) => {
      authorization = String((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ status: "success", data: { merchant_id: "merchant-42", business_name: "School Merchant" } }), { status: 200 });
    },
  });
  assert.equal(authorization, "Bearer school-access-token-123456789");
  assert.deepEqual(account, { accountId: "merchant-42", accountName: "School Merchant" });
});

test("encrypts connected access tokens with authenticated encryption", () => {
  const encrypted = encryptPayChanguAccessToken("school-token-123456789", key);
  assert.notEqual(encrypted.ciphertext, "school-token-123456789");
  assert.equal(decryptPayChanguAccessToken({ ...encrypted, key }), "school-token-123456789");
  assert.throws(() => decryptPayChanguAccessToken({ ...encrypted, key: randomBytes(32).toString("hex") }));
});

test("rejects invalid encryption key length", () => {
  assert.throws(() => encryptPayChanguAccessToken("token", "short"));
});
