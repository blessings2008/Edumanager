-- Staff directory profiles and school-scoped leave management.
create table public.school_staff_profiles (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  membership_id uuid not null,
  employee_number text,
  job_title text,
  department text,
  employment_type text not null default 'full_time'
    check (employment_type in ('full_time','part_time','contract','volunteer')),
  employment_status text not null default 'active'
    check (employment_status in ('active','on_leave','ended')),
  start_date date,
  end_date date,
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_staff_profiles_school_id_unique unique (school_id,id),
  constraint school_staff_profiles_membership_unique unique (school_id,membership_id),
  constraint school_staff_profiles_dates_check check (end_date is null or start_date is null or end_date>=start_date),
  constraint school_staff_profiles_ended_date_check check (employment_status<>'ended' or end_date is not null),
  constraint school_staff_profiles_membership_same_school_fk
    foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict
);
create unique index school_staff_profiles_employee_number_unique_idx
  on public.school_staff_profiles(school_id,upper(employee_number))
  where employee_number is not null and btrim(employee_number)<>'';
create index school_staff_profiles_school_status_idx
  on public.school_staff_profiles(school_id,employment_status,department);

create table public.school_staff_leave_requests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  membership_id uuid not null,
  leave_type text not null check (leave_type in ('annual','sick','compassionate','unpaid','maternity','paternity','other')),
  start_date date not null,
  end_date date not null,
  reason text not null check (length(btrim(reason)) between 5 and 1000),
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  review_note text,
  reviewed_by uuid references public.users(id) on delete restrict,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_staff_leave_requests_school_id_unique unique (school_id,id),
  constraint school_staff_leave_requests_date_order check (end_date>=start_date),
  constraint school_staff_leave_requests_review_state check (
    (status in ('approved','rejected') and reviewed_by is not null and reviewed_at is not null)
    or (status in ('pending','cancelled') and reviewed_at is null)
  ),
  constraint school_staff_leave_requests_membership_same_school_fk
    foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict
);
create index school_staff_leave_requests_school_status_date_idx
  on public.school_staff_leave_requests(school_id,status,start_date desc);
create index school_staff_leave_requests_membership_date_idx
  on public.school_staff_leave_requests(school_id,membership_id,start_date desc);

alter table public.school_staff_profiles enable row level security;
alter table public.school_staff_leave_requests enable row level security;
revoke all on public.school_staff_profiles,public.school_staff_leave_requests from public,anon,authenticated,service_role;

create trigger school_staff_profiles_set_updated_at
  before update on public.school_staff_profiles
  for each row execute function public.set_updated_at();
create trigger school_staff_leave_requests_set_updated_at
  before update on public.school_staff_leave_requests
  for each row execute function public.set_updated_at();

-- Add read and self-service leave permissions without expanding staff administration rights.
create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $function$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'school_admin' then array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write','notices:read','staff:read','staff:leave:request']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$function$;
revoke all on function private.school_role_permissions(text) from public,anon,authenticated;

create or replace function public.get_school_staff_directory(p_school_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  full_name text,
  email text,
  member_role text,
  member_status text,
  employee_number text,
  job_title text,
  department text,
  employment_type text,
  employment_status text,
  start_date date,
  end_date date
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:read') then
    raise exception 'You do not have permission to view the staff directory';
  end if;

  return query
  select m.id,m.user_id,u.full_name,u.email,m.role,m.status,
    p.employee_number,p.job_title,p.department,p.employment_type,
    p.employment_status,p.start_date,p.end_date
  from public.school_memberships m
  join public.users u on u.id=m.user_id and u.status='active'
  left join public.school_staff_profiles p
    on p.school_id=m.school_id and p.membership_id=m.id
  where m.school_id=p_school_id and m.status in ('active','suspended')
    and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
  order by case m.status when 'active' then 0 else 1 end,m.role,u.full_name;
end;
$function$;

create or replace function public.save_school_staff_profile(
  p_school_id uuid,
  p_membership_id uuid,
  p_employee_number text,
  p_job_title text,
  p_department text,
  p_employment_type text,
  p_employment_status text,
  p_start_date date,
  p_end_date date
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  profile_id uuid;
  clean_employee_number text:=nullif(btrim(coalesce(p_employee_number,'')),'');
  clean_job_title text:=nullif(btrim(coalesce(p_job_title,'')),'');
  clean_department text:=nullif(btrim(coalesce(p_department,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage staff profiles';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.id=p_membership_id and m.school_id=p_school_id
      and m.status in ('active','suspended') and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
  ) then raise exception 'Select an active teacher or staff membership in this school'; end if;
  if clean_employee_number is not null and length(clean_employee_number)>40 then
    raise exception 'Employee number cannot exceed 40 characters';
  end if;
  if clean_job_title is not null and length(clean_job_title)>100 then
    raise exception 'Job title cannot exceed 100 characters';
  end if;
  if clean_department is not null and length(clean_department)>100 then
    raise exception 'Department cannot exceed 100 characters';
  end if;
  if p_employment_type is null or p_employment_type not in ('full_time','part_time','contract','volunteer') then
    raise exception 'Select a valid employment type';
  end if;
  if p_employment_status is null or p_employment_status not in ('active','on_leave','ended') then
    raise exception 'Select a valid employment status';
  end if;
  if p_start_date is not null and p_end_date is not null and p_end_date<p_start_date then
    raise exception 'Employment end date cannot be before the start date';
  end if;
  if p_employment_status='ended' and p_end_date is null then
    raise exception 'An end date is required when employment has ended';
  end if;

  insert into public.school_staff_profiles(
    school_id,membership_id,employee_number,job_title,department,employment_type,
    employment_status,start_date,end_date,created_by,updated_by
  ) values (
    p_school_id,p_membership_id,clean_employee_number,clean_job_title,clean_department,
    p_employment_type,p_employment_status,p_start_date,p_end_date,actor_id,actor_id
  )
  on conflict (school_id,membership_id) do update set
    employee_number=excluded.employee_number,job_title=excluded.job_title,
    department=excluded.department,employment_type=excluded.employment_type,
    employment_status=excluded.employment_status,start_date=excluded.start_date,
    end_date=excluded.end_date,updated_by=actor_id
  returning id into profile_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.profile.updated','school_staff_profile',profile_id,
    jsonb_build_object('membership_id',p_membership_id,'employment_status',p_employment_status));
  return profile_id;
exception
  when unique_violation then raise exception 'That employee number is already used in this school';
end;
$function$;

create or replace function public.submit_staff_leave_request(
  p_school_id uuid,
  p_leave_type text,
  p_start_date date,
  p_end_date date,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  actor_membership_id uuid;
  request_id uuid;
  clean_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:leave:request') then
    raise exception 'You do not have permission to submit staff leave requests';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  select m.id into actor_membership_id from public.school_memberships m
  where m.school_id=p_school_id and m.user_id=actor_id and m.status='active'
    and m.role in ('school_owner','school_admin','teacher','school_staff','staff');
  if actor_membership_id is null then raise exception 'An active school staff membership is required'; end if;
  if p_leave_type is null or p_leave_type not in ('annual','sick','compassionate','unpaid','maternity','paternity','other') then
    raise exception 'Select a valid leave type';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date<p_start_date then
    raise exception 'Enter a valid leave date range';
  end if;
  if length(clean_reason)<5 or length(clean_reason)>1000 then
    raise exception 'Leave reason must be between 5 and 1000 characters';
  end if;
  if exists (
    select 1 from public.school_staff_leave_requests r
    where r.school_id=p_school_id and r.membership_id=actor_membership_id
      and r.status in ('pending','approved')
      and daterange(r.start_date,r.end_date,'[]') && daterange(p_start_date,p_end_date,'[]')
  ) then raise exception 'This request overlaps an existing pending or approved leave period'; end if;

  insert into public.school_staff_leave_requests(school_id,membership_id,leave_type,start_date,end_date,reason)
  values(p_school_id,actor_membership_id,p_leave_type,p_start_date,p_end_date,clean_reason)
  returning id into request_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave_requested','school_staff_leave_request',request_id,
    jsonb_build_object('leave_type',p_leave_type,'start_date',p_start_date,'end_date',p_end_date));
  return request_id;
end;
$function$;

create or replace function public.get_my_staff_leave_requests(p_school_id uuid)
returns table (
  request_id uuid,
  leave_type text,
  start_date date,
  end_date date,
  reason text,
  request_status text,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:leave:request') then
    raise exception 'You do not have permission to view your leave requests';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';

  return query
  select r.id,r.leave_type,r.start_date,r.end_date,r.reason,r.status,r.review_note,r.reviewed_at,r.created_at
  from public.school_staff_leave_requests r
  join public.school_memberships m on m.id=r.membership_id and m.school_id=r.school_id
  where r.school_id=p_school_id and m.user_id=actor_id
  order by r.created_at desc;
end;
$function$;

create or replace function public.get_school_staff_leave_requests(p_school_id uuid)
returns table (
  request_id uuid,
  membership_id uuid,
  staff_name text,
  employee_number text,
  leave_type text,
  start_date date,
  end_date date,
  reason text,
  request_status text,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz,
  is_own boolean
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to review school staff leave requests';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';

  return query
  select r.id,r.membership_id,u.full_name,p.employee_number,r.leave_type,
    r.start_date,r.end_date,r.reason,r.status,r.review_note,r.reviewed_at,r.created_at,(m.user_id=actor_id)
  from public.school_staff_leave_requests r
  join public.school_memberships m on m.id=r.membership_id and m.school_id=r.school_id
  join public.users u on u.id=m.user_id
  left join public.school_staff_profiles p on p.school_id=m.school_id and p.membership_id=m.id
  where r.school_id=p_school_id
  order by case r.status when 'pending' then 0 when 'approved' then 1 else 2 end,r.start_date;
end;
$function$;

create or replace function public.review_staff_leave_request(
  p_school_id uuid,
  p_request_id uuid,
  p_decision text,
  p_review_note text default null
)
returns void
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  target_membership_id uuid;
  clean_note text:=nullif(btrim(coalesce(p_review_note,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to review school staff leave requests';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_decision is null or p_decision not in ('approved','rejected') then
    raise exception 'Select approve or reject';
  end if;
  if clean_note is not null and length(clean_note)>500 then
    raise exception 'Review note cannot exceed 500 characters';
  end if;

  select r.membership_id into target_membership_id
  from public.school_staff_leave_requests r
  where r.id=p_request_id and r.school_id=p_school_id and r.status='pending'
  for update;
  if target_membership_id is null then raise exception 'Pending leave request not found'; end if;
  if exists (
    select 1 from public.school_memberships m
    where m.id=target_membership_id and m.school_id=p_school_id and m.user_id=actor_id
  ) then raise exception 'You cannot approve or reject your own leave request'; end if;

  update public.school_staff_leave_requests
  set status=p_decision,review_note=clean_note,reviewed_by=actor_id,reviewed_at=now(),updated_at=now()
  where id=p_request_id and school_id=p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave.reviewed','school_staff_leave_request',p_request_id,
    jsonb_build_object('decision',p_decision,'review_note',clean_note));
end;
$function$;

create or replace function public.cancel_my_staff_leave_request(
  p_school_id uuid,
  p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:leave:request') then
    raise exception 'You do not have permission to cancel leave requests';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';

  update public.school_staff_leave_requests r
  set status='cancelled',updated_at=now()
  from public.school_memberships m
  where r.id=p_request_id and r.school_id=p_school_id and r.status='pending'
    and m.id=r.membership_id and m.school_id=r.school_id and m.user_id=actor_id;
  if not found then raise exception 'Pending leave request not found'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave.cancelled','school_staff_leave_request',p_request_id,'{}'::jsonb);
end;
$function$;

revoke all on function public.get_school_staff_directory(uuid) from public,anon;
revoke all on function public.save_school_staff_profile(uuid,uuid,text,text,text,text,text,date,date) from public,anon;
revoke all on function public.submit_staff_leave_request(uuid,text,date,date,text) from public,anon;
revoke all on function public.get_my_staff_leave_requests(uuid) from public,anon;
revoke all on function public.get_school_staff_leave_requests(uuid) from public,anon;
revoke all on function public.review_staff_leave_request(uuid,uuid,text,text) from public,anon;
revoke all on function public.cancel_my_staff_leave_request(uuid,uuid) from public,anon;
grant execute on function public.get_school_staff_directory(uuid) to authenticated;
grant execute on function public.save_school_staff_profile(uuid,uuid,text,text,text,text,text,date,date) to authenticated;
grant execute on function public.submit_staff_leave_request(uuid,text,date,date,text) to authenticated;
grant execute on function public.get_my_staff_leave_requests(uuid) to authenticated;
grant execute on function public.get_school_staff_leave_requests(uuid) to authenticated;
grant execute on function public.review_staff_leave_request(uuid,uuid,text,text) to authenticated;
grant execute on function public.cancel_my_staff_leave_request(uuid,uuid) to authenticated;
