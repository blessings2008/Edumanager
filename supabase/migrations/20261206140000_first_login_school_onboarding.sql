-- First-login account provisioning and complete school onboarding.
-- Only verified invited Auth users may receive an internal EduManager profile.

create or replace function public.ensure_current_user_profile()
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  auth_email text;
  verified_at timestamptz;
  invited_at_value timestamptz;
  metadata jsonb;
  app_user_id uuid;
  linked_auth_user_id uuid;
  app_user_status text;
  resolved_name text;
begin
  if actor_id is null then
    raise exception 'Authentication is required';
  end if;

  select lower(btrim(u.email)), u.email_confirmed_at, u.invited_at, u.raw_user_meta_data
    into auth_email, verified_at, invited_at_value, metadata
  from auth.users u
  where u.id = actor_id;

  if auth_email is null then
    raise exception 'The authenticated account could not be found';
  end if;
  if verified_at is null then
    raise exception 'Verify your email address before continuing';
  end if;

  select u.id, u.auth_user_id, u.status
    into app_user_id, linked_auth_user_id, app_user_status
  from public.users u
  where lower(u.email) = auth_email
  for update;

  if app_user_id is not null then
    if linked_auth_user_id is not null and linked_auth_user_id <> actor_id then
      raise exception 'This email is already linked to another EduManager account';
    end if;
    if app_user_status <> 'active' then
      raise exception 'This EduManager account is not active';
    end if;

    update public.users
    set auth_user_id = actor_id,
        email_verified_at = coalesce(email_verified_at, verified_at)
    where id = app_user_id;

    return app_user_id;
  end if;

  if invited_at_value is null then
    raise exception 'EduManager access is invitation-only. Ask an administrator to invite your email address.';
  end if;

  resolved_name := coalesce(
    nullif(btrim(metadata ->> 'full_name'), ''),
    nullif(btrim(metadata ->> 'name'), ''),
    nullif(btrim(metadata ->> 'display_name'), ''),
    split_part(auth_email, '@', 1)
  );

  insert into public.users(email, full_name, status, email_verified_at, auth_user_id)
  values(auth_email, resolved_name, 'active', verified_at, actor_id)
  returning id into app_user_id;

  return app_user_id;
end;
$$;

revoke all on function public.ensure_current_user_profile() from public, anon;
grant execute on function public.ensure_current_user_profile() to authenticated;

alter table public.schools
  add column if not exists school_type text not null default 'other',
  add column if not exists education_levels text[] not null default array['primary']::text[],
  add column if not exists registration_number text,
  add column if not exists phone text,
  add column if not exists email text,
  add column if not exists website text,
  add column if not exists district text,
  add column if not exists physical_address text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'schools_school_type_check') then
    alter table public.schools add constraint schools_school_type_check
      check (school_type in ('government','private','faith_based','community','international','other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'schools_education_levels_check') then
    alter table public.schools add constraint schools_education_levels_check
      check (
        cardinality(education_levels) between 1 and 6
        and education_levels <@ array['early_childhood','primary','secondary','college','technical_vocational','other']::text[]
      );
  end if;
end $$;

create or replace function public.complete_school_onboarding_v2(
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
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  app_user_id uuid;
  new_school_id uuid;
  new_year_id uuid;
  base_slug text;
  final_slug text;
  suffix integer := 1;
  assigned_school_number text;
  normalized_email text := nullif(lower(btrim(p_school_email)), '');
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;

  select id into app_user_id
  from public.users
  where auth_user_id = actor_id and status = 'active';

  if app_user_id is null then raise exception 'Complete your verified EduManager account setup before registering a school'; end if;

  if exists (
    select 1 from public.school_memberships
    where user_id = app_user_id and status in ('active','invited')
  ) then
    raise exception 'This account already has a school membership or pending invitation';
  end if;

  if nullif(btrim(p_school_name),'') is null
     or nullif(btrim(p_academic_year_name),'') is null
     or nullif(btrim(p_initial_class_name),'') is null then
    raise exception 'School name, academic year and first class are required';
  end if;

  if p_school_type not in ('government','private','faith_based','community','international','other') then
    raise exception 'Select a valid school type';
  end if;

  if p_education_levels is null
     or cardinality(p_education_levels) < 1
     or cardinality(p_education_levels) > 6
     or not (p_education_levels <@ array['early_childhood','primary','secondary','college','technical_vocational','other']::text[]) then
    raise exception 'Select at least one valid education level';
  end if;

  if p_year_starts_on is null or p_year_ends_on is null or p_year_ends_on < p_year_starts_on then
    raise exception 'Enter a valid academic year date range';
  end if;

  if p_initial_class_level not in ('early_childhood','primary','secondary') then
    raise exception 'Select the first class education stage';
  end if;

  if normalized_email is not null and normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid school email address';
  end if;

  if nullif(btrim(p_website),'') is not null and btrim(p_website) !~* '^https?://' then
    raise exception 'School website must start with https:// or http://';
  end if;

  base_slug := trim(both '-' from left(regexp_replace(lower(btrim(p_school_name)),'[^a-z0-9]+','-','g'),58));
  if length(base_slug) < 2 then raise exception 'Please use a longer school name'; end if;
  final_slug := base_slug;
  while exists(select 1 from public.schools where slug = final_slug) loop
    final_slug := left(base_slug,54) || '-' || suffix::text;
    suffix := suffix + 1;
  end loop;

  insert into public.schools(
    name, slug, country_code, timezone, status, school_type, education_levels,
    registration_number, phone, email, website, district, physical_address
  )
  values(
    btrim(p_school_name), final_slug, 'MW', 'Africa/Blantyre', 'active', p_school_type, p_education_levels,
    nullif(btrim(p_registration_number),''), nullif(btrim(p_school_phone),''), normalized_email,
    nullif(btrim(p_website),''), nullif(btrim(p_district),''), nullif(btrim(p_physical_address),'')
  )
  returning id, school_number into new_school_id, assigned_school_number;

  insert into public.school_memberships(school_id,user_id,role,status)
  values(new_school_id,app_user_id,'school_owner','active');

  insert into public.academic_years(school_id,name,starts_on,ends_on,status)
  values(new_school_id,btrim(p_academic_year_name),p_year_starts_on,p_year_ends_on,'active')
  returning id into new_year_id;

  insert into public.school_classes(school_id,academic_year_id,name,level_code,status)
  values(new_school_id,new_year_id,btrim(p_initial_class_name),p_initial_class_level,'active');

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(new_school_id,app_user_id,'school.onboarding.completed','school',new_school_id,
    jsonb_build_object('school_number',assigned_school_number,'school_type',p_school_type,'education_levels',p_education_levels));

  return jsonb_build_object(
    'school_id',new_school_id,
    'school_number',assigned_school_number,
    'school_name',btrim(p_school_name)
  );
end;
$$;

revoke all on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) from public, anon;
grant execute on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) to authenticated;
