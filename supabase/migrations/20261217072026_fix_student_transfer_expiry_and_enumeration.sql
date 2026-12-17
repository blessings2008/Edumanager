-- Correct transfer expiry persistence and prevent student-ID enumeration.
-- This migration changes database routines only; it does not alter existing records.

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

  select u.id into actor_profile_id
  from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';

  if actor_profile_id is null then
    raise exception 'An active EduManager profile is required';
  end if;

  select s.id, s.school_id
  into student_record_id, source_id
  from public.students s
  where upper(btrim(s.student_id_number)) = upper(btrim(p_student_id_number));

  -- Use the same response for unknown IDs and callers without source-school
  -- permission so this RPC cannot be used to enumerate student identifiers.
  if student_record_id is null then
    raise exception 'Student was not found or you are not authorised to initiate this transfer';
  end if;

  if not exists (
    select 1
    from public.school_memberships m
    where m.user_id = actor_profile_id
      and m.school_id = source_id
      and m.status = 'active'
      and m.role in ('school_owner', 'school_admin')
  ) or not private.has_school_permission(source_id, 'students:write') then
    raise exception 'Student was not found or you are not authorised to initiate this transfer';
  end if;

  select s.id into destination_id
  from public.schools s
  where s.school_number = btrim(p_destination_school_number)
    and s.status = 'active';

  if destination_id is null then
    raise exception 'Destination school number was not found';
  end if;
  if destination_id = source_id then
    raise exception 'The destination must be a different school';
  end if;

  update public.student_transfer_requests r
  set status = 'cancelled'
  where r.student_id = student_record_id and r.status = 'pending';

  new_code := 'TR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into public.student_transfer_requests(
    student_id, source_school_id, destination_school_id,
    transfer_code, requested_by, expires_at
  ) values (
    student_record_id, source_id, destination_id,
    new_code, actor_profile_id, expiry
  );

  return query select new_code, expiry;
end;
$function$;

create or replace function public.accept_student_transfer(p_transfer_code text)
returns table(
  student_id_number text,
  student_name text,
  source_school_name text,
  transfer_status text
)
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

  select u.id into actor_profile_id
  from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';

  if actor_profile_id is null then
    raise exception 'An active EduManager profile is required';
  end if;

  select *
  into request_row
  from public.student_transfer_requests r
  where r.transfer_code = upper(btrim(p_transfer_code))
  for update;

  if request_row.id is null then
    raise exception 'Transfer reference was not found';
  end if;

  if not exists (
    select 1
    from public.school_memberships m
    where m.user_id = actor_profile_id
      and m.school_id = request_row.destination_school_id
      and m.status = 'active'
      and m.role in ('school_owner', 'school_admin')
  ) or not private.has_school_permission(request_row.destination_school_id, 'students:write') then
    raise exception 'Only school owners or administrators with student write permission can accept this transfer';
  end if;

  if request_row.status <> 'pending' then
    raise exception 'This transfer request is no longer pending';
  end if;

  if request_row.expires_at <= now() then
    update public.student_transfer_requests
    set status = 'expired'
    where id = request_row.id;

    -- Return an explicit expired result instead of raising after the UPDATE.
    -- An exception would roll back the status change in PostgreSQL.
    return query
    select s.student_id_number,
           concat_ws(' ', s.first_name, s.other_names, s.last_name),
           source.name,
           'expired'::text
    from public.students s
    join public.schools source on source.id = request_row.source_school_id
    where s.id = request_row.student_id;
    return;
  end if;

  update public.student_transfer_requests
  set status = 'accepted',
      accepted_by = actor_profile_id,
      accepted_at = now()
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
