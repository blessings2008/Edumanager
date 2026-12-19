-- Expose trial-specific timing to the school billing reader.
-- Access remains restricted to active school owners and administrators.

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
