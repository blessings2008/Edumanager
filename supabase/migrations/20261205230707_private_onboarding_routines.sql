-- Keep privileged onboarding routines outside the exposed public API schema.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

alter function public.ensure_current_user_profile() set schema private;
alter function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) set schema private;
alter function public.complete_school_onboarding(text,text,date,date,text) set schema private;

revoke all on function private.ensure_current_user_profile() from public, anon;
grant execute on function private.ensure_current_user_profile() to authenticated;

revoke all on function private.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) from public, anon;
grant execute on function private.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) to authenticated;

revoke all on function private.complete_school_onboarding(text,text,date,date,text) from public, anon;
grant execute on function private.complete_school_onboarding(text,text,date,date,text) to authenticated;

create function public.ensure_current_user_profile()
returns uuid
language sql
security invoker
set search_path = public, private, pg_temp
as $$
  select private.ensure_current_user_profile();
$$;
revoke all on function public.ensure_current_user_profile() from public, anon;
grant execute on function public.ensure_current_user_profile() to authenticated;

create function public.complete_school_onboarding_v2(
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
language sql
security invoker
set search_path = public, private, pg_temp
as $$
  select private.complete_school_onboarding_v2(
    p_school_name,p_school_type,p_education_levels,p_registration_number,p_school_phone,
    p_school_email,p_website,p_district,p_physical_address,p_academic_year_name,
    p_year_starts_on,p_year_ends_on,p_initial_class_name,p_initial_class_level
  );
$$;
revoke all on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) from public, anon;
grant execute on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) to authenticated;

create function public.complete_school_onboarding(
  p_school_name text,
  p_academic_year_name text,
  p_year_starts_on date,
  p_year_ends_on date,
  p_initial_class_name text
)
returns uuid
language sql
security invoker
set search_path = public, private, pg_temp
as $$
  select private.complete_school_onboarding(
    p_school_name,p_academic_year_name,p_year_starts_on,p_year_ends_on,p_initial_class_name
  );
$$;
revoke all on function public.complete_school_onboarding(text,text,date,date,text) from public, anon;
grant execute on function public.complete_school_onboarding(text,text,date,date,text) to authenticated;

create or replace function private.complete_school_onboarding_v2(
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

  select id into app_user_id from public.users
  where auth_user_id = actor_id and status = 'active';
  if app_user_id is null then raise exception 'Complete your verified EduManager account setup before registering a school'; end if;

  if exists (select 1 from public.school_memberships where user_id = app_user_id and status in ('active','invited')) then
    raise exception 'This account already has a school membership or pending invitation';
  end if;

  if nullif(btrim(p_school_name),'') is null or nullif(btrim(p_academic_year_name),'') is null
     or nullif(btrim(p_initial_class_name),'') is null then
    raise exception 'School name, academic year and first class are required';
  end if;
  if p_school_type is null or p_school_type not in ('government','private','faith_based','community','international','other') then
    raise exception 'Select a valid school type';
  end if;
  if p_education_levels is null or cardinality(p_education_levels) < 1 or cardinality(p_education_levels) > 6
     or not (p_education_levels <@ array['early_childhood','primary','secondary','college','technical_vocational','other']::text[]) then
    raise exception 'Select at least one valid education level';
  end if;
  if p_year_starts_on is null or p_year_ends_on is null or p_year_ends_on < p_year_starts_on then
    raise exception 'Enter a valid academic year date range';
  end if;
  if p_initial_class_level is null or p_initial_class_level not in ('early_childhood','primary','secondary') then
    raise exception 'Select the first class education stage';
  end if;
  if not (p_initial_class_level = any(p_education_levels)) then
    raise exception 'The first class stage must be one of the education levels offered by the school';
  end if;
  if normalized_email is not null and normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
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
    name,slug,country_code,timezone,status,school_type,education_levels,
    registration_number,phone,email,website,district,physical_address
  )
  values(
    btrim(p_school_name),final_slug,'MW','Africa/Blantyre','active',p_school_type,p_education_levels,
    nullif(btrim(p_registration_number),''),nullif(btrim(p_school_phone),''),normalized_email,
    nullif(btrim(p_website),''),nullif(btrim(p_district),''),nullif(btrim(p_physical_address),'')
  )
  returning id,school_number into new_school_id,assigned_school_number;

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

  return jsonb_build_object('school_id',new_school_id,'school_number',assigned_school_number,'school_name',btrim(p_school_name));
end;
$$;
revoke all on function private.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) from public, anon;
grant execute on function private.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) to authenticated;
