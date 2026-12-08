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
