import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");

test("only the platform Founder sees the restricted minimal school creation form", () => {
  assert.match(workspace, /if \(!schools\.length\)/);
  assert.match(workspace, /<SchoolInvitations session=\{session\} \/>/);
  assert.match(workspace, /isPlatformFounder = session\.user\.id ===/);
  assert.match(workspace, /isPlatformFounder && <section className="school-invitations-panel">/);
  assert.match(workspace, /schoolName: newSchoolName\.trim\(\)/);
  assert.match(workspace, /schoolType: newSchoolType/);
  assert.match(workspace, /School registration is coordinated by the EduManager Founder/);
  assert.doesNotMatch(workspace, /complete_school_onboarding_v2/);
  assert.doesNotMatch(workspace, /Register school and continue/);
});
