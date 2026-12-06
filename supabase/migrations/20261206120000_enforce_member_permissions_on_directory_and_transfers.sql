-- Enforce member-level permissions on school directory and transfer RPCs.
-- The frontend already hides these actions when permissions are revoked; these checks
-- make the same rules authoritative at the database boundary.

create or replace function private.list_school_people(p_school_id uuid)
returns table(
  record_type text, id uuid, user_id uuid, email text, full_name text,
  role text, status text, created_at timestamptz, expires_at timestamptz,
  permissions text[], role_permissions text[]
)
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare actor_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'users:manage') then
    raise exception 'You do not have permission to view this school directory';
  end if;

  return query
    select 'member'::text, m.id, m.user_id, u.email, u.full_name,
      m.role, m.status, m.created_at, null::timestamptz,
      private.school_member_effective_permissions(m.school_id,m.user_id),
      private.school_role_permissions(m.role)
    from public.school_memberships m
    join public.users u on u.id = m.user_id
    where m.school_id = p_school_id
    union all
    select 'invitation'::text, i.id, i.accepted_user_id, i.email, null::text,
      i.role,
      case when i.status = 'pending' and i.expires_at <= now() then 'expired' else i.status end,
      i.created_at, i.expires_at,
      private.school_role_permissions(i.role),
      private.school_role_permissions(i.role)
    from public.school_invitations i
    where i.school_id = p_school_id and i.status <> 'accepted'
    order by 8 desc;
end;
$function$;

create or replace function public.initiate_student_transfer(
  p_student_id_number text,
  p_destination_school_number text
)
returns table(transfer_code text, expires_at timestamptz)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  actor_id uuid := auth.uid();
  actor_profile_id uuid;
  source_id uuid;
  destination_id uuid;
  student_record_id uuid;
  new_code text;
  expiry timestamptz := now() + interval '14 days';
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select s.id, s.school_id into student_record_id, source_id
  from public.students s
  where upper(btrim(s.student_id_number)) = upper(btrim(p_student_id_number));

  if student_record_id is null then raise exception 'Student ID was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = source_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) or not private.has_school_permission(source_id, 'students:write') then
    raise exception 'Only school owners or administrators with student write permission can initiate a transfer';
  end if;

  select id into destination_id from public.schools
  where school_number = btrim(p_destination_school_number) and status = 'active';
  if destination_id is null then raise exception 'Destination school number was not found'; end if;
  if destination_id = source_id then raise exception 'The destination must be a different school'; end if;

  update public.student_transfer_requests r
  set status = 'cancelled'
  where r.student_id = student_record_id and r.status = 'pending';

  new_code := 'TR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into public.student_transfer_requests(
    student_id, source_school_id, destination_school_id, transfer_code, requested_by, expires_at
  ) values(student_record_id, source_id, destination_id, new_code, actor_profile_id, expiry);

  return query select new_code, expiry;
end;
$function$;

create or replace function public.accept_student_transfer(p_transfer_code text)
returns table(student_id_number text, student_name text, source_school_name text, transfer_status text)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  actor_id uuid := auth.uid();
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select * into request_row
  from public.student_transfer_requests r
  where r.transfer_code = upper(btrim(p_transfer_code))
  for update;

  if request_row.id is null then raise exception 'Transfer reference was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = request_row.destination_school_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) or not private.has_school_permission(request_row.destination_school_id, 'students:write') then
    raise exception 'Only school owners or administrators with student write permission can accept this transfer';
  end if;
  if request_row.status <> 'pending' then raise exception 'This transfer request is no longer pending'; end if;
  if request_row.expires_at <= now() then
    update public.student_transfer_requests set status = 'expired' where id = request_row.id;
    raise exception 'This transfer reference has expired';
  end if;

  update public.student_transfer_requests
  set status = 'accepted', accepted_by = actor_profile_id, accepted_at = now()
  where id = request_row.id;

  return query
  select s.student_id_number,
         concat_ws(' ', s.first_name, s.other_names, s.last_name),
         source.name,
         'accepted'::text
  from public.students s
  join public.schools source on source.id = request_row.source_school_id
  where s.id = request_row.student_id;
end;
$function$;

create or replace function public.decline_student_transfer(p_transfer_code text)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
begin
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select * into request_row from public.student_transfer_requests
  where transfer_code = upper(btrim(p_transfer_code)) for update;
  if request_row.id is null then raise exception 'Transfer reference was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = request_row.destination_school_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) or not private.has_school_permission(request_row.destination_school_id, 'students:write') then
    raise exception 'Only school owners or administrators with student write permission can decline this transfer';
  end if;
  if request_row.status <> 'pending' then raise exception 'This transfer request is no longer pending'; end if;
  update public.student_transfer_requests set status='declined', declined_by=actor_profile_id, declined_at=now()
  where id=request_row.id;
  return true;
end;
$function$;

create or replace function public.verify_student_id_for_school(p_school_id uuid, p_student_id_number text)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select private.has_school_permission(p_school_id, 'students:read')
    and exists (
      select 1
      from public.users u
      join public.school_memberships m on m.user_id = u.id
      join public.students s on s.school_id = m.school_id
      where u.auth_user_id = auth.uid()
        and u.status = 'active'
        and m.school_id = p_school_id
        and m.status = 'active'
        and s.student_id_number = upper(btrim(p_student_id_number))
    );
$function$;
