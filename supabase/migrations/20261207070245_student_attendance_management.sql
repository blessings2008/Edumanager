-- Student attendance register with tenant-safe RPC access and correction auditing.

create table public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  class_id uuid not null references public.school_classes(id) on delete restrict,
  academic_year_id uuid not null references public.academic_years(id) on delete restrict,
  attendance_date date not null,
  status text not null default 'draft' check (status in ('draft','submitted')),
  marked_by uuid not null references public.users(id) on delete restrict,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attendance_sessions_school_class_date_unique unique (school_id,class_id,attendance_date),
  constraint attendance_sessions_submit_state check ((status='draft' and submitted_at is null) or (status='submitted' and submitted_at is not null))
);

create table public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  session_id uuid not null references public.attendance_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete restrict,
  status text not null check (status in ('present','absent','late','excused')),
  remarks text,
  marked_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attendance_records_session_student_unique unique (session_id,student_id),
  constraint attendance_records_remarks_length check (remarks is null or length(remarks) <= 500)
);

create index attendance_sessions_school_date_idx
  on public.attendance_sessions (school_id,attendance_date desc);
create index attendance_records_school_student_idx
  on public.attendance_records (school_id,student_id,updated_at desc);
create index attendance_records_session_status_idx
  on public.attendance_records (session_id,status);

alter table public.attendance_sessions enable row level security;
alter table public.attendance_records enable row level security;
revoke all on public.attendance_sessions, public.attendance_records from anon, authenticated;

create or replace function public.get_student_attendance_register(
  p_school_id uuid,
  p_class_id uuid,
  p_attendance_date date
)
returns table (
  session_id uuid,
  session_status text,
  attendance_date date,
  student_id uuid,
  student_id_number text,
  admission_number text,
  first_name text,
  last_name text,
  other_names text,
  record_id uuid,
  attendance_status text,
  remarks text,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public','private','pg_temp'
as $function$
declare
  selected_year_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:read') then
    raise exception 'You do not have permission to view attendance';
  end if;
  if p_attendance_date is null then raise exception 'An attendance date is required'; end if;

  select c.academic_year_id into selected_year_id
  from public.school_classes c
  join public.academic_years y on y.id=c.academic_year_id and y.school_id=c.school_id
  where c.id=p_class_id and c.school_id=p_school_id
    and c.status='active' and y.status='active';
  if selected_year_id is null then raise exception 'Select an active class in an active academic year'; end if;

  return query
  select s.id, s.status, p_attendance_date,
    st.id, st.student_id_number, st.admission_number,
    st.first_name, st.last_name, st.other_names,
    ar.id, ar.status, ar.remarks, ar.updated_at
  from public.class_enrolments ce
  join public.students st on st.id=ce.student_id and st.school_id=ce.school_id and st.status='active'
  left join public.attendance_sessions s
    on s.school_id=ce.school_id and s.class_id=ce.class_id and s.attendance_date=p_attendance_date
  left join public.attendance_records ar
    on ar.session_id=s.id and ar.student_id=st.id
  where ce.school_id=p_school_id and ce.class_id=p_class_id
    and ce.academic_year_id=selected_year_id and ce.status='active'
    and ce.start_date <= p_attendance_date
    and (ce.end_date is null or ce.end_date >= p_attendance_date)
  order by st.last_name, st.first_name, st.admission_number;
end;
$function$;

create or replace function public.save_student_attendance_register(
  p_school_id uuid,
  p_class_id uuid,
  p_attendance_date date,
  p_records jsonb,
  p_submit boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','private','pg_temp'
as $function$
declare
  actor_id uuid;
  year_id uuid;
  session_row public.attendance_sessions%rowtype;
  item record;
  previous_status text;
  previous_remarks text;
  saved_count integer := 0;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:write') then
    raise exception 'You do not have permission to mark attendance';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_attendance_date is null then raise exception 'An attendance date is required'; end if;
  if p_records is null or jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records)=0 then
    raise exception 'At least one attendance record is required';
  end if;

  select c.academic_year_id into year_id
  from public.school_classes c
  join public.academic_years y on y.id=c.academic_year_id and y.school_id=c.school_id
  where c.id=p_class_id and c.school_id=p_school_id
    and c.status='active' and y.status='active';
  if year_id is null then raise exception 'Select an active class in an active academic year'; end if;

  if exists (
    select 1 from jsonb_to_recordset(p_records) as x(student_id uuid,status text,remarks text)
    where x.student_id is null
      or x.status is null or x.status not in ('present','absent','late','excused')
      or (x.remarks is not null and length(x.remarks)>500)
  ) then raise exception 'One or more attendance records are invalid'; end if;

  if (select count(*) from jsonb_to_recordset(p_records) as x(student_id uuid,status text,remarks text))
     <> (select count(distinct x.student_id) from jsonb_to_recordset(p_records) as x(student_id uuid,status text,remarks text)) then
    raise exception 'A student may only appear once in an attendance submission';
  end if;

  if (select count(*) from public.class_enrolments ce
      join public.students st on st.id=ce.student_id and st.school_id=ce.school_id
      where ce.school_id=p_school_id and ce.class_id=p_class_id
        and ce.academic_year_id=year_id and ce.status='active' and st.status='active'
        and ce.start_date <= p_attendance_date
        and (ce.end_date is null or ce.end_date >= p_attendance_date))
     <> jsonb_array_length(p_records) then
    raise exception 'The register must include every active student enrolled in this class on the selected date';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_records) as x(student_id uuid,status text,remarks text)
    where not exists (
      select 1 from public.class_enrolments ce
      join public.students st on st.id=ce.student_id and st.school_id=ce.school_id
      where ce.school_id=p_school_id and ce.class_id=p_class_id
        and ce.academic_year_id=year_id and ce.student_id=x.student_id
        and ce.status='active' and st.status='active'
        and ce.start_date <= p_attendance_date
        and (ce.end_date is null or ce.end_date >= p_attendance_date)
    )
  ) then raise exception 'Every student must be actively enrolled in the selected class on this date'; end if;

  insert into public.attendance_sessions as existing(school_id,class_id,academic_year_id,attendance_date,status,marked_by,submitted_at)
  values(p_school_id,p_class_id,year_id,p_attendance_date,
    case when p_submit then 'submitted' else 'draft' end,actor_id,
    case when p_submit then now() else null end)
  on conflict (school_id,class_id,attendance_date) do update
    set status=case when existing.status='submitted' then 'submitted' else excluded.status end,
        marked_by=excluded.marked_by,
        submitted_at=case when existing.status='submitted' then existing.submitted_at
          when excluded.status='submitted' then now() else null end,
        updated_at=now()
  returning * into session_row;

  for item in
    select x.student_id,x.status,x.remarks
    from jsonb_to_recordset(p_records) as x(student_id uuid,status text,remarks text)
  loop
    select ar.status,ar.remarks into previous_status,previous_remarks
    from public.attendance_records ar
    where ar.session_id=session_row.id and ar.student_id=item.student_id
    for update;

    insert into public.attendance_records(school_id,session_id,student_id,status,remarks,marked_by)
    values(p_school_id,session_row.id,item.student_id,item.status,nullif(btrim(item.remarks),''),actor_id)
    on conflict (session_id,student_id) do update
      set status=excluded.status,remarks=excluded.remarks,marked_by=excluded.marked_by,updated_at=now();

    if previous_status is distinct from item.status
       or previous_remarks is distinct from nullif(btrim(item.remarks),'') then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,
        case when previous_status is null then 'attendance.record.created' else 'attendance.record.corrected' end,
        'attendance_record',
        (select ar.id from public.attendance_records ar where ar.session_id=session_row.id and ar.student_id=item.student_id),
        jsonb_build_object('session_id',session_row.id,'student_id',item.student_id,
          'date',p_attendance_date,'class_id',p_class_id,
          'before',case when previous_status is null then null else jsonb_build_object('status',previous_status,'remarks',previous_remarks) end,
          'after',jsonb_build_object('status',item.status,'remarks',nullif(btrim(item.remarks),'')))
      );
    end if;
    saved_count := saved_count + 1;
  end loop;

  return jsonb_build_object('session_id',session_row.id,'status',session_row.status,
    'attendance_date',p_attendance_date,'saved_count',saved_count);
end;
$function$;

revoke all on function public.get_student_attendance_register(uuid,uuid,date) from public,anon;
revoke all on function public.save_student_attendance_register(uuid,uuid,date,jsonb,boolean) from public,anon;
grant execute on function public.get_student_attendance_register(uuid,uuid,date) to authenticated;
grant execute on function public.save_student_attendance_register(uuid,uuid,date,jsonb,boolean) to authenticated;
