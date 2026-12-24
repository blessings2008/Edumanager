create or replace function private.get_effective_school_subscription(
  p_school_id uuid,
  p_checked_at timestamptz
)
returns table (
  subscription_id uuid,
  plan_version_id uuid,
  subscription_status text,
  starts_at timestamptz,
  period_start timestamptz,
  period_end timestamptz,
  grace_until timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    ss.id,
    coalesce(active_checkout.plan_version_id, ss.plan_version_id),
    ss.status,
    ss.starts_at,
    coalesce(active_checkout.period_start, ss.current_period_start),
    greatest(ss.current_period_end, active_checkout.period_end),
    ss.grace_until
  from (
    select *
    from private.school_subscriptions
    where school_id = p_school_id
      and status <> 'cancelled'
    order by created_at desc
    limit 1
  ) ss
  left join lateral (
    select cs.plan_version_id, cs.period_start, cs.period_end
    from private.platform_subscription_checkout_sessions cs
    where cs.subscription_id = ss.id
      and cs.school_id = ss.school_id
      and cs.status = 'confirmed'
      and cs.period_start <= p_checked_at
      and cs.period_start >= coalesce(ss.current_period_start, ss.starts_at)
    order by cs.period_start desc, cs.confirmed_at desc, cs.created_at desc
    limit 1
  ) active_checkout on true;
$function$;

revoke all on function private.get_effective_school_subscription(uuid, timestamptz) from public, anon, authenticated;

create index if not exists platform_subscription_checkout_effective_period_idx
  on private.platform_subscription_checkout_sessions (subscription_id, period_start desc)
  where status = 'confirmed';


CREATE OR REPLACE FUNCTION public.create_school_paychangu_checkout_intent(p_school_id uuid, p_plan_version_id uuid, p_tx_ref text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  current_subscription private.school_subscriptions%rowtype;
  start_at timestamptz;
  end_at timestamptz;
  active_period_end timestamptz;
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

  -- Serialize checkout creation per school, including first-time subscriptions.
  perform 1 from public.schools where id = p_school_id for update;
  if not found then raise exception 'School not found'; end if;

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

  select * into prior_intent from private.platform_subscription_checkout_sessions
    where school_id = p_school_id
      and status = 'checkout_created'
      and expires_at > now()
    order by created_at desc
    limit 1;
  if found then
    raise exception 'A PayChangu checkout is already in progress for this school. Complete it or wait for it to expire.';
  end if;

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

  start_at := now();
  if current_subscription.id is not null and current_subscription.status = 'active' then
    select effective.period_end into active_period_end
    from private.get_effective_school_subscription(p_school_id, now()) effective;
    start_at := greatest(
      now(),
      coalesce(current_subscription.current_period_end, now()),
      coalesce(active_period_end, now())
    );
    if exists (
      select 1 from private.platform_subscription_checkout_sessions cs
      where cs.subscription_id = current_subscription.id
        and cs.status = 'confirmed'
        and cs.period_start > now()
        and cs.period_start >= start_at
    ) then
      raise exception 'A next-renewal plan is already scheduled for this school';
    end if;
  end if;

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
$function$;


CREATE OR REPLACE FUNCTION public.confirm_school_paychangu_payment(p_tx_ref text, p_provider_reference text, p_paid_amount numeric, p_currency text, p_provider_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target private.platform_subscription_checkout_sessions%rowtype;
  current_subscription private.school_subscriptions%rowtype;
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  created_subscription private.school_subscriptions%rowtype;
  created_invoice private.platform_subscription_invoices%rowtype;
  created_payment private.platform_subscription_payments%rowtype;
  invoice_number text;
  next_number bigint;
  result jsonb;
begin
  select * into target from private.platform_subscription_checkout_sessions
    where tx_ref=p_tx_ref for update;
  if not found then raise exception 'Checkout reference was not found'; end if;
  if target.status='confirmed' then
    return jsonb_build_object('status','confirmed','txRef',target.tx_ref,
      'subscriptionId',target.subscription_id,'paidAmount',target.paid_amount,
      'providerReference',target.provider_reference,'confirmedAt',target.confirmed_at);
  end if;
  if target.status <> 'checkout_created' or target.expires_at < now()
    or p_provider_reference is null or length(btrim(p_provider_reference)) < 1
    or p_paid_amount is null or p_paid_amount < target.amount
    or p_currency <> target.currency
  then raise exception 'Payment does not match a valid pending EduManager checkout'; end if;

  select * into target_version from private.platform_subscription_plan_versions where id=target.plan_version_id;
  select * into target_plan from private.platform_subscription_plans where id=target_version.plan_id;

  select * into current_subscription from private.school_subscriptions
    where school_id=target.school_id and status not in ('cancelled','expired')
    order by created_at desc limit 1 for update;

  if found then
    if target.period_start > now() and current_subscription.status = 'active' then
      -- Keep the currently paid plan and period untouched. The confirmed checkout
      -- session becomes effective automatically when its service period begins.
      update private.school_subscriptions set
        grace_until=null,cancel_at_period_end=false,cancelled_at=null,updated_at=now()
      where id=current_subscription.id returning * into created_subscription;
    else
      update private.school_subscriptions set
        plan_version_id=target.plan_version_id,status='active',
        current_period_start=target.period_start,
        current_period_end=target.period_end,
        grace_until=null,cancel_at_period_end=false,cancelled_at=null,updated_at=now()
      where id=current_subscription.id returning * into created_subscription;
    end if;
  else
    insert into private.school_subscriptions(
      school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
    ) values (
      target.school_id,target.plan_version_id,'active',target.period_start,target.period_start,target.period_end
    ) returning * into created_subscription;
  end if;

  next_number := nextval('private.platform_subscription_invoice_number_seq');
  invoice_number := 'EDU-' || to_char(clock_timestamp(),'YYYY') || '-' || lpad(next_number::text,6,'0');
  insert into private.platform_subscription_invoices(
    school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total,
    line_items,issued_at,due_at,paid_at,billing_period_start,billing_period_end
  ) values (
    target.school_id,created_subscription.id,invoice_number,'paid',target.currency,
    target.amount,0,target.amount,
    jsonb_build_array(jsonb_build_object(
      'description',target_plan.display_name || ' platform subscription (' || target.billing_interval || ')',
      'planCode',target_plan.code,'planVersionId',target.plan_version_id,
      'billingInterval',target.billing_interval,'quantity',1,'unitAmount',target.amount,
      'lineTotal',target.amount,'servicePeriodStart',target.period_start,'servicePeriodEnd',target.period_end
    )),now(),now(),now(),target.period_start,target.period_end
  ) returning * into created_invoice;

  insert into private.platform_subscription_payments(
    school_id,subscription_id,invoice_id,status,method,provider,provider_reference,
    idempotency_key,amount,currency,received_at,metadata
  ) values (
    target.school_id,created_subscription.id,created_invoice.id,'confirmed','provider','paychangu',
    btrim(p_provider_reference),target.tx_ref,p_paid_amount,target.currency,now(),
    jsonb_build_object('providerMode',p_provider_mode,'expectedAmount',target.amount,
      'overpaymentAmount',greatest(p_paid_amount-target.amount,0))
  ) returning * into created_payment;

  update private.platform_subscription_checkout_sessions set
    subscription_id=created_subscription.id,status='confirmed',
    provider_reference=btrim(p_provider_reference),paid_amount=p_paid_amount,
    provider_mode=p_provider_mode,confirmed_at=now(),updated_at=now()
    where id=target.id;

  result := jsonb_build_object(
    'status','confirmed','txRef',target.tx_ref,'schoolId',target.school_id,
    'subscriptionId',created_subscription.id,'invoiceId',created_invoice.id,
    'paymentId',created_payment.id,'planName',target_plan.display_name,
    'amount',created_payment.amount,'currency',created_payment.currency,
    'periodStart',target.period_start,'periodEnd',target.period_end,
    'providerReference',created_payment.provider_reference,
    'overpaymentAmount',greatest(p_paid_amount-target.amount,0)
  );
  insert into private.platform_subscription_events(
    school_id,subscription_id,action,reason,before_state,after_state
  ) values (
    target.school_id,created_subscription.id,'platform.payment.paychangu_confirmed',
    'Verified PayChangu checkout payment',
    jsonb_build_object('checkoutStatus',target.status),
    result
  );
  return result;
end;
$function$;


CREATE OR REPLACE FUNCTION public.platform_check_school_entitlement(p_actor_auth_user_id uuid, p_school_id uuid, p_entitlement_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  enforcement_enabled boolean;
  target_school_status text;
  effective_subscription record;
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

  select * into effective_subscription
  from private.get_effective_school_subscription(p_school_id, checked_at);

  if not found then
    return jsonb_build_object(
      'allowed', false,
      'enforcementEnabled', true,
      'entitlementKey', p_entitlement_key,
      'reason', 'subscription_missing'
    );
  end if;

  if effective_subscription.starts_at > checked_at
    or effective_subscription.period_start is null
    or effective_subscription.period_start > checked_at
    or effective_subscription.period_end is null
    or effective_subscription.subscription_status not in ('active', 'trialing', 'expired')
  then
    return jsonb_build_object(
      'allowed', false,
      'enforcementEnabled', true,
      'entitlementKey', p_entitlement_key,
      'subscriptionStatus', effective_subscription.subscription_status,
      'reason', 'subscription_inactive'
    );
  end if;

  if effective_subscription.subscription_status in ('active', 'trialing')
    and effective_subscription.period_end > checked_at
  then
    access_mode := 'full';
  else
    -- A grace window is never shorter than seven days. A founder-set grace_until
    -- may extend it, but cannot shorten the promised seven-day period.
    grace_deadline := greatest(
      coalesce(
        effective_subscription.grace_until,
        effective_subscription.period_end + interval '7 days'
      ),
      effective_subscription.period_end + interval '7 days'
    );
    access_mode := case when checked_at <= grace_deadline then 'grace' else 'read_only' end;
  end if;

  -- This internal key checks only subscription state for write protection.
  -- It deliberately does not grant any feature entitlement.
  if p_entitlement_key <> 'school_access' then
    select * into target_version
    from private.platform_subscription_plan_versions pv
    where pv.id = effective_subscription.plan_version_id;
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
        'subscriptionStatus', effective_subscription.subscription_status,
        'reason', 'entitlement_not_in_plan'
      );
    end if;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'enforcementEnabled', true,
    'accessMode', access_mode,
    'entitlementKey', p_entitlement_key,
    'subscriptionStatus', effective_subscription.subscription_status,
    'periodEndsAt', effective_subscription.period_end,
    'graceUntil', grace_deadline,
    'reason', case access_mode
      when 'full' then 'entitlement_granted'
      when 'grace' then 'subscription_grace_period'
      else 'subscription_expired_read_only'
    end
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.platform_check_my_school_entitlement(p_school_id uuid, p_entitlement_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_auth_user_id uuid;
  result jsonb;
  active_student_count integer := 0;
  student_limit integer;
  plan_name text;
begin
  actor_auth_user_id := auth.uid();
  if actor_auth_user_id is null then
    raise exception 'An authenticated user is required';
  end if;

  result := public.platform_check_school_entitlement(
    actor_auth_user_id, p_school_id, p_entitlement_key
  );

  if p_entitlement_key <> 'school_access' then
    return result;
  end if;

  select count(*)::integer into active_student_count
  from public.students st
  where st.school_id = p_school_id
    and st.status = 'active';

  select
    case when pv.limits ->> 'maxStudents' ~ '^[0-9]+

  return result || jsonb_build_object(
    'studentCount', active_student_count,
    'studentLimit', student_limit,
    'planName', plan_name
  );
end;
$function$;

      then (pv.limits ->> 'maxStudents')::integer else null end,
    p.display_name
  into student_limit, plan_name
  from private.get_effective_school_subscription(p_school_id, statement_timestamp()) effective
  join private.platform_subscription_plan_versions pv on pv.id = effective.plan_version_id
  join private.platform_subscription_plans p on p.id = pv.plan_id;

  return result || jsonb_build_object(
    'studentCount', active_student_count,
    'studentLimit', student_limit,
    'planName', plan_name
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.platform_admin_list_school_subscriptions(p_actor_auth_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ignored_app_user_id uuid;
  result jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'schoolId', s.id,
    'schoolName', s.name,
    'schoolNumber', s.school_number,
    'schoolStatus', s.status,
    'subscription', (
      select jsonb_build_object(
        'id', ss.id,
        'status', effective.subscription_status,
        'periodStart', effective.period_start,
        'periodEnd', effective.period_end,
        'planName', p.display_name,
        'planCode', p.code,
        'currency', pv.currency,
        'amount', pv.amount,
        'billingInterval', pv.billing_interval,
        'upcomingChange', coalesce((
          select jsonb_build_object(
            'planName', next_plan.display_name,
            'planCode', next_plan.code,
            'amount', next_version.amount,
            'currency', next_version.currency,
            'billingInterval', next_version.billing_interval,
            'studentLimit', case when next_version.limits ->> 'maxStudents' ~ '^[0-9]+
    )
  ) order by s.created_at desc), '[]'::jsonb)
  into result
  from public.schools s;
  return result;
end;
$function$;

              then (next_version.limits ->> 'maxStudents')::integer else null end,
            'periodStart', next_checkout.period_start,
            'periodEnd', next_checkout.period_end
          )
          from private.platform_subscription_checkout_sessions next_checkout
          join private.platform_subscription_plan_versions next_version on next_version.id = next_checkout.plan_version_id
          join private.platform_subscription_plans next_plan on next_plan.id = next_version.plan_id
          where next_checkout.subscription_id = effective.subscription_id
            and next_checkout.status = 'confirmed'
            and next_checkout.period_start > statement_timestamp()
            and next_checkout.period_start >= effective.period_end
          order by next_checkout.period_start asc limit 1
        ), 'null'::jsonb)
      )
      from private.get_effective_school_subscription(s.id, statement_timestamp()) effective
      join private.school_subscriptions ss on ss.id = effective.subscription_id
      join private.platform_subscription_plan_versions pv on pv.id = effective.plan_version_id
      join private.platform_subscription_plans p on p.id = pv.plan_id
    )
  ) order by s.created_at desc), '[]'::jsonb)
  into result
  from public.schools s;
  return result;
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_my_school_platform_subscription(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_auth_user_id uuid := auth.uid();
  actor_app_user_id uuid;
  result jsonb;
  access_result jsonb;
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

  access_result := public.platform_check_school_entitlement(
    actor_auth_user_id, p_school_id, 'school_access'
  );

  select jsonb_build_object(
    'subscription',
    coalesce((
      select jsonb_build_object(
        'id', ss.id,
        'status', effective.subscription_status,
        'startsAt', effective.starts_at,
        'currentPeriodStart', effective.period_start,
        'currentPeriodEnd', effective.period_end,
        'graceUntil', case
          when effective.period_end <= statement_timestamp()
            or effective.subscription_status = 'expired'
          then greatest(
            coalesce(effective.grace_until, effective.period_end + interval '7 days'),
            effective.period_end + interval '7 days'
          )
          else effective.grace_until
        end,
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
      from private.get_effective_school_subscription(p_school_id, statement_timestamp()) effective
      join private.school_subscriptions ss on ss.id = effective.subscription_id
      join private.platform_subscription_plan_versions pv on pv.id = effective.plan_version_id
      join private.platform_subscription_plans p on p.id = pv.plan_id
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
    'upcomingChange', coalesce((
      select jsonb_build_object(
        'planCode', next_plan.code,
        'planName', next_plan.display_name,
        'amount', next_version.amount,
        'currency', next_version.currency,
        'billingInterval', next_version.billing_interval,
        'studentLimit', case when next_version.limits ->> 'maxStudents' ~ '^[0-9]+
    'graceUntil', access_result ->> 'graceUntil',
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

          then (next_version.limits ->> 'maxStudents')::integer else null end,
        'periodStart', next_checkout.period_start,
        'periodEnd', next_checkout.period_end
      )
      from private.get_effective_school_subscription(p_school_id, statement_timestamp()) effective
      join private.platform_subscription_checkout_sessions next_checkout
        on next_checkout.subscription_id = effective.subscription_id
      join private.platform_subscription_plan_versions next_version
        on next_version.id = next_checkout.plan_version_id
      join private.platform_subscription_plans next_plan
        on next_plan.id = next_version.plan_id
      where next_checkout.status = 'confirmed'
        and next_checkout.period_start > statement_timestamp()
        and next_checkout.period_start >= effective.period_end
      order by next_checkout.period_start asc
      limit 1
    ), 'null'::jsonb),
    'accessMode', access_result ->> 'accessMode',
    'graceUntil', access_result ->> 'graceUntil',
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

