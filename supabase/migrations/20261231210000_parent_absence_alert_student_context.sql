-- Include the exact student identifier in parent absence alert records so
-- authorised staff can open the corresponding student profile contextually.
drop function if exists public.get_parent_absence_alerts(uuid,date,date);

create function public.get_parent_absence_alerts(
  p_school_id uuid,
  p_from_date date default null,
  p_to_date date default null
)
returns table(
  alert_id uuid,
  attendance_date date,
  class_name text,
  student_id uuid,
  student_name text,
  guardian_name text,
  channel text,
  alert_status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:read') then
    raise exception 'You do not have permission to view parent absence alerts';
  end if;
  if p_from_date is not null and p_to_date is not null and p_from_date>p_to_date then
    raise exception 'Select a valid alert date range';
  end if;
  if p_from_date is not null and p_to_date is not null and p_to_date-p_from_date>365 then
    raise exception 'Parent absence alerts are limited to a maximum range of 366 days';
  end if;

  return query
  select a.id,s.attendance_date,c.name,st.id,
    concat_ws(' ',nullif(st.first_name,''),nullif(st.other_names,''),nullif(st.last_name,'')),
    coalesce(g.full_name,'Guardian details unavailable'),
    a.channel,a.status,a.created_at
  from public.attendance_parent_alerts a
  join public.attendance_sessions s on s.id=a.session_id and s.school_id=a.school_id
  join public.school_classes c on c.id=s.class_id and c.school_id=s.school_id
  join public.students st on st.id=a.student_id and st.school_id=a.school_id
  left join public.guardians g on g.id=a.guardian_id and g.school_id=a.school_id
  where a.school_id=p_school_id
    and (p_from_date is null or s.attendance_date>=p_from_date)
    and (p_to_date is null or s.attendance_date<=p_to_date)
  order by s.attendance_date desc,a.created_at desc;
end;
$function$;

revoke all on function public.get_parent_absence_alerts(uuid,date,date) from public, anon;
grant execute on function public.get_parent_absence_alerts(uuid,date,date) to authenticated;
