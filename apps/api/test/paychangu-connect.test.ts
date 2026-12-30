import assert from "node:assert/strict";
import test from "node:test";
import {
  createPayChanguConnectLink,
  decryptPayChanguAccessToken,
  encryptPayChanguAccessToken,
  getPayChanguConnectedMerchant,
} from "../src/paychangu-connect.js";

const key = "0123456789abcdef".repeat(4);

test("encrypts and decrypts a connected merchant token with authenticated encryption", () => {
  const token = "merchant-access-token-with-enough-entropy-123456";
  const encrypted = encryptPayChanguAccessToken(token, key);
  assert.notEqual(encrypted.ciphertext, token);
  assert.equal(decryptPayChanguAccessToken(encrypted, key), token);
  assert.throws(() => decryptPayChanguAccessToken({ ...encrypted, tag: "AAAAAAAAAAAAAAAA" }, key));
});

test("rejects invalid encryption keys", () => {
  assert.throws(() => encryptPayChanguAccessToken("merchant-access-token-with-enough-entropy", "short"));
});

test("creates a Connect authorisation link using the app client and required payment scopes", async () => {
  let requestedUrl = "";
  let auth = "";
  const result = await createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/api/v1/payments/paychangu/connect/callback",
    mode: "test",
    fetcher: async (url, init) => {
      requestedUrl = String(url);
      auth = String((init?.headers as Record<string,string>).Authorization);
      return new Response(JSON.stringify({ status: "success", data: { url: "https://connect.paychangu.com/authorize/abc" } }), { status: 200 });
    },
  });
  const url = new URL(requestedUrl);
  assert.equal(url.pathname, "/connect/authorize-link");
  assert.equal(url.searchParams.get("client_id"), "connect-client-12345");
  assert.equal(url.searchParams.get("scope"), "payments:write payments:read");
  assert.equal(url.searchParams.get("mode"), "test");
  assert.equal(auth, "Bearer platform-secret-key-123456789");
  assert.equal(result, "https://connect.paychangu.com/authorize/abc");
});

test("reports safe PayChangu response diagnostics without leaking credentials", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      status: "error",
      message: "Invalid client secret=super-secret-value and token abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH",
    }), { status: 401 }),
  }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /http_status=401/);
    assert.match(error.message, /provider_status=error/);
    assert.match(error.message, /Invalid client/);
    assert.doesNotMatch(error.message, /super-secret-value|abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH/);
    return true;
  });
});

test("reports timeouts and network failures without exposing request details", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); },
  }), /timeout/);
});

test("rejects Connect links outside PayChangu", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({ status: "success", data: { url: "https://evil.example/authorize" } }), { status: 200 }),
  }), /invalid Connect authorisation URL/);
});

test("verifies merchant identity using the connected account token", async () => {
  let authorization = "";
  const result = await getPayChanguConnectedMerchant({
    accessToken: "merchant-access-token-with-enough-entropy-123456",
    fetcher: async (_url, init) => {
      authorization = String((init?.headers as Record<string,string>).Authorization);
      return new Response(JSON.stringify({ status: "success", data: {
        id: "merchant-42", business_name: "Example School", email: "finance@example.school",
      } }), { status: 200 });
    },
  });
  assert.equal(authorization, "Bearer merchant-access-token-with-enough-entropy-123456");
  assert.deepEqual(result, { merchantId: "merchant-42", merchantName: "Example School", merchantEmail: "finance@example.school" });
});
