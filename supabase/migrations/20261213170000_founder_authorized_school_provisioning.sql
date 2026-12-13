-- Founder-only school provisioning through the server-side API.
-- The allowlist is keyed to the verified Supabase Auth UUID, never user metadata.
create table if not exists private.platform_founders (
  auth_user_id uuid primary key references auth.users(id) on delete restrict,
  app_user_id uuid not null unique references public.users(id) on delete restrict,
  status text not null default 'active' check (status in ('active','revoked')),
  created_at timestamptz not null default now()
);

insert into private.platform_founders(auth_user_id, app_user_id)
values ('0f010e28-cfeb-4bef-845c-fc548dc07167', '03457799-8fc5-43f5-af03-1d357a38c5ae')
on conflict (auth_user_id) do update
set app_user_id = excluded.app_user_id, status = 'active';

create table if not exists private.school_provisioning_requests (
  request_id uuid primary key,
  actor_auth_user_id uuid not null references auth.users(id) on delete restrict,
  result jsonb,
  created_at timestamptz not null default now()
);

revoke all on table private.platform_founders from public, anon, authenticated;
revoke all on table private.school_provisioning_requests from public, anon, authenticated;
grant usage on schema private to service_role;

create or replace function private.complete_school_onboarding_as_founder(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_school_name text,
  p_school_type text,
  p_education_levels text[],
  p_registration_number text,
  p_school_phone text,
  p_school_email text,
  p_website text,
  p_district text,
  p_physical_address text,
  p_academic_year_name text,
  p_year_starts_on date,
  p_year_ends_on date,
  p_initial_class_name text,
  p_initial_class_level text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $$
declare
  founder_app_user_id uuid;
  prior_actor uuid;
  prior_result jsonb;
  created_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'This operation is available only through the trusted server';
  end if;
  if p_actor_auth_user_id is null or p_request_id is null then
    raise exception 'A verified Founder identity and request identifier are required';
  end if;

  select pf.app_user_id into founder_app_user_id
  from private.platform_founders pf
  join auth.users au on au.id = pf.auth_user_id
  join public.users u on u.id = pf.app_user_id and u.auth_user_id = au.id and u.status = 'active'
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
    select actor_auth_user_id, result into prior_actor, prior_result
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

  -- The existing, audited onboarding routine reads auth.uid(). Set the verified
  -- Founder subject transaction-locally, then invoke it within this transaction.
  perform set_config('request.jwt.claim.sub', p_actor_auth_user_id::text, true);
  created_result := private.complete_school_onboarding_v2(
    p_school_name, p_school_type, p_education_levels, p_registration_number,
    p_school_phone, p_school_email, p_website, p_district, p_physical_address,
    p_academic_year_name, p_year_starts_on, p_year_ends_on,
    p_initial_class_name, p_initial_class_level
  );

  update private.school_provisioning_requests
  set result = created_result
  where request_id = p_request_id;

  return created_result;
end;
$$;

revoke all on function private.complete_school_onboarding_as_founder(
  uuid,uuid,text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) from public, anon, authenticated;
grant execute on function private.complete_school_onboarding_as_founder(
  uuid,uuid,text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) to service_role;
