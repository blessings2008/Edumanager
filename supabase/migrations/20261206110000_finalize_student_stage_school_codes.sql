-- Finalize immutable school codes and derive the permanent stage from the
-- student's first class placement (not later promotions).
select setval(
  'public.school_number_seq',
  coalesce((select max(school_number::bigint) from public.schools where school_number ~ '^[0-9]+create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.school_number is null or btrim(new.school_number) = '' then
    new.school_number := lpad(nextval('public.school_number_seq')::text, 3, '0');
  end if;
  return new;
end;
$$;
revoke all on function public.assign_school_number() from public, anon, authenticated, service_role;
drop trigger if exists schools_assign_school_number on public.schools;
create trigger schools_assign_school_number
before insert on public.schools
for each row execute function public.assign_school_number();

-- Reformat the already-registered students deterministically after assigning
-- school numbers. The ID never changes during academic progression.
with ranked as (
  select s.id, s.original_stage_code, sc.school_number,
         row_number() over (
           partition by s.school_id, s.original_stage_code
           order by s.created_at, s.id
         ) as stage_number
  from public.students s
  join public.schools sc on sc.id = s.school_id
)
update public.students s
set student_id_number = ranked.original_stage_code || '/' || ranked.school_number || '/' || lpad(ranked.stage_number::text, 3, '0')
from ranked
where ranked.id = s.id;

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

  if student_row.id is null or student_row.original_stage_code = detected_stage then
    return new;
  end if;

  select school_number into school_code from public.schools where id = new.school_id;

  update public.student_stage_counters
  set last_value = greatest(last_value - 1, 0)
  where school_id = new.school_id and stage_code = student_row.original_stage_code;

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
drop trigger if exists class_enrolments_set_student_original_stage on public.class_enrolments;
create trigger class_enrolments_set_student_original_stage
after insert on public.class_enrolments
for each row execute function public.set_student_original_stage_from_first_class();
), 1),
  exists(select 1 from public.schools where school_number ~ '^[0-9]+create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.school_number is null or btrim(new.school_number) = '' then
    new.school_number := lpad(nextval('public.school_number_seq')::text, 3, '0');
  end if;
  return new;
end;
$$;
revoke all on function public.assign_school_number() from public, anon, authenticated, service_role;
drop trigger if exists schools_assign_school_number on public.schools;
create trigger schools_assign_school_number
before insert on public.schools
for each row execute function public.assign_school_number();

-- Reformat the already-registered students deterministically after assigning
-- school numbers. The ID never changes during academic progression.
with ranked as (
  select s.id, s.original_stage_code, sc.school_number,
         row_number() over (
           partition by s.school_id, s.original_stage_code
           order by s.created_at, s.id
         ) as stage_number
  from public.students s
  join public.schools sc on sc.id = s.school_id
)
update public.students s
set student_id_number = ranked.original_stage_code || '/' || ranked.school_number || '/' || lpad(ranked.stage_number::text, 3, '0')
from ranked
where ranked.id = s.id;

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

  if student_row.id is null or student_row.original_stage_code = detected_stage then
    return new;
  end if;

  select school_number into school_code from public.schools where id = new.school_id;

  update public.student_stage_counters
  set last_value = greatest(last_value - 1, 0)
  where school_id = new.school_id and stage_code = student_row.original_stage_code;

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
drop trigger if exists class_enrolments_set_student_original_stage on public.class_enrolments;
create trigger class_enrolments_set_student_original_stage
after insert on public.class_enrolments
for each row execute function public.set_student_original_stage_from_first_class();
)
);
create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.school_number is null or btrim(new.school_number) = '' then
    new.school_number := lpad(nextval('public.school_number_seq')::text, 3, '0');
  end if;
  return new;
end;
$$;
revoke all on function public.assign_school_number() from public, anon, authenticated, service_role;
drop trigger if exists schools_assign_school_number on public.schools;
create trigger schools_assign_school_number
before insert on public.schools
for each row execute function public.assign_school_number();

-- Reformat the already-registered students deterministically after assigning
-- school numbers. The ID never changes during academic progression.
with ranked as (
  select s.id, s.original_stage_code, sc.school_number,
         row_number() over (
           partition by s.school_id, s.original_stage_code
           order by s.created_at, s.id
         ) as stage_number
  from public.students s
  join public.schools sc on sc.id = s.school_id
)
update public.students s
set student_id_number = ranked.original_stage_code || '/' || ranked.school_number || '/' || lpad(ranked.stage_number::text, 3, '0')
from ranked
where ranked.id = s.id;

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

  if student_row.id is null or student_row.original_stage_code = detected_stage then
    return new;
  end if;

  select school_number into school_code from public.schools where id = new.school_id;

  update public.student_stage_counters
  set last_value = greatest(last_value - 1, 0)
  where school_id = new.school_id and stage_code = student_row.original_stage_code;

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
drop trigger if exists class_enrolments_set_student_original_stage on public.class_enrolments;
create trigger class_enrolments_set_student_original_stage
after insert on public.class_enrolments
for each row execute function public.set_student_original_stage_from_first_class();
