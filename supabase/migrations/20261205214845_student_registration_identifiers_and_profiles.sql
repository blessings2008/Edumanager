-- Student registration: stable school-scoped identifiers, fuller profiles and atomic guardian/class setup.
alter table public.students
  add column student_id_number text,
  add column sex text,
  add column nationality text,
  add column district text,
  add column traditional_authority text,
  add column village text,
  add column residential_address text,
  add column student_phone text,
  add column student_email text,
  add column previous_school text;

with ranked as (
  select id, school_id, row_number() over (partition by school_id order by created_at, id) as seq
  from public.students
)
update public.students s
set student_id_number = 'STU-' || lpad(ranked.seq::text, 6, '0')
from ranked
where ranked.id = s.id;

alter table public.students
  alter column student_id_number set not null,
  add constraint students_sex_check check (sex is null or sex in ('Female','Male','Prefer not to say')),
  add constraint students_school_student_id_unique unique (school_id, student_id_number);

create table public.student_number_counters (
  school_id uuid primary key references public.schools(id) on delete cascade,
  last_value bigint not null check (last_value > 0)
);

insert into public.student_number_counters (school_id, last_value)
select school_id, count(*) from public.students group by school_id
on conflict (school_id) do update set last_value = greatest(public.student_number_counters.last_value, excluded.last_value);

revoke all on public.student_number_counters from public, anon, authenticated, service_role;

create or replace function public.assign_student_identifiers()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_number bigint;
  candidate_admission text;
begin
  insert into public.student_number_counters (school_id, last_value)
  values (new.school_id, 1)
  on conflict (school_id) do update
    set last_value = public.student_number_counters.last_value + 1
  returning last_value into next_number;

  new.student_id_number := 'STU-' || lpad(next_number::text, 6, '0');
  candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_number::text, 6, '0');

  while exists (
    select 1 from public.students s
    where s.school_id = new.school_id and s.admission_number = candidate_admission
  ) loop
    insert into public.student_number_counters (school_id, last_value)
    values (new.school_id, 1)
    on conflict (school_id) do update
      set last_value = public.student_number_counters.last_value + 1
    returning last_value into next_number;
    new.student_id_number := 'STU-' || lpad(next_number::text, 6, '0');
    candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_number::text, 6, '0');
  end loop;

  new.admission_number := candidate_admission;
  return new;
end;
$$;

revoke all on function public.assign_student_identifiers() from public, anon, authenticated, service_role;
create trigger students_assign_identifiers
before insert on public.students
for each row execute function public.assign_student_identifiers();

create or replace function public.register_student(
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
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
  new_student public.students;
  guardian_id uuid;
begin
  actor_id := auth.uid();
  if actor_id is null or not exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id = u.id
    where u.auth_user_id = actor_id
      and u.status = 'active'
      and m.school_id = p_school_id
      and m.status = 'active'
      and m.role in ('school_owner','school_admin')
  ) then
    raise exception 'Not authorized to register students';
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
$$;

revoke all on function public.register_student(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.register_student(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid) to authenticated;
