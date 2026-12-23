-- One-time 30-day Premium trial for each school.
-- The grant is created in the same transaction as the first non-Founder
-- school_owner/school_admin membership becoming active.
-- No existing school is backfilled and no production data is seeded.

create table if not exists private.school_trial_grants (
  school_id uuid primary key references public.schools(id) on delete restrict,
  subscription_id uuid not null unique references private.school_subscriptions(id) on delete restrict,
  granted_at timestamptz not null,
  expires_at timestamptz not null,
  constraint school_trial_grants_valid_period check (expires_at > granted_at)
);

comment on table private.school_trial_grants is
  'Immutable one-time record of a school''s 30-day Premium trial grant.';

-- The trial catalogue entry is deliberately free and cannot be mistaken for
-- a purchasable recurring price. Commercial Premium prices remain separate.
insert into private.platform_subscription_plans (code, display_name, description, status)
values (
  'premium_trial',
  'Premium (30-day trial)',
  'Internal trial entitlement only. Free for 30 calendar days; not a purchasable plan.',
  'active'
)
on conflict (code) do update
set display_name = excluded.display_name,
    description = excluded.description,
    status = 'active';

with trial_plan as (
  select id from private.platform_subscription_plans where code = 'premium_trial'
),
existing_version as (
  select pv.id
  from private.platform_subscription_plan_versions pv
  join trial_plan p on p.id = pv.plan_id
  where pv.version = 1
),
new_version as (
  insert into private.platform_subscription_plan_versions (
    plan_id, version, currency, amount, billing_interval,
    entitlements, limits, status, effective_from
  )
  select
    p.id,
    1,
    'MWK',
    0,
    'annual',
    jsonb_build_object(
      'students.records', true,
      'attendance.registers', true,
      'academics.examinations', true,
      'finance.fee_billing', true,
      'learning.assignments', true,
      'learning.quizzes', true,
      'analytics.advanced', true,
      'campuses.multiple', true,
      'finance', true
    ),
    '{}'::jsonb,
    'active',
    clock_timestamp()
  from trial_plan p
  where not exists (select 1 from existing_version)
  returning id
)
select id from new_version;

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
  trial_end := trial_start + interval '30 days';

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
    'First active school administrator activated; one-time 30-day Premium trial.',
    '{}'::jsonb,
    jsonb_build_object(
      'status', 'trialing',
      'planCode', 'premium_trial',
      'grantedAt', trial_start,
      'expiresAt', trial_end,
      'durationDays', 30
    )
  );

  return new;
end;
$function$;

drop trigger if exists school_memberships_grant_first_admin_trial
  on public.school_memberships;

create trigger school_memberships_grant_first_admin_trial
after insert or update of status, role on public.school_memberships
for each row
execute function private.grant_school_free_trial_on_first_admin();

-- Keep trial expiry fail-closed even if a scheduled status-maintenance task
-- has not yet changed 'trialing' to 'expired'. The existing entitlement RPC
-- already checks current_period_end against clock_timestamp().
