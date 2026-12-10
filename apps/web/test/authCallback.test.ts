import assert from "node:assert/strict";
import test from "node:test";
import { getAuthCallbackMode } from "../src/authCallback.ts";

test("recognises invitation callback routes with and without trailing slashes", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/auth/accept-invite", search: "", hash: "" }), "invite");
  assert.equal(getAuthCallbackMode({ pathname: "/accept-invite/", search: "", hash: "" }), "invite");
});

test("recognises password recovery marker without treating it as an invitation", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "?auth=recovery&code=pkce", hash: "" }), "recovery");
  assert.equal(getAuthCallbackMode({ pathname: "/auth/reset-password", search: "", hash: "" }), "recovery");
});

test("recognises signup confirmation callbacks", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "?auth=signup", hash: "" }), "confirmation");
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "", hash: "#type=signup" }), "confirmation");
});

test("surfaces callback errors from query strings and fragments", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "?error=access_denied", hash: "" }), "error");
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "", hash: "#error=access_denied" }), "error");
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "?error_code=otp_expired", hash: "" }), "error");
});

test("treats an untyped PKCE code as an invitation callback", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "?code=pkce-code", hash: "" }), "invite");
});

test("does not invent an auth flow for ordinary application URLs", () => {
  assert.equal(getAuthCallbackMode({ pathname: "/", search: "", hash: "" }), null);
  assert.equal(getAuthCallbackMode({ pathname: "/dashboard", search: "?tab=students", hash: "" }), null);
});
