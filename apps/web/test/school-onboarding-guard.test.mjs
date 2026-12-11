import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");

test("the no-membership UI does not expose self-service school provisioning", () => {
  assert.match(workspace, /if \(!schools\.length\)/);
  assert.match(workspace, /<SchoolInvitations session=\{session\} \/>/);
  assert.match(workspace, /School registration is being coordinated by the EduManager Founder/);
  assert.match(workspace, /first administrator account remain unavailable until the Founder explicitly authorises provisioning/);
  assert.doesNotMatch(workspace, /complete_school_onboarding_v2/);
  assert.doesNotMatch(workspace, /Register school and continue/);
});
