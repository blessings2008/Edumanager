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
