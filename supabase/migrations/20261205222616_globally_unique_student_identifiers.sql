create sequence public.student_global_id_seq as bigint start with 1;

do $$
declare
  student_row record;
  generated_id bigint;
begin
  for student_row in
    select id from public.students order by created_at, id
  loop
    generated_id := nextval('public.student_global_id_seq');
    update public.students
      set student_id_number = 'EDU-' || lpad(generated_id::text, 10, '0')
      where id = student_row.id;
  end loop;
end;
$$;

alter table public.students drop constraint if exists students_school_student_id_unique;
create unique index students_global_student_id_unique
  on public.students (student_id_number);

create or replace function public.assign_student_identifiers()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_admission_number bigint;
  next_global_id bigint;
  candidate_admission text;
begin
  insert into public.student_number_counters (school_id, last_value)
  values (new.school_id, 1)
  on conflict (school_id) do update
    set last_value = public.student_number_counters.last_value + 1
  returning last_value into next_admission_number;

  next_global_id := nextval('public.student_global_id_seq');
  new.student_id_number := 'EDU-' || lpad(next_global_id::text, 10, '0');
  candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');

  while exists (
    select 1 from public.students s
    where s.school_id = new.school_id and s.admission_number = candidate_admission
  ) loop
    insert into public.student_number_counters (school_id, last_value)
    values (new.school_id, 1)
    on conflict (school_id) do update
      set last_value = public.student_number_counters.last_value + 1
    returning last_value into next_admission_number;

    candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');
  end loop;

  new.admission_number := candidate_admission;
  return new;
end;
$$;

revoke all on sequence public.student_global_id_seq from public, anon, authenticated, service_role;
revoke all on function public.assign_student_identifiers() from public, anon, authenticated, service_role;
