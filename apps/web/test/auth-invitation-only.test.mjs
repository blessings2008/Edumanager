import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/AuthApp.tsx", import.meta.url), "utf8");

test("authentication entry point is invitation-only", () => {
  assert.match(source, /EduManager accounts are invitation-only/);
  assert.match(source, /onSubmit=\{handleSignIn\}/);
  assert.match(source, /accept an invitation to an existing school/);
  assert.doesNotMatch(source, /supabase\.auth\.signUp\s*\(/);
  assert.doesNotMatch(source, /Create your EduManager account|New to EduManager\? Create an account/);
  assert.doesNotMatch(source, /register a school/i);
  assert.doesNotMatch(source, /setAuthMode|authMode|handleSignUp/);
  assert.match(source, /\?portal=parent/, "The parent portal entry point must remain available.");
});
