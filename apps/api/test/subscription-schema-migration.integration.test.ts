import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_MIGRATION_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_MIGRATION_TEST_DATABASE_URL to run disposable PostgreSQL subscription migration tests.";

const foundationMigration = await readFile(
  new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url), "utf8",
);
const subscriptionMigration = await readFile(
  new URL("../../../supabase/migrations/20261210070000_subscription_catalogue_and_school_subscriptions.sql", import.meta.url), "utf8",
);
const platformAdministratorMigration = await readFile(
  new URL("../../../supabase/migrations/20261210080000_platform_administrator_access.sql", import.meta.url), "utf8",
);
const platformAdminBootstrapMigration = await readFile(
  new URL("../../../supabase/migrations/20261210100000_platform_admin_bootstrap_guard.sql", import.meta.url), "utf8",
);
const platformBillingMigration = await readFile(
  new URL("../../../supabase/migrations/20261210090000_platform_billing_controls.sql", import.meta.url), "utf8",
);
const subscriptionLifecycleMigration = await readFile(
  new URL("../../../supabase/migrations/20261210110000_platform_subscription_lifecycle.sql", import.meta.url), "utf8",
);
const subscriptionExpiryMigration = await readFile(
  new URL("../../../supabase/migrations/20261210120000_subscription_expiry_and_history.sql", import.meta.url), "utf8",
);

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  if (expectFailure) assert.notEqual(result.status, 0, "Expected PostgreSQL to reject the operation.");
  else assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("subscription catalogue is seeded, versioned and inaccessible to browser roles", {
  skip: skipReason,
  timeout: 20_000,
}, () => {
  if (!databaseUrl) return;
  runPsql(`
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END
$roles$;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
`);
  runPsql(foundationMigration);
  runPsql(subscriptionMigration);
  runPsql(platformAdministratorMigration);
  runPsql(platformBillingMigration);
  runPsql(platformAdminBootstrapMigration);
  runPsql(subscriptionLifecycleMigration);
  runPsql(subscriptionExpiryMigration);

  assert.equal(runPsql("SELECT count(*) FROM public.billing_plans;").split("\n").at(-1), "3");
  assert.equal(runPsql("SELECT count(*) FROM public.billing_plan_prices;").split("\n").at(-1), "9");
  assert.equal(runPsql("SELECT count(*) FROM public.billing_features;").split("\n").at(-1), "13");
  assert.equal(runPsql("SELECT count(*) FROM public.billing_addons;").split("\n").at(-1), "5");
  assert.equal(runPsql("SELECT count(*) FROM public.school_subscriptions;").split("\n").at(-1), "0",
    "The migration must not create a subscription for an existing school.");

  const parentPortal = runPsql(`
SELECT p.code || ':' || a.availability
FROM public.billing_plan_addons a
JOIN public.billing_plans p ON p.id=a.plan_id
WHERE a.addon_code='parent_portal'
ORDER BY p.code;
`);
  assert.equal(parentPortal, "basic:optional\npremium:included\nstandard:included");

  const mobileMoney = runPsql(`
SELECT p.code || ':' || a.availability
FROM public.billing_plan_addons a
JOIN public.billing_plans p ON p.id=a.plan_id
WHERE a.addon_code='mobile_money_collection'
ORDER BY p.code;
`);
  assert.equal(mobileMoney, "basic:optional\npremium:included\nstandard:optional");

  const browserGrants = runPsql(`
SELECT
  has_table_privilege('anon','public.billing_plans','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.billing_plans','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.school_subscriptions','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.school_subscriptions','INSERT')::text;
`);
  assert.equal(browserGrants, "false:false:false:false",
    "Browser roles must not read or mutate billing tables directly.");

  const serviceGrants = runPsql(`
SELECT
  has_table_privilege('service_role','public.billing_plans','SELECT')::text || ':' ||
  has_table_privilege('service_role','public.school_subscriptions','SELECT')::text || ':' ||
  has_table_privilege('service_role','public.school_subscriptions','INSERT')::text || ':' ||
  has_table_privilege('service_role','public.billing_plans','INSERT')::text;
`);
  assert.equal(serviceGrants, "true:true:true:false",
    "Only the trusted server role receives subscription table access.");

  const rls = runPsql(`
SELECT bool_and(c.relrowsecurity)::text
FROM pg_class c
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public'
  AND c.relname IN (
    'billing_student_bands','billing_plans','billing_plan_prices','billing_features',
    'billing_plan_features','billing_addons','billing_plan_addons',
    'school_subscriptions','school_subscription_addons','school_subscription_events'
  );
`);
  assert.equal(rls, "true", "Every billing table must have RLS enabled.");
  assert.equal(runPsql("SELECT count(*) FROM public.platform_administrators;"), "0",
    "The platform administrator migration must not appoint anyone automatically.");

  runPsql("INSERT INTO public.users(id,email,full_name,status) VALUES ('b3000000-0000-4000-8000-000000000003','bootstrap@example.test','Bootstrap User','active');");
  assert.equal(runPsql("SELECT public.platform_bootstrap_first_administrator('b3000000-0000-4000-8000-000000000003','Approved first administrator appointment');").split("\n").at(-1), "b3000000-0000-4000-8000-000000000003");
  assert.equal(runPsql("SELECT count(*) FROM public.platform_administrator_events WHERE subject_user_id='b3000000-0000-4000-8000-000000000003' AND event_type='granted' AND actor_user_id IS NULL;").split("\n").at(-1), "1",
    "The first-admin bootstrap must create an immutable audit event with a bootstrap actor.");
  runPsql("SELECT public.platform_bootstrap_first_administrator('b3000000-0000-4000-8000-000000000003','Duplicate first administrator appointment');", true);
  runPsql("INSERT INTO public.users(id,email,full_name,status) VALUES ('b4000000-0000-4000-8000-000000000004','second-bootstrap@example.test','Second User','active');");
  runPsql("SELECT public.platform_bootstrap_first_administrator('b4000000-0000-4000-8000-000000000004','Concurrent second appointment must fail');", true);
  assert.equal(runPsql("SELECT has_function_privilege('anon','public.platform_bootstrap_first_administrator(uuid,text)','EXECUTE')::text || ':' || has_function_privilege('authenticated','public.platform_bootstrap_first_administrator(uuid,text)','EXECUTE')::text || ':' || has_function_privilege('service_role','public.platform_bootstrap_first_administrator(uuid,text)','EXECUTE')::text;"), "false:false:true",
    "Only the trusted server role may run the first-admin bootstrap.");

  assert.equal(runPsql("SELECT has_table_privilege('anon','public.platform_administrators','SELECT')::text || ':' || has_table_privilege('authenticated','public.platform_administrators','SELECT')::text || ':' || has_table_privilege('service_role','public.platform_administrators','SELECT')::text;"),
    "false:false:true", "Only the trusted server role may inspect global administrator assignments.");
  assert.equal(runPsql("SELECT bool_and(relrowsecurity)::text FROM pg_class WHERE relname IN ('platform_administrators','platform_administrator_events');"),
    "true", "Global platform administrator tables must have RLS enabled.");

  runPsql(`
INSERT INTO public.schools(id,name,slug,status)
VALUES ('20000000-0000-4000-8000-000000000001','Test School','test-school','active');
INSERT INTO public.school_subscriptions(
  school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,status,starts_at
)
VALUES (
  '20000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000001',
  'basic',1,'up_to_200',120,150000,'active',now()
);
`);
  runPsql(`
INSERT INTO public.school_subscriptions(
  school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,status,starts_at
)
VALUES (
  '20000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000002',
  'standard',1,'up_to_200',120,220000,'trialing',now()
);
`, true);

  const annualSubscriptionId = runPsql(`
INSERT INTO public.school_subscriptions(
  id,school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,billing_period,annual_discount_percent,status
)
VALUES (
  'a2000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000002',
  'standard',1,'up_to_200',120,220000,'annual',10,'pending'
)
RETURNING id;
`).split("\n").at(-1);
  assert.equal(runPsql(`
SELECT subtotal_amount::text || ':' || discount_amount::text || ':' || total_amount::text
FROM public.school_subscriptions WHERE id='${annualSubscriptionId}';
`).split("\n").at(-1), "660000.00:66000.00:594000.00",
    "Annual subscription snapshots calculate three terms and the approved 10 percent discount.");

  runPsql(`
INSERT INTO public.school_subscription_addons(
  subscription_id,addon_code,unit_amount,billing_period,annual_discount_percent,status
)
VALUES ('${annualSubscriptionId}','mobile_money_collection',50000,'annual',10,'pending');
`);
  assert.equal(runPsql(`
SELECT subtotal_amount::text || ':' || discount_amount::text || ':' || total_amount::text
FROM public.school_subscription_addons
WHERE subscription_id='${annualSubscriptionId}' AND addon_code='mobile_money_collection';
`).split("\n").at(-1), "150000.00:15000.00:135000.00",
    "Annual recurring add-ons receive the same 10 percent prepayment discount.");

  runPsql(`
INSERT INTO public.users(id,email,full_name)
VALUES ('b2000000-0000-4000-8000-000000000001','founder@example.test','Founder');
`);
  assert.equal(runPsql(`
INSERT INTO public.school_subscriptions(
  id,school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,implementation_fee,implementation_fee_waived,
  implementation_fee_waiver_reason,implementation_fee_waived_by,implementation_fee_waived_at
)
VALUES (
  'a2000000-0000-4000-8000-000000000003',
  '20000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000001',
  'basic',1,'up_to_200',120,150000,200000,true,
  'Approved first-five-school launch waiver','b2000000-0000-4000-8000-000000000001',now()
)
RETURNING implementation_fee_due::text;
`).split("\n").at(-1), "0.00",
    "An approved implementation-fee waiver preserves the quoted amount but sets the amount due to zero.");

  runPsql(`
INSERT INTO public.school_subscriptions(
  id,school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,implementation_fee,implementation_fee_waived
)
VALUES (
  'a2000000-0000-4000-8000-000000000004',
  '20000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000001',
  'basic',1,'up_to_200',120,150000,200000,true
);
`, true);

  runPsql(`
INSERT INTO public.school_subscription_events(school_id,event_type,metadata)
VALUES ('20000000-0000-4000-8000-000000000001','subscription.test.created','{"source":"integration_test"}');
`);
  runPsql(`
INSERT INTO public.platform_administrators(user_id,granted_by,reason)
VALUES ('b2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','Approved global platform administrator grant');
`);
  assert.equal(runPsql("SELECT event_type FROM public.platform_administrator_events WHERE subject_user_id='b2000000-0000-4000-8000-000000000001';"), "granted",
    "Platform administrator grants must be audited automatically.");
  runPsql(`
UPDATE public.platform_administrators
SET status='revoked', revoked_by='b2000000-0000-4000-8000-000000000001', revoked_at=now()
WHERE user_id='b2000000-0000-4000-8000-000000000001';
`);
  assert.equal(runPsql("SELECT string_agg(event_type, ',' ORDER BY created_at) FROM public.platform_administrator_events WHERE subject_user_id='b2000000-0000-4000-8000-000000000001';"), "granted,revoked",
    "Platform administrator revocations must be audited automatically.");
  runPsql("UPDATE public.platform_administrator_events SET reason='tampered' WHERE event_type='granted';", true);
  runPsql(`
UPDATE public.school_subscription_events
SET metadata='{"tampered":true}'
WHERE event_type='subscription.test.created';
`, true);
  
  assert.equal(runPsql("SELECT has_function_privilege('anon','public.platform_assign_school_subscription(uuid,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,numeric,boolean,text,text,uuid)','EXECUTE')::text || ':' || has_function_privilege('authenticated','public.platform_assign_school_subscription(uuid,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,numeric,boolean,text,text,uuid)','EXECUTE')::text || ':' || has_function_privilege('service_role','public.platform_assign_school_subscription(uuid,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,numeric,boolean,text,text,uuid)','EXECUTE')::text;"),
    "false:false:true", "Only the trusted server role can assign subscriptions.");

  runPsql("CREATE TABLE public.students (id uuid primary key default gen_random_uuid(), school_id uuid not null references public.schools(id), status text not null default 'active'); INSERT INTO public.students(school_id,status) VALUES ('20000000-0000-4000-8000-000000000001','active'),('20000000-0000-4000-8000-000000000001','active');");

  const assignedId = runPsql("SELECT public.platform_assign_school_subscription('20000000-0000-4000-8000-000000000001','basic','term','pending',now(),null,null,200000,false,null,'Integration test: approved subscription assignment','b2000000-0000-4000-8000-000000000001');").split("\n").at(-1);
  assert.ok(assignedId && /^[0-9a-f-]{36}$/i.test(assignedId));
  assert.equal(runPsql("SELECT plan_code || ':' || student_count_snapshot::text || ':' || base_amount::text || ':' || status FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "basic:2:150000.00:pending",
    "Platform assignment snapshots the current active student count and correct band price.");
  assert.equal(runPsql("SELECT (ends_at > starts_at)::text FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "true",
    "Term and annual subscriptions receive a default billing period end date when one is not supplied.");
  assert.equal(runPsql("SELECT event_type FROM public.school_subscription_events WHERE subscription_id='" + assignedId + "' ORDER BY created_at DESC LIMIT 1;").split("\n").at(-1), "subscription.assigned",
    "Subscription assignment records an immutable audit event.");

  const addonId = runPsql("SELECT public.platform_set_subscription_addon('" + assignedId + "','parent_portal',1,'pending',now(),null,null,'Integration test: optional parent portal add-on','b2000000-0000-4000-8000-000000000001');").split("\n").at(-1);
  assert.ok(addonId && /^[0-9a-f-]{36}$/i.test(addonId));
  assert.equal(runPsql("SELECT addon_code || ':' || unit_amount::text || ':' || billing_period || ':' || status FROM public.school_subscription_addons WHERE id='" + addonId + "';").split("\n").at(-1), "parent_portal:50000.00:term:pending");

  const smsAddonId = runPsql("SELECT public.platform_set_subscription_addon('" + assignedId + "','sms_bundle',1,'pending',now(),null,10000,'Integration test: provider cost snapshot','b2000000-0000-4000-8000-000000000001');").split("\n").at(-1);
  assert.equal(runPsql("SELECT unit_amount::text || ':' || provider_cost::text || ':' || markup_percent::text FROM public.school_subscription_addons WHERE id='" + smsAddonId + "';").split("\n").at(-1), "12000.00:10000.00:20.00",
    "SMS add-ons snapshot verified provider cost, final rate and markup.");

  assert.equal(runPsql("SELECT has_function_privilege('anon','public.platform_transition_school_subscription(uuid,text,text,uuid)','EXECUTE')::text || ':' || has_function_privilege('authenticated','public.platform_transition_school_subscription(uuid,text,text,uuid)','EXECUTE')::text || ':' || has_function_privilege('service_role','public.platform_transition_school_subscription(uuid,text,text,uuid)','EXECUTE')::text;"),
    "false:false:true", "Only the trusted server role can transition subscriptions.");

  runPsql("UPDATE public.school_subscriptions SET status='active',starts_at=now()-interval '5 months',ends_at=now()-interval '1 day' WHERE id='" + assignedId + "';");
  assert.equal(runPsql("SELECT public.platform_transition_school_subscription('" + assignedId + "','renew','Approved renewal after term end','b2000000-0000-4000-8000-000000000001');").split("\n").at(-1), assignedId,
    "An ended subscription can be renewed by an authorized server operation.");
  assert.equal(runPsql("SELECT status || ':' || (ends_at > now())::text FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "active:true",
    "Renewal activates the subscription and extends its period.");
  runPsql("SELECT public.platform_transition_school_subscription('" + assignedId + "','suspend','Temporary account review','b2000000-0000-4000-8000-000000000001');");
  assert.equal(runPsql("SELECT status FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "suspended");
  runPsql("SELECT public.platform_transition_school_subscription('" + assignedId + "','resume','Review completed','b2000000-0000-4000-8000-000000000001');");
  assert.equal(runPsql("SELECT status FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "active");
  runPsql("SELECT public.platform_transition_school_subscription('" + assignedId + "','cancel','School agreement ended','b2000000-0000-4000-8000-000000000001');");
  assert.equal(runPsql("SELECT status || ':' || (cancelled_at is not null)::text FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "cancelled:true");
  assert.equal(runPsql("SELECT string_agg(event_type, ',' ORDER BY created_at) FROM public.school_subscription_events WHERE subscription_id='" + assignedId + "' AND event_type like 'subscription.%';").split("\n").at(-1), "subscription.assigned,subscription.addon_assigned,subscription.addon_assigned,subscription.renewed,subscription.suspended,subscription.resumed,subscription.cancelled",
    "Renewal, suspension, restoration and cancellation are each audited in order.");
  runPsql("SELECT public.platform_transition_school_subscription('" + assignedId + "','resume','Must reject cancelled subscription','b2000000-0000-4000-8000-000000000001');", true);

  assert.equal(runPsql("SELECT has_function_privilege('anon','public.platform_expire_due_school_subscriptions()','EXECUTE')::text || ':' || has_function_privilege('authenticated','public.platform_expire_due_school_subscriptions()','EXECUTE')::text || ':' || has_function_privilege('service_role','public.platform_expire_due_school_subscriptions()','EXECUTE')::text;"),
    "false:false:true", "Only the trusted server role can run subscription expiry.");
  runPsql("UPDATE public.school_subscriptions SET status='active',cancelled_at=null,starts_at=now()-interval '5 months',ends_at=now()-interval '1 day' WHERE id='" + assignedId + "';");
  runPsql("UPDATE public.school_subscription_addons SET status='active' WHERE subscription_id='" + assignedId + "';");
  assert.equal(runPsql("SELECT public.platform_expire_due_school_subscriptions();").split("\n").at(-1), "1",
    "The expiry processor moves due subscriptions to expired.");
  assert.equal(runPsql("SELECT status FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "expired");
  assert.equal(runPsql("SELECT bool_and(status='expired')::text FROM public.school_subscription_addons WHERE subscription_id='" + assignedId + "';").split("\n").at(-1), "true",
    "Expiry closes active add-ons with the parent subscription.");
  assert.equal(runPsql("SELECT event_type || ':' || coalesce(actor_user_id::text,'system') FROM public.school_subscription_events WHERE subscription_id='" + assignedId + "' AND event_type='subscription.expired';").split("\n").at(-1), "subscription.expired:system",
    "System expiry is recorded with a null human actor.");
  assert.equal(runPsql("SELECT public.platform_expire_due_school_subscriptions();").split("\n").at(-1), "0",
    "Expiry processing is idempotent.");

  runPsql("UPDATE public.school_subscriptions SET status='suspended',suspended_from_status='trialing',ends_at=null,trial_ends_at=now()-interval '1 day' WHERE id='" + assignedId + "';");
  assert.equal(runPsql("SELECT public.platform_expire_due_school_subscriptions();").split("\n").at(-1), "1",
    "A suspended trial expires at its trial end date even when its paid-period end date is null.");
  assert.equal(runPsql("SELECT status FROM public.school_subscriptions WHERE id='" + assignedId + "';").split("\n").at(-1), "expired");

  const replacedSubscriptionId = runPsql("SELECT public.platform_assign_school_subscription('20000000-0000-4000-8000-000000000001','basic','term','active',now(),null,null,200000,false,null,'Integration test: source subscription for replacement','b2000000-0000-4000-8000-000000000001');").split("\\n").at(-1);
  const replacedAddonId = runPsql("SELECT public.platform_set_subscription_addon('" + replacedSubscriptionId + "','parent_portal',1,'active',now(),null,null,'Integration test: active add-on before replacement','b2000000-0000-4000-8000-000000000001');").split("\\n").at(-1);
  assert.ok(replacedAddonId && /^[0-9a-f-]{36}$/i.test(replacedAddonId));
  const replacementSubscriptionId = runPsql("SELECT public.platform_assign_school_subscription('20000000-0000-4000-8000-000000000001','standard','term','pending',now(),null,null,200000,false,null,'Integration test: replace active subscription','b2000000-0000-4000-8000-000000000001');").split("\\n").at(-1);
  assert.ok(replacementSubscriptionId && /^[0-9a-f-]{36}$/i.test(replacementSubscriptionId));
  assert.equal(runPsql("SELECT status FROM public.school_subscriptions WHERE id='" + replacedSubscriptionId + "';").split("\\n").at(-1), "cancelled",
    "Replacing a subscription cancels the previous subscription.");
  assert.equal(runPsql("SELECT status FROM public.school_subscription_addons WHERE id='" + replacedAddonId + "';").split("\\n").at(-1), "cancelled",
    "Replacing a subscription also closes its pending or active add-ons.");
  assert.equal(runPsql("SELECT count(*) FROM public.school_subscription_events WHERE subscription_id='" + replacedSubscriptionId + "' AND event_type='subscription.replaced' AND (metadata->>'closed_addons')::integer=1;").split("\\n").at(-1), "1",
    "Replacement history records how many add-ons were closed.");

  runPsql(`
INSERT INTO public.schools(id,name,slug,status) VALUES
  ('20000000-0000-4000-8000-000000000002','Waiver School 2','waiver-school-2','active'),
  ('20000000-0000-4000-8000-000000000003','Waiver School 3','waiver-school-3','active'),
  ('20000000-0000-4000-8000-000000000004','Waiver School 4','waiver-school-4','active'),
  ('20000000-0000-4000-8000-000000000005','Waiver School 5','waiver-school-5','active'),
  ('20000000-0000-4000-8000-000000000006','Waiver School 6','waiver-school-6','active');
INSERT INTO public.school_subscriptions(
  school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
  base_amount,implementation_fee,implementation_fee_waived,
  implementation_fee_waiver_reason,implementation_fee_waived_by,implementation_fee_waived_at
)
SELECT s.id,'a1000000-0000-4000-8000-000000000001','basic',1,'up_to_200',1,150000,200000,true,
  'Approved launch waiver', 'b2000000-0000-4000-8000-000000000001',now()
FROM public.schools s
WHERE s.id IN (
  '20000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000003',
  '20000000-0000-4000-8000-000000000004',
  '20000000-0000-4000-8000-000000000005'
);
INSERT INTO public.students(school_id,status)
VALUES ('20000000-0000-4000-8000-000000000006','active');
`);
  runPsql("SELECT public.platform_assign_school_subscription('20000000-0000-4000-8000-000000000006','basic','term','pending',now(),null,null,200000,true,'Approved launch waiver','Sixth waiver must be rejected','b2000000-0000-4000-8000-000000000001');", true);

});