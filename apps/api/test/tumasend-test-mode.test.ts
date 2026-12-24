import assert from "node:assert/strict";
import test from "node:test";
import { createTumaSendSchoolNoticeSmsDispatcher } from "../src/persistence/supabase-adapters.js";

test("TumaSend notification dispatch refuses live API keys while test mode is required", async () => {
  let fetchCalls = 0;
  const dispatcher = createTumaSendSchoolNoticeSmsDispatcher({
    url: "https://example.supabase.co",
    publishableKey: "test-publishable-key",
    fetcher: async () => {
      fetchCalls += 1;
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    },
  }, "ts_live_placeholder_never_send", "EduManager");

  await assert.rejects(
    dispatcher({
      schoolId: "10000000-0000-4000-8000-000000000001",
      noticeId: "20000000-0000-4000-8000-000000000001",
      accessToken: "x".repeat(32),
    }),
    /TumaSend test mode.*ts_test_/i,
  );
  assert.equal(fetchCalls, 0, "a live key must be rejected before recipients are claimed or messages are sent");
});
