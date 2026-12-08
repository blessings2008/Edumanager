import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { generateParentAccessCode } from "../src/domain/parent-access.js";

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
