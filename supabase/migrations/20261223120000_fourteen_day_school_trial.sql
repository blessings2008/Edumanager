-- New grants only; existing trial dates remain unchanged.
update private.platform_subscription_plans
set display_name = 'Premium (14-day trial)', description = 'Internal trial entitlement only. Free for 14 calendar days; not a purchasable plan.'
where code = 'premium_trial';

create or replace function private.grant_school_free_trial_on_first_admin()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  trial_version_id uuid;
  new_subscription_id uuid;
  trial_start timestamptz;
  trial_end timestamptz;
begin
  if new.status <> 'active'
     or new.role not in ('school_owner', 'school_admin') then
    return new;
  end if;

  -- Founder-held temporary ownership is not the school's first administrator.
  if exists (
    select 1 from private.platform_founders pf
    where pf.app_user_id = new.user_id
      and pf.status = 'active'
  ) then
    return new;
  end if;

  -- Serialize grants per school to prevent concurrent first-admin activations
  -- from producing multiple subscriptions.
  perform 1 from public.schools s where s.id = new.school_id for update;
  if not found then
    raise exception 'School not found while granting trial';
  end if;

  if exists (
    select 1 from private.school_trial_grants g
    where g.school_id = new.school_id
  ) or exists (
    select 1 from private.school_subscriptions ss
    where ss.school_id = new.school_id
      and ss.status not in ('cancelled', 'expired')
  ) then
    return new;
  end if;

  select pv.id into trial_version_id
  from private.platform_subscription_plan_versions pv
  join private.platform_subscription_plans p on p.id = pv.plan_id
  where p.code = 'premium_trial'
    and p.status = 'active'
    and pv.version = 1
    and pv.status = 'active'
  limit 1;

  if trial_version_id is null then
    raise exception 'The Premium trial plan is not configured';
  end if;

  trial_start := clock_timestamp();
  trial_end := trial_start + interval '14 days';

  insert into private.school_subscriptions (
    school_id, plan_version_id, status, starts_at,
    current_period_start, current_period_end
  ) values (
    new.school_id, trial_version_id, 'trialing', trial_start,
    trial_start, trial_end
  )
  returning id into new_subscription_id;

  insert into private.school_trial_grants (
    school_id, subscription_id, granted_at, expires_at
  ) values (
    new.school_id, new_subscription_id, trial_start, trial_end
  );

  insert into private.platform_subscription_events (
    school_id, subscription_id, action, reason, before_state, after_state
  ) values (
    new.school_id,
    new_subscription_id,
    'platform.trial.granted',
    'First active school administrator activated; one-time 14-day Premium trial.',
    '{}'::jsonb,
    jsonb_build_object(
      'status', 'trialing',
      'planCode', 'premium_trial',
      'grantedAt', trial_start,
      'expiresAt', trial_end,
      'durationDays', 14
    )
  );

  return new;
end;
$function$;

