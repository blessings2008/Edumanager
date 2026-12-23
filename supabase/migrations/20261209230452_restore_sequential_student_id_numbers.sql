-- Student IDs are deliberately stable and sequential within each school/stage.
-- School numbers remain random; only the final student sequence is sequential.
-- Reissue IDs in original registration order to restore the established format.
-- Temporarily remove the immutability trigger for this controlled correction.
drop trigger if exists students_prevent_final_id_change on public.students;
with ranked as (
  select s.id,s.school_id,s.original_stage_code,sc.school_number,
    row_number() over (
      partition by s.school_id,s.original_stage_code
      order by s.created_at,s.id
    ) as stage_number
  from public.students s
  join public.schools sc on sc.id=s.school_id
)
update public.students s
set student_id_number =
  ranked.original_stage_code || '/' || ranked.school_number || '/' ||
  lpad(ranked.stage_number::text,3,'0')
from ranked
where ranked.id=s.id;

create trigger students_prevent_final_id_change
before update of student_id_number,original_stage_code on public.students
for each row execute function public.prevent_final_student_id_change();

-- Synchronise each stage counter with the number of existing permanent IDs.
insert into public.student_stage_counters(school_id,stage_code,last_value)
select school_id,original_stage_code,count(*)::bigint
from public.students
group by school_id,original_stage_code
on conflict(school_id,stage_code) do update
set last_value=excluded.last_value;

-- Allocate future IDs from the per-school/per-stage counter after the first
-- class placement identifies the student's original stage.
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

  -- A permanent student ID is never changed after initial allocation.
  if student_row.id is null or student_row.student_id_number not like 'TMP-%' then
    return new;
  end if;

  select school_number into school_code from public.schools where id=new.school_id;

  insert into public.student_stage_counters(school_id,stage_code,last_value)
  values(new.school_id,detected_stage,1)
  on conflict(school_id,stage_code) do update
    set last_value=public.student_stage_counters.last_value+1
  returning last_value into next_stage_number;

  update public.students
  set original_stage_code=detected_stage,
      student_id_number=detected_stage || '/' || school_code || '/' || lpad(next_stage_number::text,3,'0')
  where id=new.student_id;

  return new;
end;
$function$;
revoke all on function public.set_student_original_stage_from_first_class() from public,anon,authenticated,service_role;
