-- Preserve full access for the paid period, grant a seven-day grace window,
-- then retain read-only access to plan-entitled data. Never delete school data.
create or replace function public.platform_check_school_entitlement(
  p_actor_auth_user_id uuid,
  p_school_id uuid,
  p_entitlement_key text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  enforcement_enabled boolean;
  target_school_status text;
  target_subscription private.school_subscriptions%rowtype;
  target_version private.platform_subscription_plan_versions%rowtype;
  has_entitlement boolean;
  checked_at timestamptz := statement_timestamp();
  grace_deadline timestamptz;
  access_mode text;
begin
  if p_actor_auth_user_id is null or p_school_id is null
    or p_entitlement_key is null
    or p_entitlement_key !~ ('^[a-z][a-z0-9_-]{0,63}' || chr(36))
  then
    raise exception 'A verified user, school and valid entitlement key are required';
  end if;

  if not exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id = u.id
    where u.auth_user_id = p_actor_auth_user_id
      and u.status = 'active'
      and m.school_id = p_school_id
      and m.status = 'active'
  ) then
    raise exception 'Active school membership required';
  end if;

  select s.status into target_school_status
  from public.schools s where s.id = p_school_id;
  if target_school_status is null then
    raise exception 'School not found';
  end if;

  select subscription_enforcement_enabled into enforcement_enabled
  from private.platform_subscription_settings
  where singleton = true;
  if not found then
    raise exception 'Subscription enforcement settings are unavailable';
  end if;

  if not enforcement_enabled then
    return jsonb_build_object(
      'allowed', true,
      'enforcementEnabled', false,
      'accessMode', 'full',
      'entitlementKey', p_entitlement_key,
      'reason', 'enforcement_disabled'
    );
  end if;

  if target_school_status <> 'active' then
    return jsonb_build_object(
      'allowed', false,
      'enforcementEnabled', true,
      'entitlementKey', p_entitlement_key,
      'reason', 'school_not_active'
    );
  end if;

  select * into target_subscription
  from private.school_subscriptions ss
  where ss.school_id = p_school_id
    and ss.status <> 'cancelled'
  order by ss.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed', false,
      'enforcementEnabled', true,
      'entitlementKey', p_entitlement_key,
      'reason', 'subscription_missing'
    );
  end if;

  if target_subscription.starts_at > checked_at
    or target_subscription.current_period_start is null
    or target_subscription.current_period_start > checked_at
    or target_subscription.current_period_end is null
    or target_subscription.status not in ('active', 'trialing', 'expired')
  then
    return jsonb_build_object(
      'allowed', false,
      'enforcementEnabled', true,
      'entitlementKey', p_entitlement_key,
      'subscriptionStatus', target_subscription.status,
      'reason', 'subscription_inactive'
    );
  end if;

  if target_subscription.status in ('active', 'trialing')
    and target_subscription.current_period_end > checked_at
  then
    access_mode := 'full';
  else
    -- A grace window is never shorter than seven days. A founder-set grace_until
    -- may extend it, but cannot shorten the promised seven-day period.
    grace_deadline := greatest(
      coalesce(
        target_subscription.grace_until,
        target_subscription.current_period_end + interval '7 days'
      ),
      target_subscription.current_period_end + interval '7 days'
    );
    access_mode := case when checked_at <= grace_deadline then 'grace' else 'read_only' end;
  end if;

  -- This internal key checks only subscription state for write protection.
  -- It deliberately does not grant any feature entitlement.
  if p_entitlement_key <> 'school_access' then
    select * into target_version
    from private.platform_subscription_plan_versions pv
    where pv.id = target_subscription.plan_version_id;
    if not found then
      return jsonb_build_object(
        'allowed', false,
        'enforcementEnabled', true,
        'entitlementKey', p_entitlement_key,
        'reason', 'plan_version_missing'
      );
    end if;

    has_entitlement := case p_entitlement_key
      when 'students' then
        coalesce(target_version.entitlements @> '{"students":true}'::jsonb, false)
        or coalesce(target_version.entitlements @> '{"students.records":true}'::jsonb, false)
      when 'academics' then
        coalesce(target_version.entitlements @> '{"academics":true}'::jsonb, false)
        or coalesce(target_version.entitlements @> '{"academics.examinations":true}'::jsonb, false)
      when 'attendance' then
        coalesce(target_version.entitlements @> '{"attendance":true}'::jsonb, false)
        or coalesce(target_version.entitlements @> '{"attendance.registers":true}'::jsonb, false)
      else coalesce(
        target_version.entitlements @> jsonb_build_object(p_entitlement_key, true),
        false
      )
    end;

    if not has_entitlement then
      return jsonb_build_object(
        'allowed', false,
        'enforcementEnabled', true,
        'entitlementKey', p_entitlement_key,
        'subscriptionStatus', target_subscription.status,
        'reason', 'entitlement_not_in_plan'
      );
    end if;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'enforcementEnabled', true,
    'accessMode', access_mode,
    'entitlementKey', p_entitlement_key,
    'subscriptionStatus', target_subscription.status,
    'periodEndsAt', target_subscription.current_period_end,
    'graceUntil', grace_deadline,
    'reason', case access_mode
      when 'full' then 'entitlement_granted'
      when 'grace' then 'subscription_grace_period'
      else 'subscription_expired_read_only'
    end
  );
end;
$function$;

revoke all on function public.platform_check_school_entitlement(uuid, uuid, text) from public, anon;
grant execute on function public.platform_check_school_entitlement(uuid, uuid, text) to authenticated;
