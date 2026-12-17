-- Trusted platform subscription read and administration RPCs.
-- The private billing tables remain inaccessible to browser roles.

create table private.platform_subscription_admin_requests (
  request_id uuid primary key,
  actor_auth_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null,
  result jsonb,
  created_at timestamptz not null default now()
);

revoke all on table private.platform_subscription_admin_requests from public, anon, authenticated;
grant all on table private.platform_subscription_admin_requests to service_role;

create or replace function private.assert_platform_founder(p_actor_auth_user_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  founder_app_user_id uuid;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then
    raise exception 'This operation is available only through the trusted server';
  end if;
  if p_actor_auth_user_id is null then
    raise exception 'A verified Founder identity is required';
  end if;
  select pf.app_user_id into founder_app_user_id
  from private.platform_founders pf
  join auth.users au on au.id = pf.auth_user_id
  join public.users u on u.id = pf.app_user_id
    and u.auth_user_id = au.id and u.status = 'active'
  where pf.auth_user_id = p_actor_auth_user_id
    and pf.status = 'active'
    and au.email_confirmed_at is not null;
  if founder_app_user_id is null then
    raise exception 'Founder authorization required';
  end if;
  return founder_app_user_id;
end;
$fn$;

revoke all on function private.assert_platform_founder(uuid) from public, anon, authenticated;
grant execute on function private.assert_platform_founder(uuid) to service_role;

-- School members can view only their own school's platform subscription and invoices.
-- Payment evidence and internal administration metadata are intentionally excluded.
create or replace function public.get_my_school_platform_subscription(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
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
$fn$;

revoke all on function public.get_my_school_platform_subscription(uuid) from public, anon;
grant execute on function public.get_my_school_platform_subscription(uuid) to authenticated;

-- Founder-only plan catalogue read. This does not mutate commercial configuration.
create or replace function public.platform_admin_list_subscription_plans(p_actor_auth_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  result jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'code', p.code,
    'name', p.display_name,
    'description', p.description,
    'status', p.status,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pv.id,
        'version', pv.version,
        'currency', pv.currency,
        'amount', pv.amount,
        'billingInterval', pv.billing_interval,
        'entitlements', pv.entitlements,
        'limits', pv.limits,
        'status', pv.status,
        'effectiveFrom', pv.effective_from
      ) order by pv.version desc)
      from private.platform_subscription_plan_versions pv
      where pv.plan_id = p.id
    ), '[]'::jsonb)
  ) order by p.created_at desc), '[]'::jsonb)
  into result
  from private.platform_subscription_plans p;
  return result;
end;
$fn$;

revoke all on function public.platform_admin_list_subscription_plans(uuid) from public, anon, authenticated;
grant execute on function public.platform_admin_list_subscription_plans(uuid) to service_role;

-- Founder-only school/subscription overview for platform operations.
create or replace function public.platform_admin_list_school_subscriptions(p_actor_auth_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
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
        'status', ss.status,
        'periodStart', ss.current_period_start,
        'periodEnd', ss.current_period_end,
        'planName', p.display_name,
        'planCode', p.code,
        'currency', pv.currency,
        'amount', pv.amount,
        'billingInterval', pv.billing_interval
      )
      from private.school_subscriptions ss
      join private.platform_subscription_plan_versions pv on pv.id = ss.plan_version_id
      join private.platform_subscription_plans p on p.id = pv.plan_id
      where ss.school_id = s.id
        and ss.status not in ('cancelled', 'expired')
      order by ss.created_at desc limit 1
    )
  ) order by s.created_at desc), '[]'::jsonb)
  into result
  from public.schools s;
  return result;
end;
$fn$;

revoke all on function public.platform_admin_list_school_subscriptions(uuid) from public, anon, authenticated;
grant execute on function public.platform_admin_list_school_subscriptions(uuid) to service_role;
