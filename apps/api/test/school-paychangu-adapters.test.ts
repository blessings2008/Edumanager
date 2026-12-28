import assert from "node:assert/strict";
import test from "node:test";
import {
  createSchoolPayChanguConnectRequestCreator,
  createSchoolPayChanguConnectionStatusReader,
  createSchoolPayChanguConnectionCredentialsReader,
  createSchoolPayChanguFeeIntentCreator,
  createSchoolPayChanguFeeIntentReader,
  createSchoolPayChanguFeePaymentConfirmer,
  createSchoolPayChanguFeePaymentFailureRecorder,
} from "../src/persistence/supabase-adapters.js";

const schoolId = "11111111-1111-4111-8111-111111111111";
const studentId = "22222222-2222-4222-8222-222222222222";
const yearId = "33333333-3333-4333-8333-333333333333";

function mockConfig(calls: Array<{url: string; init: RequestInit}>) {
  return {
    url: "https://example.supabase.co",
    publishableKey: "sb_publishable_test",
    secretKey: "sb_secret_test",
    fetcher: async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  };
}

test("school fee checkout intent uses the authenticated user's token and tenant-scoped arguments", async () => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const create = createSchoolPayChanguFeeIntentCreator(mockConfig(calls));
  await create({
    schoolId, studentId, academicYearId: yearId, amount: 250000, payerName: "Parent",
    payerEmail: "parent@example.com", txRef: "edu_fee_12345678901234567890", accessToken: "user-access-token-123456",
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /rpc\/create_school_paychangu_fee_payment_intent$/);
  assert.equal((calls[0].init.headers as Record<string,string>).Authorization, "Bearer user-access-token-123456");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    p_school_id: schoolId, p_student_id: studentId, p_academic_year_id: yearId,
    p_amount: 250000, p_payer_name: "Parent", p_payer_email: "parent@example.com",
    p_tx_ref: "edu_fee_12345678901234567890",
  });
});

test("checkout credentials are read by the immutable connection version", async () => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const read = createSchoolPayChanguConnectionCredentialsReader(mockConfig(calls));
  await read({ schoolId, connectionVersionId: "44444444-4444-4444-8444-444444444444" });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /rpc\/get_school_paychangu_connection_version_credentials$/);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    p_school_id: schoolId,
    p_connection_version_id: "44444444-4444-4444-8444-444444444444",
  });
});

test("school connection status uses the signed-in user's token", async () => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const read = createSchoolPayChanguConnectionStatusReader(mockConfig(calls));
  await read({ schoolId, accessToken: "user-access-token-123456" });
  assert.match(calls[0].url, /rpc\/get_school_paychangu_connection_status$/);
  assert.equal((calls[0].init.headers as Record<string,string>).Authorization, "Bearer user-access-token-123456");
});

test("service-only PayChangu payment readers and confirmers call the intended RPCs", async () => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const config = mockConfig(calls);
  await createSchoolPayChanguConnectRequestCreator(config)({
    schoolId, actorUserId: studentId, stateHash: "a".repeat(64), mode: "test",
  });
  await createSchoolPayChanguFeeIntentReader(config)({ txRef: "edu_fee_12345678901234567890" });
  await createSchoolPayChanguFeePaymentConfirmer(config)({
    txRef: "edu_fee_12345678901234567890", providerReference: "PC-REF-1",
    amount: 250000, currency: "MWK", mode: "test", channel: "airtel_money",
  });
  await createSchoolPayChanguFeePaymentFailureRecorder(config)({
    txRef: "edu_fee_12345678901234567890", providerStatus: "failed",
  });
  assert.deepEqual(calls.map(call => call.url.split("/").pop()), [
    "create_school_paychangu_connect_request",
    "get_school_paychangu_fee_payment_intent",
    "confirm_school_paychangu_fee_payment",
    "fail_school_paychangu_fee_payment",
  ]);
  for (const call of calls) {
    assert.equal((call.init.headers as Record<string,string>).apikey, "sb_secret_test");
  }
});
