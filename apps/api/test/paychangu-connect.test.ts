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

test("creates a Connect authorisation link using API-key auth, JSON headers and the app client ID", async () => {
  let requestedUrl = "";
  let auth = "";
  let contentType = "";
  let body = "";
  const result = await createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/api/v1/payments/paychangu/connect/callback",
    mode: "test",
    fetcher: async (url, init) => {
      requestedUrl = String(url);
      const headers = init?.headers as Record<string,string>;
      auth = String(headers.Authorization);
      contentType = String(headers["Content-Type"]);
      body = String(init?.body);
      return new Response(JSON.stringify({ status: "success", data: { url: "https://connect.paychangu.com/authorize/abc" } }), { status: 200 });
    },
  });
  const url = new URL(requestedUrl);
  assert.equal(url.pathname, "/connect/authorize-link");
  assert.equal(url.searchParams.get("client_id"), "connect-client-12345");
  assert.equal(url.searchParams.get("scope"), "payments:write payments:read");
  assert.equal(url.searchParams.get("mode"), "test");
  assert.equal(auth, "Bearer platform-secret-key-123456789");
  assert.equal(contentType, "application/json");
  assert.equal(body, "{}");
  assert.equal(result, "https://connect.paychangu.com/authorize/abc");
});


test("accepts PayChangu Connect's top-level URL response shape", async () => {
  const result = await createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      params: { client_id: "connect-client-12345", mode: "test" },
      url: "https://connect.paychangu.com/authorize/abc",
    }), { status: 200 }),
  });
  assert.equal(result, "https://connect.paychangu.com/authorize/abc");
});

test("rejects unsafe top-level Connect URLs and reports only response shape", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      params: { client_id: "connect-client-12345" },
      url: "https://evil.example/steal",
    }), { status: 200 }),
  }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /top_level_url_type=string/);
    assert.match(error.message, /params_type=object/);
    assert.match(error.message, /params_keys=client_id/);
    assert.doesNotMatch(error.message, /evil\\.example|steal/);
    return true;
  });
});

test("rejects top-level Connect URLs with embedded credentials", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      url: "https://user:pass@connect.paychangu.com/authorize/abc",
    }), { status: 200 }),
  }), /invalid Connect authorisation URL/);
});

test("reports safe provider response diagnostics without leaking credentials", async () => {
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

test("reports the structure of an unexpected HTTP 200 response without logging its values", async () => {
  await assert.rejects(() => createPayChanguConnectLink({
    clientId: "connect-client-12345", platformSecretKey: "platform-secret-key-123456789",
    redirectUri: "https://api.example.com/callback", mode: "test",
    fetcher: async () => new Response(JSON.stringify({
      status: "success",
      message: "Created",
      data: { authorization_link: "https://private.example/secret-token-value", access_token: "do-not-log-this-token" },
      private_field: "sensitive-provider-value",
    }), { status: 200 }),
  }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /http_status=200/);
    assert.match(error.message, /payload_keys=data,message,private_field,status/);
    assert.match(error.message, /data_keys=access_token,authorization_link/);
    assert.doesNotMatch(error.message, /private\.example|secret-token-value|do-not-log-this-token|sensitive-provider-value/);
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
        app: { name: "EduManager" },
        balances: [],
        business: { live: false, name: "Example School", reference: "merchant-ref-42" },
        expires_at: "2030-01-01T00:00:00Z",
        reference: "connect-session-ref",
        scope: "payments:write payments:read",
        user: { name: "Finance User", email: "finance@example.school" },
      } }), { status: 200 });
    },
  });
  assert.equal(authorization, "Bearer merchant-access-token-with-enough-entropy-123456");
  assert.deepEqual(result, { merchantId: "merchant-ref-42", merchantName: "Example School", merchantEmail: "finance@example.school" });
});
