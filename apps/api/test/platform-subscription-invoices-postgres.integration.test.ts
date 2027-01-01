import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SUBSCRIPTION_INVOICE_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SUBSCRIPTION_INVOICE_TEST_DATABASE_URL to run platform invoice/payment integration tests.";

const migrations = await Promise.all([
  "20261217072652_platform_subscription_foundation.sql",
  "20261217072656_platform_subscription_access_rpcs.sql",
  "20261217072701_platform_subscription_plan_admin.sql",
  "20261217072730_platform_subscription_assignment.sql",
  "20261217072735_platform_subscription_invoices_and_manual_payments.sql",
  "20261224182909_paychangu_subscription_checkout.sql",
  "20261224182921_activate_price_tiers_and_seed_catalogue.sql",
].map(name => readFile(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8")));

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  if (expectFailure) {
    assert.notEqual(result.status, 0, "Expected PostgreSQL to reject the operation.");
    return result.stderr;
  }
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("platform invoice issuance and manual payments are Founder-only, idempotent, append-only and reconciled", {
  skip: skipReason,
  timeout: 30_000,
}, () => {
  runPsql(`
DO $roles$
BEGIN
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
END
$roles$;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
CREATE SCHEMA private AUTHORIZATION CURRENT_USER;
CREATE SCHEMA auth AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public, private, auth TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO service_role;
CREATE TABLE public.schools (
  id uuid primary key, name text not null, school_number text,
  status text not null default 'active', created_at timestamptz not null default now()
);
CREATE TABLE auth.users (id uuid primary key, email_confirmed_at timestamptz);
CREATE TABLE public.users (id uuid primary key, auth_user_id uuid not null, status text not null);
CREATE TABLE private.platform_founders (
  app_user_id uuid not null, auth_user_id uuid not null, status text not null
);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('role', current_setting('request.jwt.claim.role', true))
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
INSERT INTO public.schools(id,name,school_number,status)
VALUES ('10000000-0000-4000-8000-000000000001','Example School','SCH-001','active');
INSERT INTO auth.users(id,email_confirmed_at)
VALUES ('20000000-0000-4000-8000-000000000001',now());
INSERT INTO public.users(id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
INSERT INTO private.platform_founders(app_user_id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
`);
  for (const migration of migrations) runPsql(migration);

  runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name,status)
VALUES ('test-plan','Test Plan','active');
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
)
SELECT id,1,'MWK',125000,'termly','{"attendance":true}'::jsonb,'{"students":200}'::jsonb,'active',now()-interval '1 day'
FROM private.platform_subscription_plans WHERE code='test-plan';
INSERT INTO private.school_subscriptions(
  school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
)
SELECT '10000000-0000-4000-8000-000000000001',id,'active',now()-interval '1 day',
  now()-interval '1 day',now()+interval '89 days'
FROM private.platform_subscription_plan_versions
WHERE plan_id=(SELECT id FROM private.platform_subscription_plans WHERE code='test-plan');

SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;

  DO $assert$
DECLARE invoice_result jsonb; replay_result jsonb; payment_one jsonb; payment_replay jsonb;
  payment_two jsonb; v_invoice_id uuid; paid_status text; paid_total numeric;
BEGIN
  invoice_result := public.platform_admin_issue_subscription_invoice(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    (SELECT id FROM private.school_subscriptions LIMIT 1),
    now()+interval '14 days',0,'Approved invoice with zero tax amount'
  );
  replay_result := public.platform_admin_issue_subscription_invoice(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    (SELECT id FROM private.school_subscriptions LIMIT 1),
    now()+interval '14 days',0,'Approved invoice with zero tax amount'
  );
  IF invoice_result->>'invoiceId' IS DISTINCT FROM replay_result->>'invoiceId' THEN
    RAISE EXCEPTION 'Invoice idempotent replay returned a different invoice';
  END IF;
  IF invoice_result->>'total' <> '125000.00' THEN
    RAISE EXCEPTION 'Invoice total does not match configured plan price';
  END IF;
  v_invoice_id := (invoice_result->>'invoiceId')::uuid;

  payment_one := public.platform_admin_confirm_subscription_payment(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000002',
    v_invoice_id,50000,'MWK','BANK-REF-001',now(),'First instalment'
  );
  payment_replay := public.platform_admin_confirm_subscription_payment(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000002',
    v_invoice_id,50000,'MWK','BANK-REF-001',now(),'First instalment'
  );
  IF payment_one->>'paymentId' IS DISTINCT FROM payment_replay->>'paymentId'
    OR payment_one->>'invoiceStatus' <> 'partially_paid'
    OR payment_one->>'outstanding' <> '75000.00'
  THEN RAISE EXCEPTION 'Partial payment or its idempotent replay was incorrect'; END IF;

  payment_two := public.platform_admin_confirm_subscription_payment(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000003',
    v_invoice_id,75000,'MWK','BANK-REF-002',now(),'Final instalment'
  );
  IF payment_two->>'invoiceStatus' <> 'paid' OR payment_two->>'outstanding' <> '0.00' THEN
    RAISE EXCEPTION 'Final payment did not settle the invoice ledger';
  END IF;

  SELECT status INTO paid_status FROM private.platform_subscription_invoices WHERE id=v_invoice_id;
  SELECT sum(amount) INTO paid_total FROM private.platform_subscription_payments
    WHERE invoice_id=v_invoice_id AND status='confirmed';
  IF paid_status <> 'paid' OR paid_total <> 125000 OR
    (SELECT count(*) FROM private.platform_subscription_payments WHERE invoice_id=v_invoice_id) <> 2
  THEN RAISE EXCEPTION 'Invoice and payment ledger did not reconcile'; END IF;
END
$assert$;
`);

  const paidPlanChangeRejected = runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
SELECT public.create_school_paychangu_checkout_intent(
  '10000000-0000-4000-8000-000000000001',
  (SELECT v.id FROM private.platform_subscription_plan_versions v
    JOIN private.platform_subscription_plans p ON p.id=v.plan_id
    WHERE p.code='basic' AND v.billing_interval='termly' AND v.amount=150000
      AND v.limits->>'maxStudents'='200' AND v.status='active'),
  'edu_test_paid_change_0001','60000000-0000-4000-8000-000000000088'
);
`, true);
  assert.match(paidPlanChangeRejected, /separately approved billing policy/i);

  const duplicateInvoice = runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
SELECT public.platform_admin_issue_subscription_invoice(
  '20000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000004',
  (SELECT id FROM private.school_subscriptions LIMIT 1),
  now()+interval '14 days',0,'Duplicate invoice attempt'
);
`, true);
  assert.match(duplicateInvoice, /invoice already exists/i);

  const overpayment = runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
SELECT public.platform_admin_confirm_subscription_payment(
  '20000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000005',
  (SELECT id FROM private.platform_subscription_invoices LIMIT 1),
  1,'MWK','OVERPAY',now(),'Overpayment attempt'
);
`, true);
  assert.match(overpayment, /outstanding issued invoice|outstanding balance/i);

  const immutableInvoice = runPsql(`
SET ROLE service_role;
UPDATE private.platform_subscription_invoices SET total=1;
`, true);
  assert.match(immutableInvoice, /immutable/i);

  const immutablePayment = runPsql(`
SET ROLE service_role;
UPDATE private.platform_subscription_payments SET amount=1;
`, true);
  assert.match(immutablePayment, /append-only/i);

  const browserDenied = runPsql(`
SET request.jwt.claim.role='authenticated';
SET ROLE authenticated;
SELECT public.platform_admin_list_subscription_invoices('20000000-0000-4000-8000-000000000001');
`, true);
  assert.match(browserDenied, /permission denied/i);

  const catalogueCount = runPsql(`
SELECT count(*) FROM private.platform_subscription_plan_versions v
JOIN private.platform_subscription_plans p ON p.id=v.plan_id
WHERE p.code IN ('basic','standard','premium') AND v.status='active';
`);
  assert.equal(catalogueCount, "18", "The agreed catalogue must expose all 18 active paid price tiers.");

  runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
DO $paychangu$
DECLARE
  target_version uuid;
  checkout jsonb;
  attached jsonb;
  confirmed jsonb;
  replay jsonb;
  renewal jsonb;
  renewal_attached jsonb;
  renewed jsonb;
  prior_period_start timestamptz;
  prior_period_end timestamptz;
BEGIN
  UPDATE private.school_subscriptions SET status='trialing'
    WHERE school_id='10000000-0000-4000-8000-000000000001';

  SELECT v.id INTO target_version
  FROM private.platform_subscription_plan_versions v
  JOIN private.platform_subscription_plans p ON p.id=v.plan_id
  WHERE p.code='basic' AND v.billing_interval='termly'
    AND v.amount=150000 AND v.limits->>'maxStudents'='200' AND v.status='active';
  IF target_version IS NULL THEN RAISE EXCEPTION 'Basic termly price tier was not seeded'; END IF;

  checkout := public.create_school_paychangu_checkout_intent(
    '10000000-0000-4000-8000-000000000001',target_version,
    'edu_test_paychangu_0001','60000000-0000-4000-8000-000000000001'
  );
  IF checkout->>'amount' <> '150000.00' OR checkout->>'status' <> 'pending' THEN
    RAISE EXCEPTION 'Checkout intent did not preserve the server-side price';
  END IF;

  attached := public.attach_school_paychangu_checkout(
    'edu_test_paychangu_0001','https://test-checkout.paychangu.com/session/123'
  );
  IF attached->>'status' <> 'checkout_created' THEN
    RAISE EXCEPTION 'PayChangu checkout URL was not attached';
  END IF;

  confirmed := public.confirm_school_paychangu_payment(
    'edu_test_paychangu_0001','PAYCHANGU-REF-001',150000,'MWK','sandbox'
  );
  replay := public.confirm_school_paychangu_payment(
    'edu_test_paychangu_0001','PAYCHANGU-REF-001',150000,'MWK','sandbox'
  );
  IF confirmed->>'status' <> 'confirmed'
    OR confirmed->>'subscriptionId' IS DISTINCT FROM replay->>'subscriptionId'
    OR (SELECT status FROM private.school_subscriptions
        WHERE id=(confirmed->>'subscriptionId')::uuid) <> 'active'
    OR (SELECT count(*) FROM private.platform_subscription_payments
        WHERE idempotency_key='edu_test_paychangu_0001' AND provider='paychangu' AND status='confirmed') <> 1
  THEN RAISE EXCEPTION 'PayChangu payment confirmation or idempotent replay failed'; END IF;

  SELECT current_period_start,current_period_end
    INTO prior_period_start,prior_period_end
    FROM private.school_subscriptions
    WHERE id=(confirmed->>'subscriptionId')::uuid;

  renewal := public.create_school_paychangu_checkout_intent(
    '10000000-0000-4000-8000-000000000001',target_version,
    'edu_test_paychangu_0002','60000000-0000-4000-8000-000000000002'
  );
  renewal_attached := public.attach_school_paychangu_checkout(
    'edu_test_paychangu_0002','https://test-checkout.paychangu.com/session/456'
  );
  renewed := public.confirm_school_paychangu_payment(
    'edu_test_paychangu_0002','PAYCHANGU-REF-002',150000,'MWK','sandbox'
  );
  IF renewal->>'status' <> 'pending' OR renewal_attached->>'status' <> 'checkout_created'
    OR renewed->>'status' <> 'confirmed'
    OR (SELECT current_period_start FROM private.school_subscriptions
        WHERE id=(confirmed->>'subscriptionId')::uuid) IS DISTINCT FROM prior_period_start
    OR (SELECT current_period_end FROM private.school_subscriptions
        WHERE id=(confirmed->>'subscriptionId')::uuid) <= prior_period_end
  THEN RAISE EXCEPTION 'Prepaid renewal did not extend the period without interrupting current access'; END IF;
END
$paychangu$;
`);
});
