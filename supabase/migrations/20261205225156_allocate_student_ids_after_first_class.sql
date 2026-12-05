-- Allocate the final student ID only after the first class is known.
-- The temporary value exists only inside the registration transaction and is
-- replaced before the deferred class-enrolment guard allows commit.
create or replace function public.assign_student_identifiers()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_admission_number bigint;
  candidate_admission text;
begin
  if not exists (select 1 from public.schools where id = new.school_id and school_number is not null) then
    raise exception 'A valid school number is required before student registration';
  end if;

  new.original_stage_code := coalesce(nullif(upper(btrim(new.original_stage_code)), ''), 'P');
  if new.original_stage_code not in ('E','P','S') then
    raise exception 'Student stage must be E, P or S';
  end if;

  new.student_id_number := 'TMP-' || upper(replace(gen_random_uuid()::text, '-', ''));

  insert into public.student_number_counters(school_id, last_value)
  values(new.school_id, 1)
  on conflict(school_id) do update
    set last_value = public.student_number_counters.last_value + 1
  returning last_value into next_admission_number;

  candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');
  while exists (
    select 1 from public.students s
    where s.school_id = new.school_id and s.admission_number = candidate_admission
  ) loop
    insert into public.student_number_counters(school_id, last_value)
    values(new.school_id, 1)
    on conflict(school_id) do update
      set last_value = public.student_number_counters.last_value + 1
    returning last_value into next_admission_number;
    candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');
  end loop;

  new.admission_number := candidate_admission;
  return new;
end;
$$;
revoke all on function public.assign_student_identifiers() from public, anon, authenticated, service_role;

create or replace function public.set_student_original_stage_from_first_class()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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

  select lower(coalesce(sc.level_code,'') || ' ' || sc.name)
  into class_label
  from public.school_classes sc
  where sc.id = new.class_id and sc.school_id = new.school_id;

  detected_stage := case
    when class_label ~ '(nursery|kindergarten|pre.?school|early.?child|ecd|reception)' then 'E'
    when class_label ~ '(secondary|high.?school|form[[:space:]]*[1-6]|senior)' then 'S'
    else 'P'
  end;

  select * into student_row from public.students
  where id = new.student_id and school_id = new.school_id for update;

  -- Existing permanent IDs are immutable. Only a temporary ID created in
  -- this same registration transaction is eligible for final allocation.
  if student_row.id is null or student_row.student_id_number not like 'TMP-%' then
    return new;
  end if;

  select school_number into school_code from public.schools where id = new.school_id;

  insert into public.student_stage_counters(school_id, stage_code, last_value)
  values(new.school_id, detected_stage, 1)
  on conflict(school_id, stage_code) do update
    set last_value = public.student_stage_counters.last_value + 1
  returning last_value into next_stage_number;

  update public.students
  set original_stage_code = detected_stage,
      student_id_number = detected_stage || '/' || school_code || '/' || lpad(next_stage_number::text, 3, '0')
  where id = new.student_id;

  return new;
end;
$$;
revoke all on function public.set_student_original_stage_from_first_class() from public, anon, authenticated, service_role;
