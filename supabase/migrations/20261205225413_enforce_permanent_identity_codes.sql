-- Prevent school codes and finalized student identity codes from being edited.
create or replace function public.prevent_school_number_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.school_number is distinct from old.school_number then
    raise exception 'A school''s permanent EduManager school number cannot be changed';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_school_number_change() from public, anon, authenticated, service_role;
drop trigger if exists schools_prevent_school_number_change on public.schools;
create trigger schools_prevent_school_number_change
before update of school_number on public.schools
for each row execute function public.prevent_school_number_change();

create or replace function public.prevent_final_student_id_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.student_id_number not like 'TMP-%'
     and (
       new.student_id_number is distinct from old.student_id_number
       or new.original_stage_code is distinct from old.original_stage_code
     ) then
    raise exception 'A finalized permanent student ID and original stage cannot be changed';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_final_student_id_change() from public, anon, authenticated, service_role;
drop trigger if exists students_prevent_final_id_change on public.students;
create trigger students_prevent_final_id_change
before update of student_id_number, original_stage_code on public.students
for each row execute function public.prevent_final_student_id_change();
