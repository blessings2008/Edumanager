-- Server-side subscription entitlement evaluation with an explicit rollout switch.
-- Enforcement defaults OFF so existing schools are not blocked before commercial terms and module mapping are approved.

create table private.platform_subscription_settings (
  singleton boolean primary key default true check (singleton),
  subscription_enforcement_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by_auth_user_id uuid references auth.users(id) on delete restrict
);

insert into private.platform_subscription_settings(singleton,subscription_enforcement_enabled)
values (true,false)
on conflict(singleton) do nothing;

revoke all on table private.platform_subscription_settings from public,anon,authenticated;
grant all on table private.platform_subscription_settings to service_role;

create or replace function private.prevent_platform_subscription_settings_delete()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'The platform subscription enforcement settings row cannot be deleted';
end;
$fn$;

create trigger platform_subscription_settings_no_delete
before delete on private.platform_subscription_settings
for each row execute function private.prevent_platform_subscription_settings_delete();

create or replace function public.platform_check_school_entitlement(
  p_actor_auth_user_id uuid,
  p_school_id uuid,
  p_entitlement_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  enforcement_enabled boolean;
  target_school_status text;
  target_subscription private.school_subscriptions%rowtype;
  target_version private.platform_subscription_plan_versions%rowtype;
  has_entitlement boolean;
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
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=p_actor_auth_user_id
      and u.status='active'
      and m.school_id=p_school_id
      and m.status='active'
  ) then
    raise exception 'Active school membership required';
  end if;

  select s.status into target_school_status
  from public.schools s where s.id=p_school_id;
  if target_school_status is null then
    raise exception 'School not found';
  end if;

  select subscription_enforcement_enabled into enforcement_enabled
  from private.platform_subscription_settings where singleton=true;
  if not found then
    raise exception 'Subscription enforcement settings are unavailable';
  end if;

  if not enforcement_enabled then
    return jsonb_build_object(
      'allowed',true,'enforcementEnabled',false,
      'entitlementKey',p_entitlement_key,'reason','enforcement_disabled'
    );
  end if;

  if target_school_status <> 'active' then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','school_not_active'
    );
  end if;

  select * into target_subscription
  from private.school_subscriptions ss
  where ss.school_id=p_school_id
    and ss.status not in ('cancelled','expired')
  order by ss.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','subscription_missing'
    );
  end if;

  if target_subscription.status not in ('active','trialing')
    or target_subscription.starts_at > clock_timestamp()
    or target_subscription.current_period_start is null
    or target_subscription.current_period_start > clock_timestamp()
    or target_subscription.current_period_end is null
    or target_subscription.current_period_end <= clock_timestamp()
  then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','subscription_inactive'
    );
  end if;

  select * into target_version
  from private.platform_subscription_plan_versions pv
  where pv.id=target_subscription.plan_version_id;
  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','plan_version_missing'
    );
  end if;

  has_entitlement := coalesce(target_version.entitlements @> jsonb_build_object(p_entitlement_key,true),false);
  if not has_entitlement then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','entitlement_not_in_plan'
    );
  end if;

  return jsonb_build_object(
    'allowed',true,'enforcementEnabled',true,
    'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
    'reason','entitlement_granted'
  );
end;
$fn$;

revoke all on function public.platform_check_school_entitlement(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.platform_check_school_entitlement(uuid,uuid,text)
  to service_role;

create or replace function public.platform_admin_set_subscription_enforcement(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  previous_enabled boolean;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_enabled is null
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A request ID, enforcement setting and audit reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'subscription.enforcement.set')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.enforcement.set' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select subscription_enforcement_enabled into previous_enabled
  from private.platform_subscription_settings
  where singleton=true
  for update;

  update private.platform_subscription_settings
    set subscription_enforcement_enabled=p_enabled,
        updated_at=clock_timestamp(),
        updated_by_auth_user_id=p_actor_auth_user_id
    where singleton=true;

  response_payload := jsonb_build_object(
    'enforcementEnabled',p_enabled,
    'previousEnforcementEnabled',coalesce(previous_enabled,false),
    'updatedAt',clock_timestamp()
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;

  insert into private.platform_subscription_events(
    actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_actor_auth_user_id,'platform.subscription.enforcement.changed',btrim(p_reason),
    jsonb_build_object('enforcementEnabled',coalesce(previous_enabled,false)),
    response_payload,p_request_id
  );

  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  to service_role;

  then
    raise exception 'A verified user, school and valid entitlement key are required';
  end if;

  if not exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=p_actor_auth_user_id
      and u.status='active'
      and m.school_id=p_school_id
      and m.status='active'
  ) then
    raise exception 'Active school membership required';
  end if;

  select s.status into target_school_status
  from public.schools s where s.id=p_school_id;
  if target_school_status is null then
    raise exception 'School not found';
  end if;

  select subscription_enforcement_enabled into enforcement_enabled
  from private.platform_subscription_settings where singleton=true;
  enforcement_enabled := coalesce(enforcement_enabled,false);

  if not enforcement_enabled then
    return jsonb_build_object(
      'allowed',true,'enforcementEnabled',false,
      'entitlementKey',p_entitlement_key,'reason','enforcement_disabled'
    );
  end if;

  if target_school_status <> 'active' then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','school_not_active'
    );
  end if;

  select * into target_subscription
  from private.school_subscriptions ss
  where ss.school_id=p_school_id
    and ss.status not in ('cancelled','expired')
  order by ss.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','subscription_missing'
    );
  end if;

  if target_subscription.status not in ('active','trialing')
    or target_subscription.starts_at > clock_timestamp()
    or target_subscription.current_period_end is null
    or target_subscription.current_period_end <= clock_timestamp()
  then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','subscription_inactive'
    );
  end if;

  select * into target_version
  from private.platform_subscription_plan_versions pv
  where pv.id=target_subscription.plan_version_id;
  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','plan_version_missing'
    );
  end if;

  has_entitlement := coalesce(target_version.entitlements -> p_entitlement_key = 'true'::jsonb,false);
  if not has_entitlement then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','entitlement_not_in_plan'
    );
  end if;

  return jsonb_build_object(
    'allowed',true,'enforcementEnabled',true,
    'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
    'reason','entitlement_granted'
  );
end;
$fn$;

revoke all on function public.platform_check_school_entitlement(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.platform_check_school_entitlement(uuid,uuid,text)
  to service_role;

create or replace function public.platform_admin_set_subscription_enforcement(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  previous_enabled boolean;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_enabled is null
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A request ID, enforcement setting and audit reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'subscription.enforcement.set')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.enforcement.set' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select subscription_enforcement_enabled into previous_enabled
  from private.platform_subscription_settings
  where singleton=true
  for update;

  update private.platform_subscription_settings
    set subscription_enforcement_enabled=p_enabled,
        updated_at=clock_timestamp(),
        updated_by_auth_user_id=p_actor_auth_user_id
    where singleton=true;

  response_payload := jsonb_build_object(
    'enforcementEnabled',p_enabled,
    'previousEnforcementEnabled',coalesce(previous_enabled,false),
    'updatedAt',clock_timestamp()
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;

  insert into private.platform_subscription_events(
    actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_actor_auth_user_id,'platform.subscription.enforcement.changed',btrim(p_reason),
    jsonb_build_object('enforcementEnabled',coalesce(previous_enabled,false)),
    response_payload,p_request_id
  );

  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  to service_role;

  then
    raise exception 'A verified user, school and valid entitlement key are required';
  end if;

  if not exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=p_actor_auth_user_id
      and u.status='active'
      and m.school_id=p_school_id
      and m.status='active'
  ) then
    raise exception 'Active school membership required';
  end if;

  select s.status into target_school_status
  from public.schools s where s.id=p_school_id;
  if target_school_status is null then
    raise exception 'School not found';
  end if;

  select subscription_enforcement_enabled into enforcement_enabled
  from private.platform_subscription_settings where singleton=true;
  if not found then
    raise exception 'Subscription enforcement settings are unavailable';
  end if;

  if not enforcement_enabled then
    return jsonb_build_object(
      'allowed',true,'enforcementEnabled',false,
      'entitlementKey',p_entitlement_key,'reason','enforcement_disabled'
    );
  end if;

  if target_school_status <> 'active' then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','school_not_active'
    );
  end if;

  select * into target_subscription
  from private.school_subscriptions ss
  where ss.school_id=p_school_id
    and ss.status not in ('cancelled','expired')
  order by ss.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','subscription_missing'
    );
  end if;

  if target_subscription.status not in ('active','trialing')
    or target_subscription.starts_at > clock_timestamp()
    or target_subscription.current_period_start is null
    or target_subscription.current_period_start > clock_timestamp()
    or target_subscription.current_period_end is null
    or target_subscription.current_period_end <= clock_timestamp()
  then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','subscription_inactive'
    );
  end if;

  select * into target_version
  from private.platform_subscription_plan_versions pv
  where pv.id=target_subscription.plan_version_id;
  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','plan_version_missing'
    );
  end if;

  has_entitlement := coalesce(target_version.entitlements @> jsonb_build_object(p_entitlement_key,true),false);
  if not has_entitlement then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','entitlement_not_in_plan'
    );
  end if;

  return jsonb_build_object(
    'allowed',true,'enforcementEnabled',true,
    'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
    'reason','entitlement_granted'
  );
end;
$fn$;

revoke all on function public.platform_check_school_entitlement(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.platform_check_school_entitlement(uuid,uuid,text)
  to service_role;

create or replace function public.platform_admin_set_subscription_enforcement(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  previous_enabled boolean;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_enabled is null
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A request ID, enforcement setting and audit reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'subscription.enforcement.set')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.enforcement.set' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select subscription_enforcement_enabled into previous_enabled
  from private.platform_subscription_settings
  where singleton=true
  for update;

  update private.platform_subscription_settings
    set subscription_enforcement_enabled=p_enabled,
        updated_at=clock_timestamp(),
        updated_by_auth_user_id=p_actor_auth_user_id
    where singleton=true;

  response_payload := jsonb_build_object(
    'enforcementEnabled',p_enabled,
    'previousEnforcementEnabled',coalesce(previous_enabled,false),
    'updatedAt',clock_timestamp()
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;

  insert into private.platform_subscription_events(
    actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_actor_auth_user_id,'platform.subscription.enforcement.changed',btrim(p_reason),
    jsonb_build_object('enforcementEnabled',coalesce(previous_enabled,false)),
    response_payload,p_request_id
  );

  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  to service_role;

  then
    raise exception 'A verified user, school and valid entitlement key are required';
  end if;

  if not exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=p_actor_auth_user_id
      and u.status='active'
      and m.school_id=p_school_id
      and m.status='active'
  ) then
    raise exception 'Active school membership required';
  end if;

  select s.status into target_school_status
  from public.schools s where s.id=p_school_id;
  if target_school_status is null then
    raise exception 'School not found';
  end if;

  select subscription_enforcement_enabled into enforcement_enabled
  from private.platform_subscription_settings where singleton=true;
  enforcement_enabled := coalesce(enforcement_enabled,false);

  if not enforcement_enabled then
    return jsonb_build_object(
      'allowed',true,'enforcementEnabled',false,
      'entitlementKey',p_entitlement_key,'reason','enforcement_disabled'
    );
  end if;

  if target_school_status <> 'active' then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','school_not_active'
    );
  end if;

  select * into target_subscription
  from private.school_subscriptions ss
  where ss.school_id=p_school_id
    and ss.status not in ('cancelled','expired')
  order by ss.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','subscription_missing'
    );
  end if;

  if target_subscription.status not in ('active','trialing')
    or target_subscription.starts_at > clock_timestamp()
    or target_subscription.current_period_end is null
    or target_subscription.current_period_end <= clock_timestamp()
  then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','subscription_inactive'
    );
  end if;

  select * into target_version
  from private.platform_subscription_plan_versions pv
  where pv.id=target_subscription.plan_version_id;
  if not found then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'reason','plan_version_missing'
    );
  end if;

  has_entitlement := coalesce(target_version.entitlements -> p_entitlement_key = 'true'::jsonb,false);
  if not has_entitlement then
    return jsonb_build_object(
      'allowed',false,'enforcementEnabled',true,
      'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
      'reason','entitlement_not_in_plan'
    );
  end if;

  return jsonb_build_object(
    'allowed',true,'enforcementEnabled',true,
    'entitlementKey',p_entitlement_key,'subscriptionStatus',target_subscription.status,
    'reason','entitlement_granted'
  );
end;
$fn$;

revoke all on function public.platform_check_school_entitlement(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.platform_check_school_entitlement(uuid,uuid,text)
  to service_role;

create or replace function public.platform_admin_set_subscription_enforcement(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  previous_enabled boolean;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_enabled is null
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A request ID, enforcement setting and audit reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'subscription.enforcement.set')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.enforcement.set' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select subscription_enforcement_enabled into previous_enabled
  from private.platform_subscription_settings
  where singleton=true
  for update;

  update private.platform_subscription_settings
    set subscription_enforcement_enabled=p_enabled,
        updated_at=clock_timestamp(),
        updated_by_auth_user_id=p_actor_auth_user_id
    where singleton=true;

  response_payload := jsonb_build_object(
    'enforcementEnabled',p_enabled,
    'previousEnforcementEnabled',coalesce(previous_enabled,false),
    'updatedAt',clock_timestamp()
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;

  insert into private.platform_subscription_events(
    actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_actor_auth_user_id,'platform.subscription.enforcement.changed',btrim(p_reason),
    jsonb_build_object('enforcementEnabled',coalesce(previous_enabled,false)),
    response_payload,p_request_id
  );

  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_set_subscription_enforcement(uuid,uuid,boolean,text)
  to service_role;
