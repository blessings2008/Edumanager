-- Parent-selected PIN setup.
-- The existing school-issued random code becomes a one-time activation credential.
-- After setup, only the keyed PIN digest remains in parent_access_codes.code_hash.
-- The PIN is HMAC-SHA256 digested by the API using its server-only Supabase secret key.
-- No raw PIN or activation code is stored in the database.

create or replace function public.set_parent_pin(
  p_student_id_number text,
  p_activation_hash text,
  p_pin_hash text,
  p_attempt_key text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  attempt_row public.parent_portal_attempts%rowtype;
  matched_code_id uuid;
  next_attempts integer;
begin
  if p_student_id_number is null or length(btrim(p_student_id_number)) < 1
    or length(btrim(p_student_id_number)) > 80
    or p_activation_hash is null or p_activation_hash !~ '^[0-9a-f]{64}$'
    or p_pin_hash is null or p_pin_hash !~ '^[0-9a-f]{64}$'
    or p_attempt_key is null or p_attempt_key !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  insert into public.parent_portal_attempts(attempt_key)
  values (p_attempt_key)
  on conflict (attempt_key) do nothing;

  select * into attempt_row
  from public.parent_portal_attempts
  where attempt_key = p_attempt_key
  for update;

  if attempt_row.blocked_until is not null and attempt_row.blocked_until > now() then
    return false;
  end if;

  if attempt_row.window_started_at < now() - interval '15 minutes' then
    update public.parent_portal_attempts
    set attempts = 0, window_started_at = now(), blocked_until = null, updated_at = now()
    where attempt_key = p_attempt_key;
  end if;

  select pac.id into matched_code_id
  from public.parent_access_codes pac
  join public.students s on s.id = pac.student_id and s.school_id = pac.school_id
  join public.student_guardians sg on sg.student_id = s.id
    and sg.guardian_id = pac.guardian_id and sg.school_id = s.school_id
  join public.guardians g on g.id = sg.guardian_id and g.school_id = sg.school_id
  join public.schools sc on sc.id = s.school_id
  where s.student_id_number = btrim(p_student_id_number)
    and s.status = 'active'
    and g.id = pac.guardian_id
    and sc.status = 'active'
    and pac.status = 'active'
    and pac.code_hash = p_activation_hash
  limit 1
  for update of pac;

  if matched_code_id is null then
    update public.parent_portal_attempts
    set attempts = case
          when window_started_at < now() - interval '15 minutes' then 1
          else attempts + 1
        end,
        window_started_at = case
          when window_started_at < now() - interval '15 minutes' then now()
          else window_started_at
        end,
        blocked_until = case
          when (case when window_started_at < now() - interval '15 minutes' then 1 else attempts + 1 end) >= 5
            then now() + interval '15 minutes'
          else null
        end,
        updated_at = now()
    where attempt_key = p_attempt_key;
    return false;
  end if;

  update public.parent_access_codes
  set code_hash = p_pin_hash, last_used_at = now()
  where id = matched_code_id and status = 'active';

  update public.parent_portal_attempts
  set attempts = 0, blocked_until = null, window_started_at = now(), updated_at = now()
  where attempt_key = p_attempt_key;

  return true;
end;
$function$;

revoke all on function public.set_parent_pin(text,text,text,text) from public, anon, authenticated;
grant execute on function public.set_parent_pin(text,text,text,text) to service_role;
