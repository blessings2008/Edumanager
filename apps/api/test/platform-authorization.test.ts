import assert from "node:assert/strict";
import test from "node:test";
import { isPlatformAdministrator } from "../src/domain/platform-authorization.js";

test("platform administrator access accepts only an explicit persisted true result", () => {
  assert.equal(isPlatformAdministrator(true), true);
  for (const value of [false, null, undefined, "admin", "true", 1, {}, []]) {
    assert.equal(isPlatformAdministrator(value), false);
  }
});
