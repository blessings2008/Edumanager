-- Founder-authorized assignment of an explicitly configured plan version to a school.
-- This records platform access terms only; it does not issue an invoice or confirm payment.

create or replace function public.platform_admin_assign_school_subscription(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_school_id uuid,
  p_plan_version_id uuid,
  p_starts_at timestamptz,
  p_period_start timestamptz,
  p_period_end timestamptz,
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
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  target_school public.schools%rowtype;
  created_subscription private.school_subscriptions%rowtype;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);

  if p_request_id is null or p_school_id is null or p_plan_version_id is null
    or p_starts_at is null or p_period_start is null or p_period_end is null
    or p_period_end <= p_period_start
    or p_starts_at > p_period_start
    or nullif(btrim(p_reason), '') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A school, active plan version, explicit valid dates, request ID and reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'subscription.assign')
  on conflict(request_id) do nothing;

  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests
    where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.assign' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target_school
  from public.schools
  where id=p_school_id
  for key share;
  if not found then raise exception 'School not found'; end if;

  select * into target_version
  from private.platform_subscription_plan_versions
  where id=p_plan_version_id and status='active'
    and effective_from is not null and effective_from <= p_starts_at
  for key share;
  if not found or target_version.amount is null then
    raise exception 'An active, priced plan version effective by the subscription start date is required';
  end if;

  select * into target_plan
  from private.platform_subscription_plans
  where id=target_version.plan_id and status='active';
  if not found then raise exception 'The selected plan is not active'; end if;

  if exists (
    select 1 from private.school_subscriptions
    where school_id=p_school_id and status not in ('cancelled','expired')
  ) then
    raise exception 'The school already has a current subscription; use an explicit lifecycle or replacement workflow';
  end if;

  insert into private.school_subscriptions(
    school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
  ) values (
    p_school_id,p_plan_version_id,'active',p_starts_at,p_period_start,p_period_end
  ) returning * into created_subscription;

  response_payload := jsonb_build_object(
    'subscriptionId',created_subscription.id,
    'schoolId',created_subscription.school_id,
    'planVersionId',created_subscription.plan_version_id,
    'status',created_subscription.status,
    'startsAt',created_subscription.starts_at,
    'currentPeriodStart',created_subscription.current_period_start,
    'currentPeriodEnd',created_subscription.current_period_end,
    'planCode',target_plan.code,
    'planName',target_plan.display_name,
    'currency',target_version.currency,
    'amount',target_version.amount,
    'billingInterval',target_version.billing_interval
  );

  update private.platform_subscription_admin_requests
    set result=response_payload
    where request_id=p_request_id;

  insert into private.platform_subscription_events(
    school_id,subscription_id,actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_school_id,created_subscription.id,p_actor_auth_user_id,
    'platform.subscription.assigned',btrim(p_reason),'{}'::jsonb,response_payload,p_request_id
  );

  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_assign_school_subscription(uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.platform_admin_assign_school_subscription(uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,text)
  to service_role;
