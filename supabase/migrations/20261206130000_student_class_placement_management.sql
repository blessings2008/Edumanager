create or replace function public.change_student_class_enrolment(
  p_school_id uuid,
  p_student_id uuid,
  p_class_id uuid,
  p_academic_year_id uuid,
  p_start_date date default current_date
)
returns uuid
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  current_enrolment public.class_enrolments%rowtype;
  new_enrolment_id uuid;
  student_status text;
  class_capacity integer;
  enrolled_count integer;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'students:write') then
    raise exception 'You do not have permission to change student class placement';
  end if;
  select s.status into student_status
  from public.students s
  where s.id=p_student_id and s.school_id=p_school_id
  for update;
  if student_status is null then raise exception 'Student record was not found in this school'; end if;
  if student_status <> 'active' then raise exception 'Only active students can be assigned to a class'; end if;
  if p_start_date is null then raise exception 'An effective date is required'; end if;
  select c.capacity into class_capacity
  from public.school_classes c
  join public.academic_years y on y.id=c.academic_year_id and y.school_id=c.school_id
  where c.id=p_class_id and c.school_id=p_school_id
    and c.academic_year_id=p_academic_year_id and c.status='active' and y.status='active'
  for update of c;
  if not found then raise exception 'Select an active class in an active academic year'; end if;

  select * into current_enrolment
  from public.class_enrolments e
  where e.school_id=p_school_id and e.student_id=p_student_id and e.status='active'
  for update;

  if current_enrolment.id is not null then
    if current_enrolment.class_id=p_class_id and current_enrolment.academic_year_id=p_academic_year_id then
      return current_enrolment.id;
    end if;
    if p_start_date < current_enrolment.start_date then
      raise exception 'The new placement date cannot be earlier than the current enrolment';
    end if;
    update public.class_enrolments
    set end_date=case when p_start_date=current_enrolment.start_date then current_enrolment.start_date else p_start_date-1 end,
        status=case when p_start_date=current_enrolment.start_date then 'cancelled' else 'completed' end
    where id=current_enrolment.id;
  end if;

  if class_capacity is not null then
    select count(*) into enrolled_count from public.class_enrolments e
    where e.school_id=p_school_id and e.class_id=p_class_id and e.status='active'
      and e.student_id<>p_student_id;
    if enrolled_count >= class_capacity then raise exception 'This class has reached its enrolment capacity'; end if;
  end if;

  insert into public.class_enrolments(school_id,student_id,class_id,academic_year_id,start_date,status)
  values(p_school_id,p_student_id,p_class_id,p_academic_year_id,p_start_date,'active')
  returning id into new_enrolment_id;
  return new_enrolment_id;
end;
$function$;

revoke all on function public.change_student_class_enrolment(uuid,uuid,uuid,uuid,date) from public, anon;
grant execute on function public.change_student_class_enrolment(uuid,uuid,uuid,uuid,date) to authenticated;

create or replace function private.close_student_enrolment_on_status_change()
returns trigger
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
begin
  if old.status='active' and new.status<>'active' then
    update public.class_enrolments
    set end_date=greatest(current_date,start_date),
        status=case
          when new.status='transferred' then 'transferred'
          when new.status='graduated' then 'completed'
          else 'cancelled'
        end
    where school_id=new.school_id and student_id=new.id and status='active';
  end if;
  return new;
end;
$function$;

revoke all on function private.close_student_enrolment_on_status_change() from public, anon, authenticated;
drop trigger if exists students_close_active_enrolment_on_status_change on public.students;
create trigger students_close_active_enrolment_on_status_change
after update of status on public.students
for each row
when (old.status is distinct from new.status and new.status <> 'active')
execute function private.close_student_enrolment_on_status_change();
