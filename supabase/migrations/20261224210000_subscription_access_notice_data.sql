-- Expose the effective subscription access state and active-student limit to
-- authenticated school members for workspace notices. No school data is changed.
create or replace function public.platform_check_my_school_entitlement(
  p_school_id uuid,
  p_entitlement_key text
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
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
    case when pv.limits ->> 'maxStudents' ~ '^[0-9]+$'
      then (pv.limits ->> 'maxStudents')::integer else null end,
    p.display_name
  into student_limit, plan_name
  from private.school_subscriptions ss
  join private.platform_subscription_plan_versions pv on pv.id = ss.plan_version_id
  join private.platform_subscription_plans p on p.id = pv.plan_id
  where ss.school_id = p_school_id
    and ss.status <> 'cancelled'
  order by ss.created_at desc
  limit 1;

  return result || jsonb_build_object(
    'studentCount', active_student_count,
    'studentLimit', student_limit,
    'planName', plan_name
  );
end;
$function$;

-- Include expired subscriptions in the school owner's billing view so the
-- current plan remains visible and renewal is straightforward.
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
        'status', ss.status,
        'startsAt', ss.starts_at,
        'currentPeriodStart', ss.current_period_start,
        'currentPeriodEnd', ss.current_period_end,
        'graceUntil', case
          when ss.current_period_end <= statement_timestamp()
            or ss.status = 'expired'
          then greatest(
            coalesce(ss.grace_until, ss.current_period_end + interval '7 days'),
            ss.current_period_end + interval '7 days'
          )
          else ss.grace_until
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
      from private.school_subscriptions ss
      join private.platform_subscription_plan_versions pv on pv.id = ss.plan_version_id
      join private.platform_subscription_plans p on p.id = pv.plan_id
      where ss.school_id = p_school_id
        and ss.status <> 'cancelled'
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
