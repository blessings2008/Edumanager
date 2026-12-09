-- Generate immutable, random, school-scoped employee numbers in the database.
-- Numeric code generation uses pgcrypto random bytes; uniqueness is enforced by
-- the existing school-scoped unique index and collision retries.

create or replace function private.random_numeric_code(p_digits integer default 8)
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions, private, pg_temp
as $function$
declare
  digits text;
begin
  if p_digits < 4 or p_digits > 18 then
    raise exception 'Random numeric code length must be between 4 and 18 digits';
  end if;
  loop
    digits := regexp_replace(replace(gen_random_uuid()::text, '-', ''), '[^0-9]', '', 'g');
    if length(digits) >= p_digits then
      return substr(digits, 1, p_digits);
    end if;
  end loop;
end;
$function$;
revoke all on function private.random_numeric_code(integer) from public, anon, authenticated, service_role;

-- Preserve existing employee numbers and backfill missing profiles with random codes.
do $$
declare
  profile_row record;
  generated_number text;
begin
  for profile_row in
    select id, school_id
    from public.school_staff_profiles
    where employee_number is null or btrim(employee_number) = ''
    order by created_at, id
  loop
    loop
      generated_number := 'EMP-' || private.random_numeric_code(8);
      exit when not exists (
        select 1 from public.school_staff_profiles p
        where p.school_id = profile_row.school_id
          and upper(p.employee_number) = upper(generated_number)
      );
    end loop;

    update public.school_staff_profiles
    set employee_number = generated_number
    where id = profile_row.id;
  end loop;
end;
$$;

-- Replace the old RPC signature so clients cannot submit or change employee numbers.
drop function if exists public.save_school_staff_profile(uuid,uuid,text,text,text,text,text,date,date);

create function public.save_school_staff_profile(
  p_school_id uuid,
  p_membership_id uuid,
  p_job_title text,
  p_department text,
  p_employment_type text,
  p_employment_status text,
  p_start_date date,
  p_end_date date
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  profile_id uuid;
  current_employee_number text;
  generated_employee_number text;
  clean_job_title text:=nullif(btrim(coalesce(p_job_title,'')),'');
  clean_department text:=nullif(btrim(coalesce(p_department,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage staff profiles';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.id=p_membership_id and m.school_id=p_school_id
      and m.status in ('active','suspended') and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
  ) then raise exception 'Select an active teacher or staff membership in this school'; end if;
  if clean_job_title is not null and length(clean_job_title)>100 then
    raise exception 'Job title cannot exceed 100 characters';
  end if;
  if clean_department is not null and length(clean_department)>100 then
    raise exception 'Department cannot exceed 100 characters';
  end if;
  if p_employment_type is null or p_employment_type not in ('full_time','part_time','contract','volunteer') then
    raise exception 'Select a valid employment type';
  end if;
  if p_employment_status is null or p_employment_status not in ('active','on_leave','ended') then
    raise exception 'Select a valid employment status';
  end if;
  if p_start_date is not null and p_end_date is not null and p_end_date<p_start_date then
    raise exception 'Employment end date cannot be before the start date';
  end if;
  if p_employment_status='ended' and p_end_date is null then
    raise exception 'An end date is required when employment has ended';
  end if;

  select p.id,p.employee_number into profile_id,current_employee_number
  from public.school_staff_profiles p
  where p.school_id=p_school_id and p.membership_id=p_membership_id
  for update;

  if current_employee_number is null or btrim(current_employee_number)='' then
    loop
      generated_employee_number := 'EMP-' || private.random_numeric_code(8);
      exit when not exists (
        select 1 from public.school_staff_profiles p
        where p.school_id=p_school_id and upper(p.employee_number)=upper(generated_employee_number)
      );
    end loop;
  else
    generated_employee_number := current_employee_number;
  end if;

  insert into public.school_staff_profiles(
    school_id,membership_id,employee_number,job_title,department,employment_type,
    employment_status,start_date,end_date,created_by,updated_by
  ) values (
    p_school_id,p_membership_id,generated_employee_number,clean_job_title,clean_department,
    p_employment_type,p_employment_status,p_start_date,p_end_date,actor_id,actor_id
  )
  on conflict (school_id,membership_id) do update set
    employee_number=coalesce(nullif(public.school_staff_profiles.employee_number,''),excluded.employee_number),
    job_title=excluded.job_title,department=excluded.department,
    employment_type=excluded.employment_type,employment_status=excluded.employment_status,
    start_date=excluded.start_date,end_date=excluded.end_date,updated_by=actor_id
  returning id into profile_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.profile.updated','school_staff_profile',profile_id,
    jsonb_build_object('membership_id',p_membership_id,'employment_status',p_employment_status));
  return profile_id;
exception
  when unique_violation then raise exception 'Employee number generation encountered a duplicate. Please retry.';
end;
$function$;

revoke all on function public.save_school_staff_profile(uuid,uuid,text,text,text,text,date,date) from public,anon;
grant execute on function public.save_school_staff_profile(uuid,uuid,text,text,text,text,date,date) to authenticated;
