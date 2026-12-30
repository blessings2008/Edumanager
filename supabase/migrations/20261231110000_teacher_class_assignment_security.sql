-- Teacher class assignments and class-scoped student/attendance access.
-- Teachers receive access only to classes explicitly assigned by a school owner/admin.
create table public.school_class_teacher_assignments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  academic_year_id uuid not null,
  class_id uuid not null,
  membership_id uuid not null,
  status text not null default 'active' check (status in ('active','inactive')),
  assigned_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_class_teacher_assignments_school_id_unique unique (school_id,id),
  constraint school_class_teacher_assignments_unique unique (school_id,academic_year_id,class_id,membership_id),
  constraint school_class_teacher_assignments_class_year_fk
    foreign key (school_id,class_id,academic_year_id)
    references public.school_classes(school_id,id,academic_year_id) on delete restrict,
  constraint school_class_teacher_assignments_membership_fk
    foreign key (membership_id,school_id)
    references public.school_memberships(id,school_id) on delete restrict
);
create index school_class_teacher_assignments_member_idx
  on public.school_class_teacher_assignments(school_id,membership_id,status);
create index school_class_teacher_assignments_class_idx
  on public.school_class_teacher_assignments(school_id,class_id,academic_year_id,status);
alter table public.school_class_teacher_assignments enable row level security;
revoke all on public.school_class_teacher_assignments from public,anon,authenticated,service_role;

alter table public.schedule_entries
  add column if not exists teacher_membership_id uuid;
alter table public.schedule_entries
  add constraint schedule_entries_teacher_membership_school_fk
  foreign key (teacher_membership_id,school_id)
  references public.school_memberships(id,school_id) on delete restrict;

create or replace function private.current_user_is_school_admin(p_school_id uuid)
returns boolean
language sql stable security definer
set search_path to public,pg_temp
as $function$
  select exists (
    select 1 from public.users u
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=auth.uid() and u.status='active'
      and m.school_id=p_school_id and m.status='active'
      and m.role in ('school_owner','school_admin')
  );
$function$;

create or replace function private.current_user_is_school_teacher(p_school_id uuid)
returns boolean
language sql stable security definer
set search_path to public,pg_temp
as $function$
  select exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=auth.uid() and u.status='active'
      and m.school_id=p_school_id and m.status='active' and m.role='teacher'
  );
$function$;

create or replace function private.current_user_has_class_teacher_assignment(p_school_id uuid,p_class_id uuid)
returns boolean
language sql stable security definer
set search_path to public,pg_temp
as $function$
  select exists (
    select 1
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    join public.school_class_teacher_assignments a
      on a.school_id=m.school_id and a.membership_id=m.id and a.status='active'
    join public.school_classes c
      on c.school_id=a.school_id and c.id=a.class_id and c.academic_year_id=a.academic_year_id
    where u.auth_user_id=auth.uid() and u.status='active'
      and m.school_id=p_school_id and m.status='active' and m.role='teacher'
      and c.id=p_class_id and c.status='active'
  );
$function$;

create or replace function private.current_user_can_read_class(p_school_id uuid,p_class_id uuid)
returns boolean
language sql stable security definer
set search_path to public,private,pg_temp
as $function$
  select private.has_school_permission(p_school_id,'academics:read')
    and (not private.current_user_is_school_teacher(p_school_id)
      or private.current_user_has_class_teacher_assignment(p_school_id,p_class_id));
$function$;

create or replace function private.current_user_can_read_student(p_school_id uuid,p_student_id uuid)
returns boolean
language sql stable security definer
set search_path to public,private,pg_temp
as $function$
  select private.has_school_permission(p_school_id,'students:read')
    and (
      not private.current_user_is_school_teacher(p_school_id)
      or exists (
        select 1
        from public.users u
        join public.school_memberships m on m.user_id=u.id
        join public.school_class_teacher_assignments a
          on a.school_id=m.school_id and a.membership_id=m.id and a.status='active'
        join public.class_enrolments ce
          on ce.school_id=a.school_id and ce.class_id=a.class_id
          and ce.academic_year_id=a.academic_year_id and ce.status='active'
        where u.auth_user_id=auth.uid() and u.status='active'
          and m.school_id=p_school_id and m.status='active' and m.role='teacher'
          and ce.student_id=p_student_id
          and ce.start_date<=current_date and (ce.end_date is null or ce.end_date>=current_date)
      )
    );
$function$;

create or replace function public.get_school_class_teacher_assignments(
  p_school_id uuid,
  p_academic_year_id uuid default null
)
returns table (
  assignment_id uuid,
  academic_year_id uuid,
  class_id uuid,
  class_name text,
  stream text,
  membership_id uuid,
  teacher_name text,
  teacher_email text,
  assignment_status text
)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read')
    or not exists (
      select 1 from public.users u join public.school_memberships m on m.user_id=u.id
      where u.auth_user_id=auth.uid() and u.status='active'
        and m.school_id=p_school_id and m.status='active'
        and m.role in ('school_owner','school_admin')
    ) then
    raise exception 'Only school owners and administrators can view class teacher assignments';
  end if;
  return query
    select a.id,a.academic_year_id,c.id,c.name,c.stream,m.id,u.full_name,u.email,a.status
    from public.school_class_teacher_assignments a
    join public.school_classes c on c.school_id=a.school_id and c.id=a.class_id
      and c.academic_year_id=a.academic_year_id
    join public.school_memberships m on m.school_id=a.school_id and m.id=a.membership_id
    join public.users u on u.id=m.user_id and u.status='active'
    where a.school_id=p_school_id
      and (p_academic_year_id is null or a.academic_year_id=p_academic_year_id)
    order by c.name,u.full_name;
end;
$function$;

create or replace function public.set_school_class_teacher(
  p_school_id uuid,
  p_academic_year_id uuid,
  p_class_id uuid,
  p_membership_id uuid,
  p_assigned boolean default true
)
returns jsonb
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; assignment_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write')
    or not exists (
      select 1 from public.users u join public.school_memberships m on m.user_id=u.id
      where u.auth_user_id=auth.uid() and u.status='active'
        and m.school_id=p_school_id and m.status='active'
        and m.role in ('school_owner','school_admin')
    ) then
    raise exception 'Only school owners and administrators can manage class teacher assignments';
  end if;
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if not exists (
    select 1 from public.school_classes c
    join public.academic_years y on y.school_id=c.school_id and y.id=c.academic_year_id
    where c.school_id=p_school_id and c.id=p_class_id
      and c.academic_year_id=p_academic_year_id and c.status='active'
      and y.status='active'
  ) then raise exception 'Select an active class in the selected academic year'; end if;
  if not exists (
    select 1 from public.school_memberships m
    join public.users u on u.id=m.user_id and u.status='active'
    where m.school_id=p_school_id and m.id=p_membership_id
      and m.status='active' and m.role='teacher'
  ) then raise exception 'Select an active teacher from this school'; end if;

  if coalesce(p_assigned,false) then
    insert into public.school_class_teacher_assignments(
      school_id,academic_year_id,class_id,membership_id,assigned_by,status
    ) values(p_school_id,p_academic_year_id,p_class_id,p_membership_id,actor_id,'active')
    on conflict (school_id,academic_year_id,class_id,membership_id)
    do update set status='active',assigned_by=actor_id,updated_at=now()
    returning id into assignment_id;
  else
    if exists (
      select 1 from public.schedule_entries e
      join public.school_schedules s on s.school_id=e.school_id and s.id=e.schedule_id
      where e.school_id=p_school_id and e.class_id=p_class_id
        and e.teacher_membership_id=p_membership_id
        and s.academic_year_id=p_academic_year_id and s.status<>'archived'
    ) then
      raise exception 'This teacher is still assigned in a timetable. Update the timetable first.';
    end if;
    update public.school_class_teacher_assignments a
      set status='inactive',updated_at=now()
      where a.school_id=p_school_id and a.academic_year_id=p_academic_year_id
        and a.class_id=p_class_id and a.membership_id=p_membership_id
      returning a.id into assignment_id;
  end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when coalesce(p_assigned,false) then 'school.class_teacher.assigned' else 'school.class_teacher.unassigned' end,
    'school_class_teacher_assignment',assignment_id,
    jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,'membership_id',p_membership_id));
  return jsonb_build_object('assigned',coalesce(p_assigned,false),'assignment_id',assignment_id);
end;
$function$;

create or replace function public.get_my_teaching_classes(p_school_id uuid)
returns table(class_id uuid,class_name text,stream text,academic_year_id uuid,academic_year_name text)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'attendance:read')
    or not private.current_user_is_school_teacher(p_school_id) then
    raise exception 'Teacher attendance access is required';
  end if;
  return query
    select c.id,c.name,c.stream,c.academic_year_id,y.name
    from public.users u
    join public.school_memberships m on m.user_id=u.id
    join public.school_class_teacher_assignments a on a.school_id=m.school_id
      and a.membership_id=m.id and a.status='active'
    join public.school_classes c on c.school_id=a.school_id and c.id=a.class_id
      and c.academic_year_id=a.academic_year_id and c.status='active'
    join public.academic_years y on y.school_id=c.school_id and y.id=c.academic_year_id and y.status='active'
    where u.auth_user_id=auth.uid() and u.status='active'
      and m.school_id=p_school_id and m.status='active' and m.role='teacher'
    order by c.name,c.stream;
end;
$function$;

-- Link timetable teacher selections to real school memberships; keep teacher_name as a historical display snapshot.
create trigger schedule_entries_validate_teacher_assignment
before insert or update of teacher_membership_id,school_id,class_id,schedule_id
on public.schedule_entries
for each row execute function public.set_updated_at();

create or replace function public.validate_schedule_entry_teacher()
returns trigger language plpgsql
security definer
set search_path to public,pg_temp
as $function$
declare schedule_year uuid;
begin
  if new.teacher_membership_id is null then return new; end if;
  select s.academic_year_id into schedule_year
  from public.school_schedules s
  where s.school_id=new.school_id and s.id=new.schedule_id;
  if schedule_year is null or not exists (
    select 1 from public.school_memberships m
    join public.users u on u.id=m.user_id and u.status='active'
    where m.school_id=new.school_id and m.id=new.teacher_membership_id
      and m.status='active' and m.role='teacher'
  ) then raise exception 'Select an active teacher from this school'; end if;
  if not exists (
    select 1 from public.school_classes c where c.school_id=new.school_id
      and c.id=new.class_id and c.academic_year_id=schedule_year and c.status='active'
  ) then raise exception 'The timetable class does not belong to its academic year'; end if;
  insert into public.school_class_teacher_assignments(
    school_id,academic_year_id,class_id,membership_id,assigned_by,status
  )
  select new.school_id,schedule_year,new.class_id,new.teacher_membership_id,
    (select u.id from public.users u where u.auth_user_id=auth.uid() and u.status='active'),'active'
  on conflict (school_id,academic_year_id,class_id,membership_id)
  do update set status='active',updated_at=now();
  return new;
end;
$function$;
drop trigger if exists schedule_entries_validate_teacher_assignment on public.schedule_entries;
create trigger schedule_entries_validate_teacher_assignment
before insert or update of teacher_membership_id,school_id,class_id,schedule_id
on public.schedule_entries
for each row execute function public.validate_schedule_entry_teacher();

-- Make the existing timetable conflict guard compare linked teacher identities, not only typed names.
create or replace function public.enforce_schedule_entry_integrity()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
declare v_schedule public.school_schedules%rowtype;
begin
  if tg_op = 'DELETE' then
    select * into v_schedule from public.school_schedules
    where id = old.schedule_id and school_id = old.school_id for update;
    if not found then return old; end if;
  else
    if tg_op = 'UPDATE' and (
      new.schedule_id is distinct from old.schedule_id
      or new.school_id is distinct from old.school_id
    ) then
      raise exception 'A lesson cannot be moved to another schedule or school; create a new lesson instead';
    end if;
    select * into v_schedule from public.school_schedules
    where id = new.schedule_id and school_id = new.school_id for update;
  end if;
  if not found then raise exception 'The parent schedule could not be found for this lesson'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_schedule.school_id::text, 0));
  if v_schedule.status <> 'draft' then
    raise exception 'Only draft schedules can have lessons added, changed, or removed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.school_id <> v_schedule.school_id then
    raise exception 'A lesson must belong to the same school as its schedule';
  end if;
  if exists (
    select 1 from public.schedule_entries other_entry
    join public.school_schedules other_schedule
      on other_schedule.id = other_entry.schedule_id and other_schedule.school_id = other_entry.school_id
    where other_entry.school_id = new.school_id
      and other_entry.id is distinct from new.id
      and other_schedule.status <> 'archived'
      and other_entry.day_of_week = new.day_of_week
      and other_entry.start_time < new.end_time and other_entry.end_time > new.start_time
      and (v_schedule.effective_from is null or other_schedule.effective_to is null or v_schedule.effective_from <= other_schedule.effective_to)
      and (other_schedule.effective_from is null or v_schedule.effective_to is null or other_schedule.effective_from <= v_schedule.effective_to)
      and (
        other_entry.class_id = new.class_id
        or (new.teacher_membership_id is not null and other_entry.teacher_membership_id=new.teacher_membership_id)
        or (new.teacher_membership_id is null and other_entry.teacher_membership_id is null
          and nullif(btrim(new.teacher_name),'') is not null
          and lower(btrim(other_entry.teacher_name))=lower(btrim(new.teacher_name)))
        or (nullif(btrim(new.room), '') is not null and lower(btrim(other_entry.room)) = lower(btrim(new.room)))
      )
  ) then
    raise exception 'Timetable conflict: this class, teacher, or room is already assigned during an overlapping time and effective date range'
      using errcode = '23P01';
  end if;
  return new;
end;
$$;

-- Timetable structure and teacher assignments are managed only by school owners/admins.
drop policy if exists school_schedules_admin_insert on public.school_schedules;
create policy school_schedules_admin_insert on public.school_schedules
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));
drop policy if exists school_schedules_admin_update on public.school_schedules;
create policy school_schedules_admin_update on public.school_schedules
for update to authenticated
using (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id))
with check (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));
drop policy if exists school_schedules_admin_delete on public.school_schedules;
create policy school_schedules_admin_delete on public.school_schedules
for delete to authenticated
using (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));

drop policy if exists schedule_entries_admin_insert on public.schedule_entries;
create policy schedule_entries_admin_insert on public.schedule_entries
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));
drop policy if exists schedule_entries_admin_update on public.schedule_entries;
create policy schedule_entries_admin_update on public.schedule_entries
for update to authenticated
using (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id))
with check (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));
drop policy if exists schedule_entries_admin_delete on public.schedule_entries;
create policy schedule_entries_admin_delete on public.schedule_entries
for delete to authenticated
using (private.has_school_permission(school_id,'academics:write') and private.current_user_is_school_admin(school_id));

create or replace function public.protect_school_schedule_lifecycle()
returns trigger language plpgsql
set search_path = public, pg_temp
as $
begin
  if tg_op = 'INSERT' then
    if new.status is distinct from 'draft' then
      raise exception 'New schedules must start as drafts';
    end if;
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(old.school_id::text, 0));
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Only draft schedules can be deleted; published schedules must be archived';
    end if;
    return old;
  end if;

  if old.status = 'archived' then raise exception 'Archived schedules are immutable'; end if;
  if old.status = 'published' then
    if new.status not in ('published', 'archived') then raise exception 'A published schedule cannot be returned to draft'; end if;
    if new.name is distinct from old.name or new.schedule_type is distinct from old.schedule_type
      or new.academic_year_id is distinct from old.academic_year_id
      or new.effective_from is distinct from old.effective_from or new.effective_to is distinct from old.effective_to then
      raise exception 'A published schedule cannot be edited; create a new draft schedule instead';
    end if;
    return new;
  end if;

  if new.status = 'published' then
    if not exists (select 1 from public.schedule_entries e where e.school_id=new.school_id and e.schedule_id=new.id) then
      raise exception 'Add at least one lesson before publishing a schedule';
    end if;
    if exists (
      select 1 from public.schedule_entries e
      join public.school_schedules other_schedule
        on other_schedule.school_id=e.school_id and other_schedule.id<>new.id
      join public.schedule_entries other_entry
        on other_entry.school_id=e.school_id and other_entry.day_of_week=e.day_of_week
        and other_entry.start_time<e.end_time and other_entry.end_time>e.start_time
      where e.school_id=new.school_id and e.schedule_id=new.id and other_entry.id<>e.id
        and other_schedule.id=other_entry.schedule_id and other_schedule.status<>'archived'
        and (new.effective_from is null or other_schedule.effective_to is null or new.effective_from<=other_schedule.effective_to)
        and (other_schedule.effective_from is null or new.effective_to is null or other_schedule.effective_from<=new.effective_to)
        and (
          e.class_id=other_entry.class_id
          or (e.teacher_membership_id is not null and e.teacher_membership_id=other_entry.teacher_membership_id)
          or (e.teacher_membership_id is null and other_entry.teacher_membership_id is null
            and nullif(btrim(e.teacher_name),'') is not null
            and lower(btrim(other_entry.teacher_name))=lower(btrim(e.teacher_name)))
          or (nullif(btrim(e.room),'') is not null and lower(btrim(other_entry.room))=lower(btrim(e.room)))
        )
    ) then
      raise exception 'Cannot publish: a class, teacher, or room has a conflict with another schedule covering overlapping dates'
        using errcode='23P01';
    end if;
  end if;
  return new;
end;
$;

-- RLS helpers restrict teacher reads to assigned classes and their currently enrolled students.
drop policy if exists school_classes_authenticated_admin_read on public.school_classes;
create policy school_classes_authenticated_admin_read on public.school_classes
for select to authenticated
using (private.current_user_can_read_class(school_id,id));

drop policy if exists students_authenticated_admin_read on public.students;
create policy students_authenticated_admin_read on public.students
for select to authenticated
using (private.current_user_can_read_student(school_id,id));

drop policy if exists class_enrolments_authenticated_admin_read on public.class_enrolments;
create policy class_enrolments_authenticated_admin_read on public.class_enrolments
for select to authenticated
using (
  private.has_school_permission(school_id,'students:read')
  and (not private.current_user_is_school_teacher(school_id)
    or private.current_user_has_class_teacher_assignment(school_id,class_id))
);

drop policy if exists student_guardians_authenticated_admin_read on public.student_guardians;
create policy student_guardians_authenticated_admin_read on public.student_guardians
for select to authenticated
using (private.current_user_can_read_student(school_id,student_id));

drop policy if exists guardians_authenticated_admin_read on public.guardians;
create policy guardians_authenticated_admin_read on public.guardians
for select to authenticated
using (
  private.has_school_permission(school_id,'students:read')
  and (not private.current_user_is_school_teacher(school_id)
    or exists (
      select 1 from public.student_guardians sg
      where sg.school_id=guardians.school_id and sg.guardian_id=guardians.id
        and private.current_user_can_read_student(sg.school_id,sg.student_id)
    ))
);

drop policy if exists schedule_entries_active_member_read on public.schedule_entries;
create policy schedule_entries_active_member_read on public.schedule_entries
for select to authenticated
using (
  private.has_school_permission(school_id,'academics:read')
  and (not private.current_user_is_school_teacher(school_id)
    or private.current_user_has_class_teacher_assignment(school_id,class_id))
);

drop policy if exists school_schedules_active_member_read on public.school_schedules;
create policy school_schedules_active_member_read on public.school_schedules
for select to authenticated
using (
  private.has_school_permission(school_id,'academics:read')
  and (not private.current_user_is_school_teacher(school_id)
    or exists (
      select 1 from public.schedule_entries e
      where e.school_id=school_schedules.school_id and e.schedule_id=school_schedules.id
        and private.current_user_has_class_teacher_assignment(e.school_id,e.class_id)
    ))
);

-- Guard security-definer attendance RPCs: a teacher must be assigned to the requested class.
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
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,p_class_id) then
    raise exception 'You are not assigned to this class';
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
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,p_class_id) then
    raise exception 'You are not assigned to this class';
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
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,p_class_id) then
    raise exception 'You are not assigned to this class';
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


revoke all on function private.current_user_is_school_admin(uuid) from public,anon;
grant execute on function private.current_user_is_school_admin(uuid) to authenticated;
revoke all on function private.current_user_is_school_teacher(uuid) from public,anon;
grant execute on function private.current_user_is_school_teacher(uuid) to authenticated;
revoke all on function private.current_user_has_class_teacher_assignment(uuid,uuid) from public,anon;
grant execute on function private.current_user_has_class_teacher_assignment(uuid,uuid) to authenticated;
revoke all on function private.current_user_can_read_class(uuid,uuid) from public,anon;
grant execute on function private.current_user_can_read_class(uuid,uuid) to authenticated;
revoke all on function private.current_user_can_read_student(uuid,uuid) from public,anon;
grant execute on function private.current_user_can_read_student(uuid,uuid) to authenticated;
revoke all on function public.get_school_class_teacher_assignments(uuid,uuid) from public,anon;
revoke all on function public.set_school_class_teacher(uuid,uuid,uuid,uuid,boolean) from public,anon;
revoke all on function public.get_my_teaching_classes(uuid) from public,anon;
grant execute on function public.get_school_class_teacher_assignments(uuid,uuid) to authenticated;
grant execute on function public.set_school_class_teacher(uuid,uuid,uuid,uuid,boolean) to authenticated;
grant execute on function public.get_my_teaching_classes(uuid) to authenticated;
revoke all on function public.validate_schedule_entry_teacher() from public,anon,authenticated;
revoke all on function public.enforce_schedule_entry_integrity() from public,anon,authenticated;
