-- Parent absence alerts are created only when a student register is submitted.
-- This migration creates a review queue; it does not send SMS or email.
create table public.attendance_parent_alerts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  session_id uuid not null references public.attendance_sessions(id) on delete cascade,
  attendance_record_id uuid not null references public.attendance_records(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete restrict,
  guardian_id uuid references public.guardians(id) on delete restrict,
  channel text not null check (channel in ('sms','unavailable')),
  status text not null default 'pending_review'
    check (status in ('pending_review','missing_contact','cancelled','sent','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint attendance_parent_alert_sent_state
    check ((status='sent' and sent_at is not null) or (status<>'sent' and sent_at is null)),
  constraint attendance_parent_alert_school_id_unique unique (school_id,id)
);

create unique index attendance_parent_alert_record_guardian_channel_unique
  on public.attendance_parent_alerts(attendance_record_id,guardian_id,channel)
  where guardian_id is not null;
create index attendance_parent_alert_school_status_date_idx
  on public.attendance_parent_alerts(school_id,status,created_at desc);

alter table public.attendance_parent_alerts enable row level security;
revoke all on public.attendance_parent_alerts from public,anon,authenticated,service_role;

create or replace function private.queue_parent_absence_alerts()
returns trigger
language plpgsql
security definer
set search_path = public, private, pg_temp
as $function$
declare
  session_state text;
begin
  select s.status into session_state
  from public.attendance_sessions s
  where s.id=new.session_id and s.school_id=new.school_id;

  if session_state is distinct from 'submitted' then
    return new;
  end if;

  if new.status='absent' then
    insert into public.attendance_parent_alerts(
      school_id,session_id,attendance_record_id,student_id,guardian_id,channel,status
    )
    select new.school_id,new.session_id,new.id,new.student_id,sg.guardian_id,
      case
        when sg.can_receive_sms and nullif(btrim(g.phone),'') is not null then 'sms'
        else 'unavailable'
      end,
      case
        when sg.can_receive_sms and nullif(btrim(g.phone),'') is not null then 'pending_review'
        else 'missing_contact'
      end
    from public.student_guardians sg
    join public.guardians g on g.id=sg.guardian_id and g.school_id=sg.school_id
    where sg.school_id=new.school_id and sg.student_id=new.student_id
    on conflict (attendance_record_id,guardian_id,channel)
      where guardian_id is not null
    do update set
      status=case
        when public.attendance_parent_alerts.status in ('cancelled','failed')
          then excluded.status
        else public.attendance_parent_alerts.status
      end,
      updated_at=now();
  else
    update public.attendance_parent_alerts
    set status='cancelled',updated_at=now()
    where attendance_record_id=new.id and status='pending_review';
  end if;

  return new;
end;
$function$;

create trigger attendance_records_queue_parent_absence_alerts
after insert or update of status on public.attendance_records
for each row execute function private.queue_parent_absence_alerts();

create or replace function public.get_parent_absence_alerts(
  p_school_id uuid,
  p_from_date date default null,
  p_to_date date default null
)
returns table (
  alert_id uuid,
  attendance_date date,
  class_name text,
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
  select a.id,s.attendance_date,c.name,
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

revoke all on function private.queue_parent_absence_alerts() from public,anon,authenticated,service_role;
revoke all on function public.get_parent_absence_alerts(uuid,date,date) from public,anon;
grant execute on function public.get_parent_absence_alerts(uuid,date,date) to authenticated;
