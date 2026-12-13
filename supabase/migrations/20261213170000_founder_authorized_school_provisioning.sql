-- Founder-only minimal school creation. Education levels and academic setup
-- are intentionally left for the school's administrator after handover.

create table if not exists private.platform_founders (
  auth_user_id uuid primary key references auth.users(id) on delete restrict,
  app_user_id uuid not null unique references public.users(id) on delete restrict,
  status text not null default 'active' check (status in ('active','revoked')),
  created_at timestamptz not null default now()
);

insert into private.platform_founders(auth_user_id, app_user_id)
values ('0f010e28-cfeb-4bef-845c-fc548dc07167', '03457799-8fc5-43f5-af03-1d357a38c5ae')
on conflict (auth_user_id) do nothing;

create table if not exists private.school_provisioning_requests (
  request_id uuid primary key,
  actor_auth_user_id uuid not null references auth.users(id) on delete restrict,
  result jsonb,
  created_at timestamptz not null default now()
);

revoke all on table private.platform_founders from public, anon, authenticated;
revoke all on table private.school_provisioning_requests from public, anon, authenticated;
grant usage on schema private to service_role;

-- An empty education-level array means the school has not completed setup yet.
alter table public.schools alter column education_levels set default '{}'::text[];
alter table public.schools drop constraint if exists schools_education_levels_check;
alter table public.schools
  add constraint schools_education_levels_check
  check (
    cardinality(education_levels) between 0 and 6
    and education_levels <@ array[
      'early_childhood','primary','secondary','college','technical_vocational','other'
    ]::text[]
  );

create or replace function private.complete_school_onboarding_v2_founder(
  p_school_name text,
  p_school_type text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $fn$
declare
  actor_id uuid := auth.uid();
  app_user_id uuid;
  new_school_id uuid;
  assigned_school_number text;
  base_slug text;
  final_slug text;
  suffix integer := 1;
begin
  if actor_id is null then
    raise exception 'Authentication is required';
  end if;

  select id into app_user_id
  from public.users
  where auth_user_id = actor_id and status = 'active';

  if app_user_id is null then
    raise exception 'The Founder application profile is not active';
  end if;

  if nullif(btrim(p_school_name), '') is null or length(btrim(p_school_name)) > 160 then
    raise exception 'Enter a valid school name';
  end if;

  if p_school_type is null or p_school_type not in (
    'government','private','faith_based','community','international','other'
  ) then
    raise exception 'Select a valid school type';
  end if;

  base_slug := trim(both '-' from left(
    regexp_replace(lower(btrim(p_school_name)), '[^a-z0-9]+', '-', 'g'), 58
  ));
  if length(base_slug) < 2 then
    raise exception 'Please use a longer school name';
  end if;

  final_slug := base_slug;
  while exists(select 1 from public.schools where slug = final_slug) loop
    final_slug := left(base_slug, 54) || '-' || suffix::text;
    suffix := suffix + 1;
  end loop;

  insert into public.schools (
    name, slug, country_code, timezone, status, school_type, education_levels
  ) values (
    btrim(p_school_name), final_slug, 'MW', 'Africa/Blantyre',
    'provisioning', p_school_type, '{}'::text[]
  )
  returning id, school_number into new_school_id, assigned_school_number;

  -- Founder retains temporary school ownership until an administrator accepts handover.
  insert into public.school_memberships(school_id, user_id, role, status)
  values (new_school_id, app_user_id, 'school_owner', 'active');

  insert into public.audit_events(school_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    new_school_id, app_user_id, 'school.created', 'school', new_school_id,
    jsonb_build_object(
      'school_number', assigned_school_number,
      'school_type', p_school_type,
      'education_levels_configured', false,
      'created_by', 'platform_founder'
    )
  );

  return jsonb_build_object(
    'school_id', new_school_id,
    'school_number', assigned_school_number,
    'school_name', btrim(p_school_name),
    'status', 'provisioning',
    'setup_required', true
  );
end;
$fn$;

revoke all on function private.complete_school_onboarding_v2_founder(text,text)
  from public, anon, authenticated;
grant execute on function private.complete_school_onboarding_v2_founder(text,text)
  to service_role;

create or replace function private.complete_school_onboarding_as_founder(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_school_name text,
  p_school_type text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $wrapper$
declare
  founder_app_user_id uuid;
  prior_actor uuid;
  prior_result jsonb;
  created_result jsonb;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then
    raise exception 'This operation is available only through the trusted server';
  end if;
  if p_actor_auth_user_id is null or p_request_id is null then
    raise exception 'A verified Founder identity and request identifier are required';
  end if;

  select pf.app_user_id into founder_app_user_id
  from private.platform_founders pf
  join auth.users au on au.id = pf.auth_user_id
  join public.users u on u.id = pf.app_user_id
    and u.auth_user_id = au.id
    and u.status = 'active'
  where pf.auth_user_id = p_actor_auth_user_id
    and pf.status = 'active'
    and au.email_confirmed_at is not null;

  if founder_app_user_id is null then
    raise exception 'Founder authorization required';
  end if;

  insert into private.school_provisioning_requests(request_id, actor_auth_user_id)
  values (p_request_id, p_actor_auth_user_id)
  on conflict (request_id) do nothing;

  if not found then
    select actor_auth_user_id, result
    into prior_actor, prior_result
    from private.school_provisioning_requests
    where request_id = p_request_id
    for update;

    if prior_actor is distinct from p_actor_auth_user_id then
      raise exception 'Request identifier is already assigned to another actor';
    end if;
    if prior_result is not null then
      return prior_result;
    end if;
    raise exception 'The provisioning request is already being processed';
  end if;

  perform set_config('request.jwt.claim.sub', p_actor_auth_user_id::text, true);
  created_result := private.complete_school_onboarding_v2_founder(p_school_name, p_school_type);

  update private.school_provisioning_requests
  set result = created_result
  where request_id = p_request_id;

  return created_result;
end;
$wrapper$;

revoke all on function private.complete_school_onboarding_as_founder(uuid,uuid,text,text)
  from public, anon, authenticated;
grant execute on function private.complete_school_onboarding_as_founder(uuid,uuid,text,text)
  to service_role;

-- PostgREST exposes public schema functions; this wrapper is callable only by service_role.
create or replace function public.complete_school_onboarding_as_founder(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_school_name text,
  p_school_type text
)
returns jsonb
language sql
security invoker
set search_path = public, private, pg_temp
as $public_wrapper$
  select private.complete_school_onboarding_as_founder(
    p_actor_auth_user_id, p_request_id, p_school_name, p_school_type
  );
$public_wrapper$;

revoke all on function public.complete_school_onboarding_as_founder(uuid,uuid,text,text)
  from public, anon, authenticated;
grant execute on function public.complete_school_onboarding_as_founder(uuid,uuid,text,text)
  to service_role;

notify pgrst, 'reload schema';
