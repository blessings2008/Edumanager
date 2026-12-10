-- Public School IDs are separate from the sequential internal school number.
-- Student IDs retain the established stage/school/student format, e.g. P/001/001.

alter table public.schools
  add column if not exists school_id_number text;

do $$
declare
  school_row record;
  candidate text;
begin
  for school_row in
    select id from public.schools where school_id_number is null order by created_at, id
  loop
    loop
      candidate := 'SCH-' || private.random_numeric_code(8);
      exit when not exists (select 1 from public.schools where school_id_number = candidate);
    end loop;
    update public.schools set school_id_number = candidate where id = school_row.id;
  end loop;
end;
$$;

alter table public.schools
  alter column school_id_number set not null;

create unique index if not exists schools_school_id_number_unique
  on public.schools (school_id_number);

-- School numbers are assigned in a simple sequential order (001, 002, ...).
create sequence if not exists public.school_number_seq as bigint start with 1;

-- The permanent-number guard normally forbids edits; this controlled migration
-- deliberately reissues the internal school sequence before restoring that guard.
alter table public.schools disable trigger schools_prevent_school_number_change;

with ranked_schools as (
  select id, row_number() over (order by created_at, id) as seq
  from public.schools
)
update public.schools s
set school_number = lpad(r.seq::text, 3, '0')
from ranked_schools r
where r.id = s.id;

alter table public.schools enable trigger schools_prevent_school_number_change;

select setval(
  'public.school_number_seq',
  greatest(coalesce((select max(school_number::bigint) from public.schools), 0), 1),
  coalesce((select max(school_number::bigint) from public.schools), 0) > 0
);

create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $function$
begin
  if new.school_number is null or btrim(new.school_number) = '' then
    new.school_number := lpad(nextval('public.school_number_seq')::text, 3, '0');
  end if;
  if new.school_id_number is null or btrim(new.school_id_number) = '' then
    loop
      new.school_id_number := 'SCH-' || private.random_numeric_code(8);
      exit when not exists (select 1 from public.schools s where s.school_id_number = new.school_id_number);
    end loop;
  end if;
  return new;
end;
$function$;
revoke all on function public.assign_school_number() from public, anon, authenticated, service_role;

-- Restore the established per-school, per-stage student sequence.
-- IDs remain short and memorable: P/001/001, E/002/001, S/003/001.
drop trigger if exists students_prevent_final_id_change on public.students;

with ranked_students as (
  select st.id, st.original_stage_code, sc.school_number,
    row_number() over (
      partition by st.school_id, st.original_stage_code
      order by st.created_at, st.id
    ) as stage_number
  from public.students st
  join public.schools sc on sc.id = st.school_id
)
update public.students st
set student_id_number = ranked.original_stage_code || '/' || ranked.school_number || '/' || lpad(ranked.stage_number::text, 3, '0')
from ranked_students ranked
where ranked.id = st.id;

create trigger students_prevent_final_id_change
before update of student_id_number, original_stage_code on public.students
for each row execute function public.prevent_final_student_id_change();

insert into public.student_stage_counters(school_id, stage_code, last_value)
select school_id, original_stage_code, count(*)::bigint
from public.students
group by school_id, original_stage_code
on conflict (school_id, stage_code) do update
set last_value = excluded.last_value;

create or replace function public.set_student_original_stage_from_first_class()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $function$
declare
  class_label text;
  detected_stage text;
  student_row public.students%rowtype;
  school_code text;
  next_stage_number bigint;
begin
  if (select count(*) from public.class_enrolments ce where ce.student_id = new.student_id) <> 1 then
    return new;
  end if;

  select lower(coalesce(sc.level_code, '') || ' ' || sc.name)
    into class_label
  from public.school_classes sc
  where sc.id = new.class_id and sc.school_id = new.school_id;

  detected_stage := case
    when class_label ~ '(nursery|kindergarten|pre.?school|early.?child|ecd|reception)' then 'E'
    when class_label ~ '(secondary|high.?school|form[[:space:]]*[1-6]|senior)' then 'S'
    else 'P'
  end;

  select * into student_row
  from public.students
  where id = new.student_id and school_id = new.school_id
  for update;

  if student_row.id is null or student_row.student_id_number not like 'TMP-%' then
    return new;
  end if;

  select school_number into school_code from public.schools where id = new.school_id;

  insert into public.student_stage_counters(school_id, stage_code, last_value)
  values (new.school_id, detected_stage, 1)
  on conflict (school_id, stage_code) do update
    set last_value = public.student_stage_counters.last_value + 1
  returning last_value into next_stage_number;

  update public.students
  set original_stage_code = detected_stage,
      student_id_number = detected_stage || '/' || school_code || '/' || lpad(next_stage_number::text, 3, '0')
  where id = new.student_id;

  return new;
end;
$function$;
revoke all on function public.set_student_original_stage_from_first_class() from public, anon, authenticated, service_role;

-- Do not expose the internal school number through the school settings RPC.
drop function if exists public.get_school_settings(uuid);
create function public.get_school_settings(p_school_id uuid)
returns table (
  school_id uuid,
  school_id_number text,
  school_name text,
  school_slug text,
  school_type text,
  education_levels text[],
  registration_number text,
  phone text,
  email text,
  website text,
  district text,
  physical_address text,
  country_code text,
  timezone text,
  currency_code text,
  school_status text,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id, 'school:manage') then
    raise exception 'Only the school owner can view school-wide settings';
  end if;

  return query
  select s.id, s.school_id_number, s.name, s.slug, s.school_type, s.education_levels,
    s.registration_number, s.phone, s.email, s.website, s.district, s.physical_address,
    s.country_code::text, s.timezone, s.currency_code::text, s.status, s.updated_at
  from public.schools s
  where s.id = p_school_id and s.status = 'active';

  if not found then raise exception 'Active school not found'; end if;
end;
$function$;
revoke all on function public.get_school_settings(uuid) from public, anon;
grant execute on function public.get_school_settings(uuid) to authenticated;

-- School onboarding returns the public School ID, never the internal school number.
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
  assigned_school_id_number text;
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

  if not (p_initial_class_level = any(p_education_levels)) then
    raise exception 'The first class must belong to an education level offered by the school';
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
  returning id, school_id_number into new_school_id, assigned_school_id_number;

  insert into public.school_memberships(school_id,user_id,role,status)
  values(new_school_id,app_user_id,'school_owner','active');

  insert into public.academic_years(school_id,name,starts_on,ends_on,status)
  values(new_school_id,btrim(p_academic_year_name),p_year_starts_on,p_year_ends_on,'active')
  returning id into new_year_id;

  insert into public.school_classes(school_id,academic_year_id,name,level_code,status)
  values(new_school_id,new_year_id,btrim(p_initial_class_name),p_initial_class_level,'active');

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(new_school_id,app_user_id,'school.onboarding.completed','school',new_school_id,
    jsonb_build_object('school_type',p_school_type,'education_levels',p_education_levels));

  return jsonb_build_object(
    'school_id', new_school_id,
    'school_id_number', assigned_school_id_number,
    'school_name', btrim(p_school_name)
  );
end;
$$;

revoke all on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) from public, anon;
grant execute on function public.complete_school_onboarding_v2(text,text,text[],text,text,text,text,text,text,text,date,date,text,text) to authenticated;

-- Invitation lookup must not return the internal school number either.
drop function if exists public.list_my_school_invitations();
drop function if exists private.list_my_school_invitations();
create function private.list_my_school_invitations()
returns table(id uuid, school_id uuid, school_name text, school_id_number text, email text, role text, status text, expires_at timestamptz, created_at timestamptz)
language sql stable security definer
set search_path = public, auth, pg_temp
as $$
  select i.id, i.school_id, s.name, s.school_id_number, i.email, i.role,
    case when i.expires_at <= now() and i.status = 'pending' then 'expired' else i.status end,
    i.expires_at, i.created_at
  from public.school_invitations i
  join public.schools s on s.id = i.school_id
  join auth.users au on lower(au.email) = i.email
  where au.id = auth.uid() and i.status in ('pending','accepted','declined')
  order by i.created_at desc
  limit 100;
$$;
create function public.list_my_school_invitations()
returns table(id uuid, school_id uuid, school_name text, school_id_number text, email text, role text, status text, expires_at timestamptz, created_at timestamptz)
language sql stable security invoker
set search_path = public, private, pg_temp
as $$ select * from private.list_my_school_invitations(); $$;

revoke all on function private.list_my_school_invitations() from public, anon;
revoke all on function public.list_my_school_invitations() from public, anon;
grant execute on function private.list_my_school_invitations() to authenticated;
grant execute on function public.list_my_school_invitations() to authenticated;


-- Remove legacy internal school numbers from historical onboarding audit payloads.
update public.audit_events
set metadata = metadata - 'school_number'
where metadata ? 'school_number';
