-- Add an explicit human review outcome for attendance-triggered parent alerts.
alter table public.attendance_parent_alerts
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references public.users(id) on delete set null,
  add column if not exists review_note text;

alter table public.attendance_parent_alerts
  drop constraint if exists attendance_parent_alerts_status_check;
alter table public.attendance_parent_alerts
  add constraint attendance_parent_alerts_status_check
  check (status in ('pending_review','missing_contact','cancelled','sent','failed','reviewed'));

-- The previous function returns a different OUT-column shape; PostgreSQL requires a drop before replacement.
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
  created_at timestamptz,
  reviewed_at timestamptz,
  review_note text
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
    a.channel,a.status,a.created_at,a.reviewed_at,a.review_note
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

revoke all on function public.get_parent_absence_alerts(uuid,date,date) from public,anon;
grant execute on function public.get_parent_absence_alerts(uuid,date,date) to authenticated;

create or replace function public.review_parent_absence_alert(
  p_school_id uuid,
  p_alert_id uuid,
  p_decision text,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  actor_id uuid;
  updated_alert public.attendance_parent_alerts%rowtype;
  clean_note text:=btrim(coalesce(p_note,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:write') then
    raise exception 'You do not have permission to review parent absence alerts';
  end if;
  if p_decision is null or p_decision not in ('reviewed','cancelled') then
    raise exception 'Select a valid parent alert review decision';
  end if;
  if length(clean_note)<5 or length(clean_note)>500 then
    raise exception 'Enter a review note between 5 and 500 characters';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  update public.attendance_parent_alerts a
  set status=p_decision,reviewed_at=now(),reviewed_by=actor_id,review_note=clean_note,updated_at=now()
  where a.id=p_alert_id and a.school_id=p_school_id and a.status='pending_review'
  returning a.* into updated_alert;
  if updated_alert.id is null then
    raise exception 'This parent alert is no longer awaiting review';
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (p_school_id,actor_id,
    case when p_decision='reviewed' then 'school.attendance.parent_alert.reviewed' else 'school.attendance.parent_alert.cancelled' end,
    'attendance_parent_alert',p_alert_id,
    jsonb_build_object('decision',p_decision,'note',clean_note,'student_id',updated_alert.student_id,
      'attendance_record_id',updated_alert.attendance_record_id));
end;
$function$;

revoke all on function public.review_parent_absence_alert(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_parent_absence_alert(uuid,uuid,text,text) to authenticated;
