import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "../src/config.js";

test("readConfig uses the Render PORT when supplied", () => {
  const config = readConfig({ PORT: "10000", API_PORT: "4000" });
  assert.equal(config.port, 10000);
});

test("readConfig supports API_PORT as a fallback and defaults locally", () => {
  assert.equal(readConfig({ API_PORT: "4100" }).port, 4100);
  assert.equal(readConfig({}).port, 4000);
});

test("readConfig rejects invalid port values", () => {
  for (const value of ["0", "-1", "65536", "not-a-port"]) {
    assert.throws(() => readConfig({ PORT: value }), /PORT or API_PORT/);
  }
});

test("readConfig accepts a matching Supabase project URL and publishable key", () => {
  const config = readConfig({
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example_key",
  });
  assert.equal(config.supabaseUrl, "https://project.supabase.co");
  assert.equal(config.supabasePublishableKey, "sb_publishable_example_key");
});

test("readConfig rejects incomplete Supabase configuration", () => {
  assert.throws(() => readConfig({ SUPABASE_URL: "https://project.supabase.co" }), /configured together/);
  assert.throws(() => readConfig({ SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example_key" }), /configured together/);
});

test("readConfig rejects secret or service-role keys in the publishable-key setting", () => {
  assert.throws(() => readConfig({
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_secret_example_key",
  }), /publishable key/);
  assert.throws(() => readConfig({
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "eyJhbGciOiJIUzI1NiJ9.service_role.signature",
  }), /publishable key/);
});

test("readConfig rejects malformed or non-Supabase project URLs", () => {
  for (const value of [
    "http://project.supabase.co",
    "https://project.supabase.co/path",
    "https://supabase.co",
    "https://example.com",
  ]) {
    assert.throws(() => readConfig({
      SUPABASE_URL: value,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example_key",
    }), /SUPABASE_URL/);
  }
});


test("readConfig accepts an optional server-only Supabase secret key", () => {
  const config = readConfig({
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example_key",
    SUPABASE_SECRET_KEY: "sb_secret_server_only_key",
  });
  assert.equal(config.supabaseSecretKey, "sb_secret_server_only_key");
});

test("readConfig rejects malformed or unpaired Supabase secret keys", () => {
  assert.throws(() => readConfig({ SUPABASE_SECRET_KEY: "sb_secret_example_key" }), /requires the Supabase URL/);
  assert.throws(() => readConfig({
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example_key",
    SUPABASE_SECRET_KEY: "sb_publishable_wrong_key",
  }), /server-side Supabase secret key/);
});


test("readConfig accepts server-only TumaSend SMS and webhook credentials", () => {
  const config = readConfig({
    TUMASEND_API_KEY: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    TUMASEND_SMS_SENDER_ID: "EDUMANAGER",
    TUMASEND_WEBHOOK_SECRET: "a".repeat(32),
  });
  assert.equal(config.tumasendApiKey, "a1b2c3d4e5f60718293a4b5c6d7e8f90");
  assert.equal(config.tumasendSmsSenderId, "EDUMANAGER");
  assert.equal(config.tumasendWebhookSecret, "a".repeat(32));
});

test("readConfig rejects incomplete or malformed TumaSend settings", () => {
  assert.throws(() => readConfig({ TUMASEND_API_KEY: "a1b2c3d4e5f60718293a4b5c6d7e8f90" }), /configured together/);
  assert.throws(() => readConfig({ TUMASEND_SMS_SENDER_ID: "EDUMANAGER" }), /configured together/);
  assert.throws(() => readConfig({ TUMASEND_API_KEY: "short", TUMASEND_SMS_SENDER_ID: "EDUMANAGER" }), /at least 16 characters/);
  assert.throws(() => readConfig({ TUMASEND_API_KEY: "key with whitespace 123", TUMASEND_SMS_SENDER_ID: "EDUMANAGER" }), /no whitespace/);
  assert.throws(() => readConfig({ TUMASEND_WEBHOOK_SECRET: "short" }), /at least 24 characters/);
});


test("readConfig defaults PayChangu to test mode and accepts server-only credentials", () => {
  assert.equal(readConfig({}).paychanguMode, "test");
  const config = readConfig({
    PAYCHANGU_SECRET_KEY: "paychangu-test-secret-key-123456",
    PAYCHANGU_WEBHOOK_SECRET: "w".repeat(32),
    PAYCHANGU_MODE: "test",
  });
  assert.equal(config.paychanguSecretKey, "paychangu-test-secret-key-123456");
  assert.equal(config.paychanguWebhookSecret, "w".repeat(32));
  assert.equal(config.paychanguMode, "test");
});

test("readConfig rejects invalid PayChangu mode and malformed credentials", () => {
  assert.throws(() => readConfig({ PAYCHANGU_MODE: "sandbox" }), /PAYCHANGU_MODE/);
  assert.throws(() => readConfig({ PAYCHANGU_SECRET_KEY: "short" }), /PAYCHANGU_SECRET_KEY/);
  assert.throws(() => readConfig({ PAYCHANGU_WEBHOOK_SECRET: "short" }), /PAYCHANGU_WEBHOOK_SECRET/);
  assert.throws(() => readConfig({ PAYCHANGU_SECRET_KEY: "replace_with_your_paychangu_test_secret_key" }), /PAYCHANGU_SECRET_KEY/);
  assert.throws(() => readConfig({ PAYCHANGU_WEBHOOK_SECRET: "replace_with_your_paychangu_webhook_secret_at_least_24_chars" }), /PAYCHANGU_WEBHOOK_SECRET/);
  assert.throws(() => readConfig({ API_PUBLIC_URL: "http://api.example.com" }), /API_PUBLIC_URL/);
});

test("readConfig validates the complete PayChangu Connect server configuration", () => {
  const env = {
    API_PUBLIC_URL: "https://api.example.com",
    PAYCHANGU_SECRET_KEY: "sec-test-example-secret-key-123456",
    PAYCHANGU_CONNECT_CLIENT_ID: "connect-client-123",
    PAYCHANGU_CONNECT_WEBHOOK_SECRET: "connect-webhook-secret-12345678901234567890",
    PAYCHANGU_TOKEN_ENCRYPTION_KEY: "a".repeat(64),
    PAYCHANGU_MODE: "test",
  };
  const config = readConfig(env);
  assert.equal(config.paychanguConnectClientId, "connect-client-123");
  assert.equal(config.paychanguConnectWebhookSecret, env.PAYCHANGU_CONNECT_WEBHOOK_SECRET);
  assert.equal(config.paychanguTokenEncryptionKey, env.PAYCHANGU_TOKEN_ENCRYPTION_KEY);
  assert.equal(config.apiPublicUrl, "https://api.example.com");
});

test("readConfig rejects incomplete or malformed PayChangu Connect settings", () => {
  assert.throws(() => readConfig({
    PAYCHANGU_CONNECT_CLIENT_ID: "connect-client-123",
    PAYCHANGU_SECRET_KEY: "sec-test-example-secret-key-123456",
    API_PUBLIC_URL: "https://api.example.com",
  }), /PayChangu Connect requires/);
  assert.throws(() => readConfig({
    PAYCHANGU_CONNECT_CLIENT_ID: "connect-client-123",
    PAYCHANGU_SECRET_KEY: "sec-test-example-secret-key-123456",
    PAYCHANGU_CONNECT_WEBHOOK_SECRET: "connect-webhook-secret-12345678901234567890",
    PAYCHANGU_TOKEN_ENCRYPTION_KEY: "bad-key",
    API_PUBLIC_URL: "https://api.example.com",
  }), /64 hexadecimal/);
});
