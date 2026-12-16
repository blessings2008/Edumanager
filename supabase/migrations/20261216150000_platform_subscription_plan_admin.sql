-- Founder-controlled draft plan creation and explicit activation.
-- No plan is seeded or activated by this migration.

create or replace function public.platform_admin_create_subscription_plan(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_code text,
  p_display_name text,
  p_description text default null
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
  created_plan private.platform_subscription_plans%rowtype;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null then raise exception 'A request identifier is required'; end if;
  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'plan.create')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor<>p_actor_auth_user_id or prior_action<>'plan.create' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  insert into private.platform_subscription_plans(code,display_name,description,status)
  values(lower(btrim(p_code)),btrim(p_display_name),nullif(btrim(p_description),''),'draft')
  returning * into created_plan;

  response_payload := jsonb_build_object(
    'id',created_plan.id,'code',created_plan.code,'name',created_plan.display_name,
    'description',created_plan.description,'status',created_plan.status
  );
  update private.platform_subscription_admin_requests set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    action,actor_auth_user_id,reason,after_state,request_id
  ) values (
    'platform.plan.created',p_actor_auth_user_id,'Draft plan created',
    response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

create or replace function public.platform_admin_create_subscription_plan_version(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_plan_id uuid,
  p_currency text,
  p_amount numeric,
  p_billing_interval text,
  p_entitlements jsonb default '{}'::jsonb,
  p_limits jsonb default '{}'::jsonb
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
  next_version integer;
  created_version private.platform_subscription_plan_versions%rowtype;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_plan_id is null then raise exception 'A request identifier and plan are required'; end if;
  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'plan.version.create')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor<>p_actor_auth_user_id or prior_action<>'plan.version.create' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  perform 1 from private.platform_subscription_plans
  where id=p_plan_id and status<>'archived' for update;
  if not found then raise exception 'The requested plan is unavailable'; end if;

  select coalesce(max(version),0)+1 into next_version
  from private.platform_subscription_plan_versions where plan_id=p_plan_id;
  insert into private.platform_subscription_plan_versions(
    plan_id,version,currency,amount,billing_interval,entitlements,limits,status
  ) values (
    p_plan_id,next_version,upper(btrim(p_currency)),p_amount,p_billing_interval,
    coalesce(p_entitlements,'{}'::jsonb),coalesce(p_limits,'{}'::jsonb),'draft'
  ) returning * into created_version;

  response_payload := jsonb_build_object(
    'id',created_version.id,'planId',created_version.plan_id,
    'version',created_version.version,'currency',created_version.currency,
    'amount',created_version.amount,'billingInterval',created_version.billing_interval,
    'entitlements',created_version.entitlements,'limits',created_version.limits,
    'status',created_version.status
  );
  update private.platform_subscription_admin_requests set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    action,actor_auth_user_id,reason,after_state,request_id
  ) values (
    'platform.plan.version.created',p_actor_auth_user_id,'Draft plan version created',
    response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

create or replace function public.platform_admin_activate_subscription_plan_version(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_plan_version_id uuid,
  p_effective_from timestamptz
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
  target private.platform_subscription_plan_versions%rowtype;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_plan_version_id is null or p_effective_from is null then
    raise exception 'A request identifier, plan version and effective date are required';
  end if;
  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'plan.version.activate')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor<>p_actor_auth_user_id or prior_action<>'plan.version.activate' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target from private.platform_subscription_plan_versions
  where id=p_plan_version_id for update;
  if target.id is null or target.status<>'draft' or target.amount is null then
    raise exception 'Only a draft plan version with an explicitly configured price can be activated';
  end if;

  update private.platform_subscription_plan_versions
  set status='retired'
  where plan_id=target.plan_id and status='active';
  update private.platform_subscription_plan_versions
  set status='active',effective_from=p_effective_from
  where id=target.id;
  update private.platform_subscription_plans
  set status='active'
  where id=target.plan_id;

  response_payload := jsonb_build_object(
    'id',target.id,'planId',target.plan_id,'version',target.version,
    'currency',target.currency,'amount',target.amount,
    'billingInterval',target.billing_interval,'status','active',
    'effectiveFrom',p_effective_from
  );
  update private.platform_subscription_admin_requests set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    action,actor_auth_user_id,reason,after_state,request_id
  ) values (
    'platform.plan.version.activated',p_actor_auth_user_id,'Plan pricing and terms explicitly activated',
    response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_create_subscription_plan(uuid,uuid,text,text,text)
  from public, anon, authenticated;
revoke all on function public.platform_admin_create_subscription_plan_version(uuid,uuid,uuid,text,numeric,text,jsonb,jsonb)
  from public, anon, authenticated;
revoke all on function public.platform_admin_activate_subscription_plan_version(uuid,uuid,uuid,timestamptz)
  from public, anon, authenticated;
grant execute on function public.platform_admin_create_subscription_plan(uuid,uuid,text,text,text)
  to service_role;
grant execute on function public.platform_admin_create_subscription_plan_version(uuid,uuid,uuid,text,numeric,text,jsonb,jsonb)
  to service_role;
grant execute on function public.platform_admin_activate_subscription_plan_version(uuid,uuid,uuid,timestamptz)
  to service_role;
