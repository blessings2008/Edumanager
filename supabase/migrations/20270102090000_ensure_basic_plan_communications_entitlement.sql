-- Re-apply the Basic communications entitlement to every active Basic plan
-- version, including versions created after the original notices rollout.
-- This is intentionally idempotent and does not alter school subscriptions.

UPDATE private.platform_subscription_plan_versions pv
SET entitlements = COALESCE(pv.entitlements, '{}'::jsonb)
  || jsonb_build_object('communications', true)
FROM private.platform_subscription_plans p
WHERE p.id = pv.plan_id
  AND p.code = 'basic'
  AND pv.status = 'active'
  AND COALESCE((pv.entitlements ->> 'communications')::boolean, false) IS DISTINCT FROM true;
