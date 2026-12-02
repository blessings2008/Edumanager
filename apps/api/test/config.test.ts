import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "../src/config.js";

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
