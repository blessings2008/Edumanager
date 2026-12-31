-- School notices are a core school communication feature and are included
-- in the Basic plan. Keep every currently active Basic plan version aligned.
update private.platform_subscription_plan_versions pv
set entitlements = coalesce(pv.entitlements, '{}'::jsonb) || jsonb_build_object('communications', true)
from private.platform_subscription_plans p
where p.id = pv.plan_id
  and p.code = 'basic'
  and pv.status = 'active'
  and coalesce((pv.entitlements ->> 'communications')::boolean, false) is distinct from true;
