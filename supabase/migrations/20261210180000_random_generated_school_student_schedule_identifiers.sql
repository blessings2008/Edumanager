-- Randomise all system-generated numeric identifiers. This changes only identifier
-- codes, not internal UUID primary keys, financial values, dates, marks or counters.
-- private.random_numeric_code() is defined by the employee-number migration.

-- School numbers: eight random digits, unique across all schools.
drop trigger if exists schools_prevent_school_number_change on public.schools;
do $$
declare
  school_row record;
  candidate text;
begin
  for school_row in select id from public.schools order by id loop
    loop
      candidate := private.random_numeric_code(8);
      exit when not exists (select 1 from public.schools s where s.school_number=candidate and s.id<>school_row.id);
    end loop;
    update public.schools set school_number=candidate where id=school_row.id;
  end loop;
end;
$$;

create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $$
declare
  candidate text;
begin
  if new.school_number is null or btrim(new.school_number)='' then
    loop
      candidate := private.random_numeric_code(6);
      exit when not exists(select 1 from public.schools s where s.school_number=candidate);
    end loop;
    new.school_number := candidate;
  end if;
  return new;
end;
$$;
revoke all on function public.assign_school_number() from public,anon,authenticated,service_role;

create trigger schools_prevent_school_number_change
before update of school_number on public.schools
for each row execute function public.prevent_school_number_change();

-- Student IDs keep the stage/school/student structure, but both numeric components
-- are random. Admission numbers retain their year prefix and use a random suffix.
drop trigger if exists students_prevent_final_id_change on public.students;

do $$
declare
  student_row record;
  school_code text;
  stage_code text;
  candidate_id text;
  candidate_admission text;
begin
  for student_row in
    select id,school_id,original_stage_code,admission_date
    from public.students order by id
  loop
    select s.school_number into school_code
    from public.schools s where s.id=student_row.school_id;

    stage_code := coalesce(nullif(upper(btrim(student_row.original_stage_code)),''),'P');
    if stage_code not in ('E','P','S') then stage_code := 'P'; end if;

    loop
      candidate_id := stage_code || '/' || school_code || '/' || private.random_numeric_code(8);
      exit when not exists(
        select 1 from public.students s
        where s.student_id_number=candidate_id and s.id<>student_row.id
      );
    end loop;

    loop
      candidate_admission := 'ADM-' || to_char(coalesce(student_row.admission_date,current_date),'YYYY')
        || '-' || private.random_numeric_code(8);
      exit when not exists(
        select 1 from public.students s
        where s.school_id=student_row.school_id
          and s.admission_number=candidate_admission and s.id<>student_row.id
      );
    end loop;

    update public.students
    set original_stage_code=stage_code,
        student_id_number=candidate_id,
        admission_number=candidate_admission
    where id=student_row.id;
  end loop;
end;
$$;

create or replace function public.assign_student_identifiers()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $$
declare
  candidate_admission text;
begin
  if not exists(select 1 from public.schools where id=new.school_id and school_number is not null) then
    raise exception 'A valid school number is required before student registration';
  end if;

  new.original_stage_code := coalesce(nullif(upper(btrim(new.original_stage_code)),''),'P');
  if new.original_stage_code not in ('E','P','S') then
    raise exception 'Student stage must be E, P or S';
  end if;

  -- Temporary UUID is replaced with the permanent random numeric ID by the
  -- first-class-placement trigger in the same registration transaction.
  new.student_id_number := 'TMP-' || upper(replace(gen_random_uuid()::text,'-',''));

  loop
    candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date,current_date),'YYYY')
      || '-' || private.random_numeric_code(8);
    exit when not exists(
      select 1 from public.students s
      where s.school_id=new.school_id and s.admission_number=candidate_admission
    );
  end loop;
  new.admission_number := candidate_admission;
  return new;
end;
$$;
revoke all on function public.assign_student_identifiers() from public,anon,authenticated,service_role;

create or replace function public.set_student_original_stage_from_first_class()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $$
declare
  class_label text;
  detected_stage text;
  student_row public.students%rowtype;
  school_code text;
  candidate_id text;
begin
  if (select count(*) from public.class_enrolments ce where ce.student_id=new.student_id)<>1 then
    return new;
  end if;

  select lower(coalesce(sc.level_code,'') || ' ' || sc.name)
  into class_label
  from public.school_classes sc
  where sc.id=new.class_id and sc.school_id=new.school_id;

  detected_stage := case
    when class_label ~ '(nursery|kindergarten|pre.?school|early.?child|ecd|reception)' then 'E'
    when class_label ~ '(secondary|high.?school|form[[:space:]]*[1-6]|senior)' then 'S'
    else 'P'
  end;

  select * into student_row from public.students
  where id=new.student_id and school_id=new.school_id for update;

  if student_row.id is null or student_row.student_id_number not like 'TMP-%' then
    return new;
  end if;

  select school_number into school_code from public.schools where id=new.school_id;
  loop
    candidate_id := detected_stage || '/' || school_code || '/' || private.random_numeric_code(8);
    exit when not exists(select 1 from public.students s where s.student_id_number=candidate_id);
  end loop;

  update public.students
  set original_stage_code=detected_stage,
      student_id_number=candidate_id
  where id=new.student_id;

  return new;
end;
$$;
revoke all on function public.set_student_original_stage_from_first_class() from public,anon,authenticated,service_role;

create trigger students_prevent_final_id_change
before update of student_id_number,original_stage_code on public.students
for each row execute function public.prevent_final_student_id_change();

-- Schedule and lesson-slot numbers also become random rather than sequential.
drop trigger if exists school_schedules_prevent_number_change on public.school_schedules;
drop trigger if exists schedule_entries_prevent_number_change on public.schedule_entries;

do $$
declare
  schedule_row record;
  entry_row record;
  school_code text;
  candidate text;
begin
  for schedule_row in select id,school_id from public.school_schedules order by id loop
    select school_number into school_code from public.schools where id=schedule_row.school_id;
    loop
      candidate := 'SCH-' || school_code || '-' || private.random_numeric_code(8);
      exit when not exists(select 1 from public.school_schedules s where s.schedule_number=candidate and s.id<>schedule_row.id);
    end loop;
    update public.school_schedules set schedule_number=candidate where id=schedule_row.id;
  end loop;

  for entry_row in select id,school_id from public.schedule_entries order by id loop
    select school_number into school_code from public.schools where id=entry_row.school_id;
    loop
      candidate := 'PER-' || school_code || '-' || private.random_numeric_code(8);
      exit when not exists(select 1 from public.schedule_entries e where e.entry_number=candidate and e.id<>entry_row.id);
    end loop;
    update public.schedule_entries set entry_number=candidate where id=entry_row.id;
  end loop;
end;
$$;

create or replace function public.assign_school_schedule_number()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $$
declare
  school_code text;
  candidate text;
begin
  select school_number into school_code from public.schools where id=new.school_id;
  if school_code is null then raise exception 'A registered school number is required to create a schedule'; end if;
  loop
    candidate := 'SCH-' || school_code || '-' || private.random_numeric_code(8);
    exit when not exists(select 1 from public.school_schedules s where s.schedule_number=candidate);
  end loop;
  new.schedule_number := candidate;
  return new;
end;
$$;

create or replace function public.assign_schedule_entry_number()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $$
declare
  school_code text;
  candidate text;
begin
  select school_number into school_code from public.schools where id=new.school_id;
  if school_code is null then raise exception 'A registered school number is required to create a schedule entry'; end if;
  loop
    candidate := 'PER-' || school_code || '-' || private.random_numeric_code(8);
    exit when not exists(select 1 from public.schedule_entries e where e.entry_number=candidate);
  end loop;
  new.entry_number := candidate;
  return new;
end;
$$;

revoke all on function public.assign_school_schedule_number() from public,anon,authenticated,service_role;
revoke all on function public.assign_schedule_entry_number() from public,anon,authenticated,service_role;

create trigger school_schedules_prevent_number_change
before update of schedule_number on public.school_schedules
for each row execute function public.prevent_schedule_identifier_change();
create trigger schedule_entries_prevent_number_change
before update of entry_number on public.schedule_entries
for each row execute function public.prevent_schedule_identifier_change();
