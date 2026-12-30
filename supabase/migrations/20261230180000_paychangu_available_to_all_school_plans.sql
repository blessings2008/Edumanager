-- Online fee collection is a core payment channel available to every school plan.
-- Keep advanced accounting and reporting entitlements separate from this capability.
update private.platform_subscription_plan_versions pv
set entitlements = jsonb_set(
  coalesce(pv.entitlements, '{}'::jsonb),
  '{finance.online_fee_collection}',
  'true'::jsonb,
  true
)
where coalesce(pv.entitlements, '{}'::jsonb) ? 'finance_manual_recording'
   or coalesce(pv.entitlements, '{}'::jsonb) ? 'finance';
