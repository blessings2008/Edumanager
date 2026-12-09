-- Staff attendance is managed by school owners/admins with both people-management
-- and attendance-write permissions. Teachers cannot mark colleagues' attendance.
create table public.staff_attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  attendance_date date not null,
  status text not null default 'draft' check (status in ('draft','submitted')),
  marked_by uuid not null references public.users(id) on delete restrict,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint staff_attendance_sessions_school_date_unique unique (school_id,attendance_date),
  constraint staff_attendance_sessions_school_id_unique unique (school_id,id),
  constraint staff_attendance_sessions_submit_state
    check ((status='draft' and submitted_at is null) or (status='submitted' and submitted_at is not null))
);

create table public.staff_attendance_records (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  session_id uuid not null,
  membership_id uuid not null,
  status text not null check (status in ('present','absent','late','leave')),
  remarks text,
  marked_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint staff_attendance_records_session_member_unique unique (session_id,membership_id),
  constraint staff_attendance_records_session_school_fk
    foreign key (school_id,session_id) references public.staff_attendance_sessions(school_id,id) on delete cascade,
  constraint staff_attendance_records_membership_school_fk
    foreign key (membership_id,school_id) references public.school_memberships(id,school_id) on delete restrict,
  constraint staff_attendance_records_remarks_length check (remarks is null or length(remarks)<=500)
);

create index staff_attendance_sessions_school_date_idx
  on public.staff_attendance_sessions(school_id,attendance_date desc);
create index staff_attendance_records_school_member_idx
  on public.staff_attendance_records(school_id,membership_id,updated_at desc);

alter table public.staff_attendance_sessions enable row level security;
alter table public.staff_attendance_records enable row level security;
revoke all on public.staff_attendance_sessions,public.staff_attendance_records from public,anon,authenticated,service_role;

create or replace function public.get_staff_attendance_register(
  p_school_id uuid,
  p_attendance_date date
)
returns table (
  session_id uuid,
  session_status text,
  attendance_date date,
  membership_id uuid,
  user_id uuid,
  full_name text,
  email text,
  member_role text,
  record_id uuid,
  attendance_status text,
  remarks text
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'users:manage')
    or not private.has_school_permission(p_school_id,'attendance:write') then
    raise exception 'You do not have permission to manage staff attendance';
  end if;
  if p_attendance_date is null then raise exception 'A staff attendance date is required'; end if;

  return query
  select sess.id,sess.status,p_attendance_date,m.id,m.user_id,u.full_name,u.email,m.role,
    rec.id,rec.status,rec.remarks
  from public.school_memberships m
  join public.users u on u.id=m.user_id and u.status='active'
  left join public.staff_attendance_sessions sess
    on sess.school_id=m.school_id and sess.attendance_date=p_attendance_date
  left join public.staff_attendance_records rec
    on rec.session_id=sess.id and rec.membership_id=m.id
  where m.school_id=p_school_id and m.status='active'
    and m.role in ('teacher','school_staff','staff')
  order by m.role,u.full_name,u.email;
end;
$function$;

create or replace function public.save_staff_attendance_register(
  p_school_id uuid,
  p_attendance_date date,
  p_records jsonb,
  p_submit boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  session_row public.staff_attendance_sessions%rowtype;
  item record;
  previous_status text;
  previous_remarks text;
  saved_count integer:=0;
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'users:manage')
    or not private.has_school_permission(p_school_id,'attendance:write') then
    raise exception 'You do not have permission to manage staff attendance';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_attendance_date is null then raise exception 'A staff attendance date is required'; end if;
  if p_records is null or jsonb_typeof(p_records) is distinct from 'array'
    or jsonb_array_length(p_records)=0 then
    raise exception 'At least one staff attendance record is required';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_records) as x(membership_id uuid,status text,remarks text)
    where x.membership_id is null or x.status is null
      or x.status not in ('present','absent','late','leave')
      or (x.remarks is not null and length(x.remarks)>500)
  ) then raise exception 'One or more staff attendance records are invalid'; end if;
  if (select count(*) from jsonb_to_recordset(p_records) as x(membership_id uuid,status text,remarks text))
    <> (select count(distinct x.membership_id) from jsonb_to_recordset(p_records) as x(membership_id uuid,status text,remarks text)) then
    raise exception 'A staff member may only appear once in an attendance submission';
  end if;
  if (select count(*) from public.school_memberships m
      join public.users u on u.id=m.user_id and u.status='active'
      where m.school_id=p_school_id and m.status='active'
        and m.role in ('teacher','school_staff','staff'))
     <> jsonb_array_length(p_records) then
    raise exception 'The register must include every active teacher and staff member';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_records) as x(membership_id uuid,status text,remarks text)
    where not exists (
      select 1 from public.school_memberships m
      join public.users u on u.id=m.user_id and u.status='active'
      where m.id=x.membership_id and m.school_id=p_school_id and m.status='active'
        and m.role in ('teacher','school_staff','staff')
    )
  ) then raise exception 'Every staff member must belong to this active school'; end if;

  insert into public.staff_attendance_sessions as existing(
    school_id,attendance_date,status,marked_by,submitted_at
  ) values (
    p_school_id,p_attendance_date,case when p_submit then 'submitted' else 'draft' end,
    actor_id,case when p_submit then now() else null end
  )
  on conflict(school_id,attendance_date) do update
    set status=case when existing.status='submitted' then 'submitted' else excluded.status end,
        marked_by=excluded.marked_by,
        submitted_at=case when existing.status='submitted' then existing.submitted_at
          when excluded.status='submitted' then now() else null end,
        updated_at=now()
  returning * into session_row;

  for item in
    select x.membership_id,x.status,x.remarks
    from jsonb_to_recordset(p_records) as x(membership_id uuid,status text,remarks text)
  loop
    select r.status,r.remarks into previous_status,previous_remarks
    from public.staff_attendance_records r
    where r.session_id=session_row.id and r.membership_id=item.membership_id
    for update;

    insert into public.staff_attendance_records(
      school_id,session_id,membership_id,status,remarks,marked_by
    ) values (
      p_school_id,session_row.id,item.membership_id,item.status,nullif(btrim(item.remarks),''),actor_id
    )
    on conflict(session_id,membership_id) do update
      set status=excluded.status,remarks=excluded.remarks,marked_by=excluded.marked_by,updated_at=now();

    if previous_status is distinct from item.status
      or previous_remarks is distinct from nullif(btrim(item.remarks),'') then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,
        case when previous_status is null then 'staff_attendance.record.created' else 'staff_attendance.record.corrected' end,
        'staff_attendance_record',
        (select r.id from public.staff_attendance_records r
          where r.session_id=session_row.id and r.membership_id=item.membership_id),
        jsonb_build_object('session_id',session_row.id,'membership_id',item.membership_id,
          'date',p_attendance_date,
          'before',case when previous_status is null then null else jsonb_build_object('status',previous_status,'remarks',previous_remarks) end,
          'after',jsonb_build_object('status',item.status,'remarks',nullif(btrim(item.remarks),'')))
      );
    end if;
    saved_count:=saved_count+1;
  end loop;

  return jsonb_build_object('session_id',session_row.id,'status',session_row.status,
    'attendance_date',p_attendance_date,'saved_count',saved_count);
end;
$function$;

revoke all on function public.get_staff_attendance_register(uuid,date) from public,anon;
revoke all on function public.save_staff_attendance_register(uuid,date,jsonb,boolean) from public,anon;
grant execute on function public.get_staff_attendance_register(uuid,date) to authenticated;
grant execute on function public.save_staff_attendance_register(uuid,date,jsonb,boolean) to authenticated;
