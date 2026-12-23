-- Attendance reports must not count draft registers as completed attendance.
create or replace function public.get_student_attendance_report(
  p_school_id uuid,
  p_class_id uuid,
  p_from_date date,
  p_to_date date
)
returns table (
  attendance_date date,
  session_status text,
  total_students integer,
  present_count integer,
  absent_count integer,
  late_count integer,
  excused_count integer,
  last_updated timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public','private','pg_temp'
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:read') then
    raise exception 'You do not have permission to view attendance reports';
  end if;
  if p_from_date is null or p_to_date is null or p_from_date > p_to_date then
    raise exception 'Select a valid report date range';
  end if;
  if p_to_date - p_from_date > 365 then
    raise exception 'Attendance reports are limited to a maximum range of 366 days';
  end if;
  if not exists (
    select 1 from public.school_classes c
    where c.id=p_class_id and c.school_id=p_school_id
  ) then
    raise exception 'The selected class was not found in this school';
  end if;

  return query
  select s.attendance_date,
    s.status,
    count(ar.id)::integer,
    count(ar.id) filter (where ar.status='present')::integer,
    count(ar.id) filter (where ar.status='absent')::integer,
    count(ar.id) filter (where ar.status='late')::integer,
    count(ar.id) filter (where ar.status='excused')::integer,
    max(ar.updated_at)
  from public.attendance_sessions s
  left join public.attendance_records ar
    on ar.session_id=s.id and ar.school_id=s.school_id
  where s.school_id=p_school_id and s.class_id=p_class_id
    and s.status='submitted'
    and s.attendance_date between p_from_date and p_to_date
  group by s.id,s.attendance_date,s.status
  order by s.attendance_date desc;
end;
$function$;

revoke all on function public.get_student_attendance_report(uuid,uuid,date,date) from public,anon;
grant execute on function public.get_student_attendance_report(uuid,uuid,date,date) to authenticated;
