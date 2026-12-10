-- Serialize the one-time initial platform-admin bootstrap so two concurrent
-- setup attempts cannot appoint different first administrators.
create or replace function public.platform_bootstrap_first_administrator(
  p_user_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_user_id is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'A valid application user and bootstrap reason are required';
  end if;

  perform pg_advisory_xact_lock(734921860125);

  if exists (select 1 from public.platform_administrators where status = 'active') then
    raise exception 'Initial platform administrator has already been provisioned';
  end if;

  if not exists (
    select 1 from public.users
    where id = p_user_id and status = 'active' and auth_user_id is not null
  ) then
    raise exception 'Target must be an active EduManager user linked to Supabase Auth';
  end if;

  insert into public.platform_administrators (
    user_id, status, granted_by, granted_at, reason
  ) values (
    p_user_id, 'active', null, now(), btrim(p_reason)
  );

  return p_user_id;
end;
$function$;

revoke all on function public.platform_bootstrap_first_administrator(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.platform_bootstrap_first_administrator(uuid, text)
  to service_role;

comment on function public.platform_bootstrap_first_administrator(uuid, text) is
  'One-time, serialized initial platform administrator provisioning. Callable only by service_role; records an immutable audit event.';
