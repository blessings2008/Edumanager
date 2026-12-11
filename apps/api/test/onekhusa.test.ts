import assert from "node:assert/strict";
import testCase from "node:test";
import { createOneKhusaClient } from "../src/integrations/onekhusa.js";

const credentials = {
  apiKey: "sandbox-key",
  apiSecret: "sandbox-secret",
  organisationId: "ORG-SANDBOX-01",
  merchantAccountNumber: 12345678,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

testCase("OneKhusa client requests a token and initiates a sandbox collection", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = createOneKhusaClient({
    environment: "sandbox",
    credentials,
    now: () => Date.parse("2026-12-11T10:00:00.000Z"),
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/account/getAccessToken")) {
        return jsonResponse({ accessToken: "sandbox-token", expiresOn: "2026-12-11T10:05:00.000Z" });
      }
      return jsonResponse({
        merchantAccountNumber: 12345678,
        timedAccountNumber: "11005533",
        expiryDate: "2026-12-11T10:15:00.000Z",
        expiryInMinutes: 15,
      });
    },
  });

  const result = await client.requestToPay({
    amount: 125000,
    description: "Term 1 tuition",
    referenceNumber: "EDU20261200001",
    capturedBy: "finance@school.mw",
    idempotencyKey: "12345678-019b51ad-44fb",
  });

  assert.deepEqual(result, {
    merchantAccountNumber: 12345678,
    timedAccountNumber: "11005533",
    expiryDate: "2026-12-11T10:15:00.000Z",
    expiryInMinutes: 15,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.onekhusa.com/sandbox/v1/account/getAccessToken");
  assert.equal(calls[1].url, "https://api.onekhusa.com/sandbox/v1/collections/requestToPay/initiate");
  assert.equal((calls[1].init?.headers as Record<string, string>)["X-Idempotency-Key"], "12345678-019b51ad-44fb");
  assert.equal((calls[1].init?.headers as Record<string, string>).Authorization, "Bearer sandbox-token");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    merchantAccountNumber: 12345678,
    transactionAmount: 125000,
    transactionDescription: "Term 1 tuition",
    referenceNumber: "EDU20261200001",
    capturedBy: "finance@school.mw",
  });
});

testCase("OneKhusa client reuses a token only inside its merchant-bound instance", async () => {
  let tokenCalls = 0;
  let collectionCalls = 0;
  const fetcher = async (url: string | URL) => {
    if (String(url).endsWith("/account/getAccessToken")) {
      tokenCalls += 1;
      return jsonResponse({ accessToken: "account-token", expiresOn: "2026-12-11T10:05:00.000Z" });
    }
    collectionCalls += 1;
    return jsonResponse({
      merchantAccountNumber: 12345678,
      timedAccountNumber: "11005533",
      expiryDate: "2026-12-11T10:15:00.000Z",
      expiryInMinutes: 15,
    });
  };
  const first = createOneKhusaClient({
    environment: "sandbox", credentials, fetcher,
    now: () => Date.parse("2026-12-11T10:00:00.000Z"),
  });
  const second = createOneKhusaClient({
    environment: "sandbox",
    credentials: { ...credentials, merchantAccountNumber: 87654321 },
    fetcher: async (url, init) => {
      if (String(url).endsWith("/account/getAccessToken")) {
        tokenCalls += 1;
        return jsonResponse({ accessToken: "other-account-token", expiresOn: "2026-12-11T10:05:00.000Z" });
      }
      collectionCalls += 1;
      return jsonResponse({
        merchantAccountNumber: 87654321,
        timedAccountNumber: "11006644",
        expiryDate: "2026-12-11T10:15:00.000Z",
        expiryInMinutes: 15,
      });
    },
    now: () => Date.parse("2026-12-11T10:00:00.000Z"),
  });
  const input = {
    amount: 1000, description: "School fees", referenceNumber: "EDU20261200002",
    capturedBy: "finance@school.mw", idempotencyKey: "12345678-019b51ad-44fc",
  };
  await first.requestToPay(input);
  await first.requestToPay({ ...input, referenceNumber: "EDU20261200003", idempotencyKey: "12345678-019b51ad-44fd" });
  const secondResult = await second.requestToPay({
    ...input, referenceNumber: "EDU20261200004", idempotencyKey: "87654321-019b51ad-44fe",
  });
  assert.equal(tokenCalls, 2);
  assert.equal(collectionCalls, 3);
  assert.equal(secondResult.merchantAccountNumber, 87654321);
});

testCase("OneKhusa client rejects invalid collection input before making requests", async () => {
  let calls = 0;
  const client = createOneKhusaClient({
    environment: "sandbox", credentials,
    fetcher: async () => { calls += 1; return jsonResponse({}); },
  });
  await assert.rejects(() => client.requestToPay({
    amount: 100.123, description: "School fees", referenceNumber: "EDU20261200001",
    capturedBy: "finance@school.mw", idempotencyKey: "12345678-019b51ad-44fb",
  }));
  assert.equal(calls, 0);
});

testCase("OneKhusa client rejects a response for a different merchant account", async () => {
  const client = createOneKhusaClient({
    environment: "sandbox", credentials,
    fetcher: async (url) => String(url).endsWith("/account/getAccessToken")
      ? jsonResponse({ accessToken: "sandbox-token", expiresOn: "2030-01-01T00:00:00.000Z" })
      : jsonResponse({
          merchantAccountNumber: 87654321,
          timedAccountNumber: "11005533",
          expiryDate: "2026-12-11T10:15:00.000Z",
          expiryInMinutes: 15,
        }),
  });
  await assert.rejects(() => client.requestToPay({
    amount: 1000, description: "School fees", referenceNumber: "EDU20261200001",
    capturedBy: "finance@school.mw", idempotencyKey: "12345678-019b51ad-44fb",
  }));
});
