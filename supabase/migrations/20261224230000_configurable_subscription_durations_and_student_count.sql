-- Configurable EduManager subscription durations and server-authoritative student population.
alter table private.platform_subscription_settings
  add column if not exists monthly_duration_months integer not null default 1
    check (monthly_duration_months between 1 and 12),
  add column if not exists termly_duration_months integer not null default 4
    check (termly_duration_months between 1 and 12),
  add column if not exists annual_duration_months integer not null default 12
    check (annual_duration_months between 1 and 36),
  add constraint platform_subscription_settings_annual_is_three_terms
    check (annual_duration_months = termly_duration_months * 3);

create or replace function public.get_my_school_platform_subscription(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  actor_auth_user_id uuid := auth.uid();
  actor_app_user_id uuid;
  result jsonb;
begin
  if actor_auth_user_id is null or p_school_id is null then
    raise exception 'Authentication and school context are required';
  end if;

  select u.id into actor_app_user_id
  from public.users u
  where u.auth_user_id = actor_auth_user_id and u.status = 'active';

  if actor_app_user_id is null or not exists (
    select 1
    from public.school_memberships m
    where m.school_id = p_school_id
      and m.user_id = actor_app_user_id
      and m.status = 'active'
      and m.role in ('school_owner', 'school_admin')
  ) then
    raise exception 'Active school membership required';
  end if;

  select jsonb_build_object(
    'subscription',
    coalesce((
      select jsonb_build_object(
        'id', ss.id,
        'status', ss.status,
        'startsAt', ss.starts_at,
        'currentPeriodStart', ss.current_period_start,
        'currentPeriodEnd', ss.current_period_end,
        'graceUntil', ss.grace_until,
        'cancelAtPeriodEnd', ss.cancel_at_period_end,
        'plan', jsonb_build_object(
          'code', p.code,
          'name', p.display_name,
          'currency', pv.currency,
          'amount', pv.amount,
          'billingInterval', pv.billing_interval,
          'entitlements', pv.entitlements,
          'limits', pv.limits
        )
      )
      from private.school_subscriptions ss
      join private.platform_subscription_plan_versions pv on pv.id = ss.plan_version_id
      join private.platform_subscription_plans p on p.id = pv.plan_id
      where ss.school_id = p_school_id
        and ss.status not in ('cancelled', 'expired')
      order by ss.created_at desc
      limit 1
    ), 'null'::jsonb),
    'trial',
    coalesce((
      select jsonb_build_object(
        'isTrial', true,
        'grantedAt', g.granted_at,
        'expiresAt', g.expires_at,
        'daysRemaining', greatest(0, ceil(extract(epoch from (g.expires_at - statement_timestamp())) / 86400.0)::integer),
        'expired', g.expires_at <= statement_timestamp()
      )
      from private.school_trial_grants g
      where g.school_id = p_school_id
    ), 'null'::jsonb),
    'studentCount', (select count(*)::integer from public.students where school_id = p_school_id and status = 'active'),
    'invoices',
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'invoiceNumber', i.invoice_number,
        'status', i.status,
        'currency', i.currency,
        'subtotal', i.subtotal,
        'taxAmount', i.tax_amount,
        'total', i.total,
        'lineItems', i.line_items,
        'issuedAt', i.issued_at,
        'dueAt', i.due_at,
        'paidAt', i.paid_at
      ) order by i.created_at desc)
      from private.platform_subscription_invoices i
      where i.school_id = p_school_id
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$function$;

revoke all on function public.get_my_school_platform_subscription(uuid) from public, anon;
grant execute on function public.get_my_school_platform_subscription(uuid) to authenticated;

create or replace function public.create_school_paychangu_checkout_intent(
  p_school_id uuid, p_plan_version_id uuid, p_tx_ref text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  current_subscription private.school_subscriptions%rowtype;
  current_version private.platform_subscription_plan_versions%rowtype;
  start_at timestamptz;
  end_at timestamptz;
  active_students integer := 0;
  max_students integer;
  monthly_months integer;
  termly_months integer;
  annual_months integer;
  created_intent private.platform_subscription_checkout_sessions%rowtype;
  prior_intent private.platform_subscription_checkout_sessions%rowtype;
begin
  if p_school_id is null or p_plan_version_id is null
    or p_tx_ref is null or p_tx_ref !~ '^[A-Za-z0-9_-]{12,100}$'
    or p_idempotency_key is null or length(p_idempotency_key) < 8 or length(p_idempotency_key) > 120
  then raise exception 'A valid school, plan, transaction reference and idempotency key are required'; end if;

  select * into prior_intent from private.platform_subscription_checkout_sessions
    where idempotency_key = p_idempotency_key;
  if found then
    if prior_intent.school_id <> p_school_id or prior_intent.plan_version_id <> p_plan_version_id then
      raise exception 'Idempotency key was already used for a different checkout';
    end if;
    return jsonb_build_object(
      'checkoutSessionId',prior_intent.id,'txRef',prior_intent.tx_ref,'status',prior_intent.status,
      'amount',prior_intent.amount,'currency',prior_intent.currency,'planName',
      (select display_name from private.platform_subscription_plans p
        join private.platform_subscription_plan_versions v on v.plan_id=p.id
        where v.id=prior_intent.plan_version_id),
      'billingInterval',prior_intent.billing_interval,'periodStart',prior_intent.period_start,
      'periodEnd',prior_intent.period_end,'checkoutUrl',prior_intent.checkout_url
    );
  end if;

  select * into target_version from private.platform_subscription_plan_versions
    where id=p_plan_version_id and status='active'
      and effective_from is not null and effective_from <= now()
      and currency='MWK' and amount is not null and amount > 0
      and amount = round(amount,0);
  if not found then raise exception 'The selected plan version is not active, priced in MWK, or payable'; end if;
  select * into target_plan from private.platform_subscription_plans
    where id=target_version.plan_id and status='active';
  if not found then raise exception 'The selected subscription plan is not active'; end if;

  select * into current_subscription from private.school_subscriptions
    where school_id=p_school_id and status not in ('cancelled','expired')
    order by created_at desc limit 1 for update;

  select count(*)::integer into active_students
  from public.students
  where school_id = p_school_id and status = 'active';

  max_students := nullif(target_version.limits->>'maxStudents','')::integer;
  if max_students is not null and active_students > max_students then
    raise exception 'The school currently has % active students, which exceeds this plan bracket of %. Choose a higher bracket or request a custom quotation.',
      active_students, max_students;
  end if;

  select monthly_duration_months, termly_duration_months, annual_duration_months
    into monthly_months, termly_months, annual_months
  from private.platform_subscription_settings
  where singleton = true;
  if monthly_months is null or termly_months is null or annual_months is null then
    raise exception 'Subscription billing duration settings are unavailable';
  end if;

  if current_subscription.id is not null and current_subscription.status='active' then
    select * into current_version from private.platform_subscription_plan_versions
      where id=current_subscription.plan_version_id;
    if current_version.id is null
      or current_version.plan_id <> target_version.plan_id
      or current_version.billing_interval <> target_version.billing_interval
      or coalesce(current_version.limits->>'maxStudents','__none__')
        <> coalesce(target_version.limits->>'maxStudents','__none__')
    then
      raise exception 'Changing a paid plan, billing cycle or student bracket requires a separately approved billing policy; use the current plan to renew';
    end if;
  end if;

  start_at := now();
  if current_subscription.id is not null and current_subscription.status = 'active'
    and current_subscription.current_period_end > now()
  then start_at := current_subscription.current_period_end; end if;

  end_at := start_at + make_interval(months => case target_version.billing_interval
    when 'monthly' then monthly_months
    when 'termly' then termly_months
    when 'annual' then annual_months
  end);

  insert into private.platform_subscription_checkout_sessions(
    school_id,subscription_id,plan_version_id,tx_ref,idempotency_key,amount,currency,
    billing_interval,period_start,period_end
  ) values (
    p_school_id,case when current_subscription.id is null then null else current_subscription.id end,
    p_plan_version_id,p_tx_ref,p_idempotency_key,target_version.amount,target_version.currency,
    target_version.billing_interval,start_at,end_at
  ) returning * into created_intent;

  return jsonb_build_object(
    'checkoutSessionId',created_intent.id,'txRef',created_intent.tx_ref,'status',created_intent.status,
    'amount',created_intent.amount,'currency',created_intent.currency,'planName',target_plan.display_name,
    'billingInterval',created_intent.billing_interval,'periodStart',created_intent.period_start,
    'periodEnd',created_intent.period_end
  );
end;
$fn$;



create or replace function public.platform_admin_get_subscription_billing_settings(
  p_actor_auth_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  settings_row private.platform_subscription_settings%rowtype;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  select * into settings_row from private.platform_subscription_settings where singleton = true;
  if not found then raise exception 'Subscription billing settings are unavailable'; end if;
  return jsonb_build_object(
    'monthlyDurationMonths', settings_row.monthly_duration_months,
    'termlyDurationMonths', settings_row.termly_duration_months,
    'annualDurationMonths', settings_row.annual_duration_months,
    'updatedAt', settings_row.updated_at
  );
end;
$fn$;

create or replace function public.platform_admin_update_subscription_billing_settings(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_monthly_duration_months integer,
  p_termly_duration_months integer,
  p_annual_duration_months integer,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  before_settings jsonb;
  after_settings jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null
    or p_monthly_duration_months not between 1 and 12
    or p_termly_duration_months not between 1 and 12
    or p_annual_duration_months not between 1 and 36
    or p_annual_duration_months <> p_termly_duration_months * 3
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then raise exception 'Valid billing durations and an audit reason are required'; end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values (p_request_id,p_actor_auth_user_id,'subscription.billing_durations.update')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'subscription.billing_durations.update'
      then raise exception 'Request identifier has already been used for another operation'; end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select jsonb_build_object(
    'monthlyDurationMonths',monthly_duration_months,
    'termlyDurationMonths',termly_duration_months,
    'annualDurationMonths',annual_duration_months
  ) into before_settings
  from private.platform_subscription_settings where singleton=true for update;
  if not found then raise exception 'Subscription billing settings are unavailable'; end if;

  update private.platform_subscription_settings
  set monthly_duration_months=p_monthly_duration_months,
      termly_duration_months=p_termly_duration_months,
      annual_duration_months=p_annual_duration_months,
      updated_at=clock_timestamp(),
      updated_by_auth_user_id=p_actor_auth_user_id
  where singleton=true;

  after_settings := jsonb_build_object(
    'monthlyDurationMonths',p_monthly_duration_months,
    'termlyDurationMonths',p_termly_duration_months,
    'annualDurationMonths',p_annual_duration_months,
    'updatedAt',clock_timestamp()
  );
  update private.platform_subscription_admin_requests set result=after_settings where request_id=p_request_id;
  insert into private.platform_subscription_events(
    actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    p_actor_auth_user_id,'platform.subscription.billing_durations.changed',
    btrim(p_reason),before_settings,after_settings,p_request_id
  );
  return after_settings;
end;
$fn$;

revoke all on function public.platform_admin_get_subscription_billing_settings(uuid) from public,anon,authenticated;
revoke all on function public.platform_admin_update_subscription_billing_settings(uuid,uuid,integer,integer,integer,text) from public,anon,authenticated;
grant execute on function public.platform_admin_get_subscription_billing_settings(uuid) to service_role;
grant execute on function public.platform_admin_update_subscription_billing_settings(uuid,uuid,integer,integer,integer,text) to service_role;
