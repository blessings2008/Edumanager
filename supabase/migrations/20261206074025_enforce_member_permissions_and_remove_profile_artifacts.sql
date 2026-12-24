-- Finish removing the retired access-profile model and enforce member-level permissions end to end.

-- The profile table was removed in the previous migration, but its nullable foreign-key
-- column and supporting index remained on school_memberships.
drop index if exists public.school_memberships_access_profile_idx;
alter table public.school_memberships
  drop column if exists access_profile_id;

-- Student registration must follow the effective permission set, not a hard-coded role list.
-- This allows an owner to grant students:write to a school_staff member while still
-- denying registration to members whose individual override removes that permission.
create or replace function public.register_student_role_legacy(
  p_school_id uuid,
  p_first_name text,
  p_last_name text,
  p_other_names text,
  p_date_of_birth date,
  p_admission_date date,
  p_sex text,
  p_nationality text,
  p_district text,
  p_traditional_authority text,
  p_village text,
  p_residential_address text,
  p_student_phone text,
  p_student_email text,
  p_previous_school text,
  p_guardian_1_name text,
  p_guardian_1_relationship text,
  p_guardian_1_phone text,
  p_guardian_1_email text,
  p_guardian_2_name text,
  p_guardian_2_relationship text,
  p_guardian_2_phone text,
  p_guardian_2_email text,
  p_class_id uuid,
  p_academic_year_id uuid
)
returns public.students
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  actor_id uuid;
  new_student public.students;
  guardian_id uuid;
begin
  actor_id := auth.uid();
  if actor_id is null or not private.has_school_permission(p_school_id, 'students:write') then
    raise exception 'You do not have permission to register students';
  end if;

  if nullif(btrim(p_first_name), '') is null or nullif(btrim(p_last_name), '') is null then
    raise exception 'Student first name and last name are required';
  end if;

  if (p_class_id is null) <> (p_academic_year_id is null) then
    raise exception 'Select both an academic year and a class, or leave both unassigned';
  end if;

  insert into public.students (
    school_id, first_name, last_name, other_names, date_of_birth, admission_date,
    sex, nationality, district, traditional_authority, village, residential_address,
    student_phone, student_email, previous_school, status
  ) values (
    p_school_id, btrim(p_first_name), btrim(p_last_name), nullif(btrim(p_other_names), ''),
    p_date_of_birth, coalesce(p_admission_date, current_date),
    nullif(btrim(p_sex), ''), nullif(btrim(p_nationality), ''), nullif(btrim(p_district), ''),
    nullif(btrim(p_traditional_authority), ''), nullif(btrim(p_village), ''),
    nullif(btrim(p_residential_address), ''), nullif(btrim(p_student_phone), ''),
    nullif(btrim(p_student_email), ''), nullif(btrim(p_previous_school), ''), 'active'
  ) returning * into new_student;

  if nullif(btrim(p_guardian_1_name), '') is not null then
    insert into public.guardians (school_id, full_name, phone, email)
    values (p_school_id, btrim(p_guardian_1_name), nullif(btrim(p_guardian_1_phone), ''), nullif(btrim(p_guardian_1_email), ''))
    returning id into guardian_id;
    insert into public.student_guardians (school_id, student_id, guardian_id, relationship, is_primary, can_receive_sms)
    values (p_school_id, new_student.id, guardian_id, coalesce(nullif(btrim(p_guardian_1_relationship), ''), 'Parent/Guardian'), true, true);
  end if;

  if nullif(btrim(p_guardian_2_name), '') is not null then
    insert into public.guardians (school_id, full_name, phone, email)
    values (p_school_id, btrim(p_guardian_2_name), nullif(btrim(p_guardian_2_phone), ''), nullif(btrim(p_guardian_2_email), ''))
    returning id into guardian_id;
    insert into public.student_guardians (school_id, student_id, guardian_id, relationship, is_primary, can_receive_sms)
    values (p_school_id, new_student.id, guardian_id, coalesce(nullif(btrim(p_guardian_2_relationship), ''), 'Emergency contact'), false, true);
  end if;

  if p_class_id is not null then
    if not exists (
      select 1 from public.school_classes c
      where c.id = p_class_id and c.school_id = p_school_id
        and c.academic_year_id = p_academic_year_id and c.status = 'active'
    ) then
      raise exception 'The selected class does not belong to that active academic year';
    end if;
    insert into public.class_enrolments (school_id, student_id, class_id, academic_year_id, start_date, status)
    values (p_school_id, new_student.id, p_class_id, p_academic_year_id, new_student.admission_date, 'active');
  end if;

  return new_student;
end;
$function$;
