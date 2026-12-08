import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createParentAttemptKey, generateParentAccessCode, generateParentSessionToken, hashParentSessionToken, hashParentPin } from "../src/domain/parent-access.js";

test("parent access codes are high-entropy URL-safe values and return only a SHA-256 digest for storage", () => {
  const first = generateParentAccessCode();
  const second = generateParentAccessCode();
  assert.match(first.code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.code.length, 43);
  assert.match(first.codeHash, /^[0-9a-f]{64}$/);
  assert.equal(first.codeHash, createHash("sha256").update(first.code, "utf8").digest("hex"));
  assert.notEqual(first.code, first.codeHash);
  assert.notEqual(first.code, second.code);
  assert.notEqual(first.codeHash, second.codeHash);
});


test("parent session tokens are random, hashed at rest, and attempt keys contain no raw identifiers", () => {
  const first = generateParentSessionToken();
  const second = generateParentSessionToken();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
  assert.match(hashParentSessionToken(first), /^[0-9a-f]{64}$/);
  assert.notEqual(hashParentSessionToken(first), first);
  assert.equal(createParentAttemptKey(" STU-001 ", "127.0.0.1"), createParentAttemptKey("stu-001", "127.0.0.1"));
  assert.notEqual(createParentAttemptKey("STU-001", "127.0.0.1"), createParentAttemptKey("STU-001", "127.0.0.2"));
});


test("parent PINs use a keyed digest so database hashes cannot be brute-forced without the server pepper", () => {
  const digest = hashParentPin("1234", "test-server-pepper");
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.notEqual(digest, createHash("sha256").update("1234", "utf8").digest("hex"));
  assert.notEqual(digest, hashParentPin("1234", "different-pepper"));
  assert.notEqual(digest, hashParentPin("4321", "test-server-pepper"));
});
