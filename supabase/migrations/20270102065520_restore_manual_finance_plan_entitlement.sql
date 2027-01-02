-- Ensure every active or draft school plan version retains manual fee recording.
-- Basic also includes in-app school communications, matching the agreed Basic plan.
UPDATE private.platform_subscription_plan_versions v
SET entitlements =
  (coalesce(v.entitlements, '{}'::jsonb) - 'finance_manual' - 'manual_finance')
  || jsonb_build_object('finance_manual_recording', true)
  || CASE WHEN p.code = 'basic'
      THEN jsonb_build_object('communications', true)
      ELSE '{}'::jsonb
     END
FROM private.platform_subscription_plans p
WHERE p.id = v.plan_id
  AND p.code IN ('basic', 'standard', 'premium', 'premium_trial')
  AND v.status IN ('active', 'draft');
