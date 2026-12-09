-- Permission-checked guardian maintenance for a student's school-scoped contacts.
-- Browser roles receive no direct write grants on guardian tables.
create or replace function private.save_student_guardians(
  p_school_id uuid,
  p_student_id uuid,
  p_guardians jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $function$
declare
  actor_user_id uuid;
  guardian_item jsonb;
  v_guardian_id uuid;
  saved_ids uuid[] := array[]::uuid[];
  saved_count integer := 0;
  primary_count integer := 0;
  guardian_name text;
  guardian_relationship text;
  guardian_phone text;
  guardian_email text;
  make_primary boolean;
  allow_sms boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required';
  end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'students:write') then
    raise exception 'You do not have permission to manage student guardians';
  end if;
  if p_guardians is null or jsonb_typeof(p_guardians) <> 'array'
    or jsonb_array_length(p_guardians) > 6 then
    raise exception 'Provide a valid guardian list (maximum six contacts)';
  end if;
  perform 1 from public.students s
  where s.id = p_student_id and s.school_id = p_school_id
  for update;
  if not found then
    raise exception 'Student record was not found in this school';
  end if;

  select count(*) into primary_count
  from jsonb_array_elements(p_guardians) item
  where coalesce((item->>'is_primary')::boolean, false);
  if jsonb_array_length(p_guardians) > 0 and primary_count <> 1 then
    raise exception 'Select exactly one primary parent or guardian';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_guardians) item
    where nullif(btrim(item->>'full_name'), '') is null
       or nullif(btrim(item->>'relationship'), '') is null
       or (item ? 'guardian_id' and nullif(item->>'guardian_id','') is not null
           and (item->>'guardian_id') !~* '^[0-9a-f-]{36}$')
  ) then
    raise exception 'Each guardian needs a name and relationship';
  end if;
  if (
    select count(*) <> count(distinct item->>'guardian_id')
    from jsonb_array_elements(p_guardians) item
    where nullif(item->>'guardian_id','') is not null
  ) then
    raise exception 'A guardian cannot be listed more than once';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_guardians) item
    where nullif(item->>'guardian_id','') is not null
      and not exists (
        select 1 from public.student_guardians sg
        where sg.school_id=p_school_id and sg.student_id=p_student_id
          and sg.guardian_id=(item->>'guardian_id')::uuid
      )
  ) then
    raise exception 'A selected guardian is not linked to this student';
  end if;

  -- Clear the primary flag first so the partial unique index remains valid
  -- while an existing primary contact is replaced.
  update public.student_guardians
  set is_primary=false
  where school_id=p_school_id and student_id=p_student_id;

  for guardian_item in select value from jsonb_array_elements(p_guardians)
  loop
    guardian_name := btrim(guardian_item->>'full_name');
    guardian_relationship := btrim(guardian_item->>'relationship');
    guardian_phone := nullif(btrim(guardian_item->>'phone'),'');
    guardian_email := nullif(btrim(guardian_item->>'email'),'');
    make_primary := coalesce((guardian_item->>'is_primary')::boolean,false);
    allow_sms := coalesce((guardian_item->>'can_receive_sms')::boolean,false);
    v_guardian_id := nullif(guardian_item->>'guardian_id','')::uuid;

    if v_guardian_id is null then
      insert into public.guardians(school_id,full_name,phone,email)
      values(p_school_id,guardian_name,guardian_phone,guardian_email)
      returning id into v_guardian_id;
      insert into public.student_guardians(
        school_id,student_id,guardian_id,relationship,is_primary,can_receive_sms
      ) values (
        p_school_id,p_student_id,v_guardian_id,guardian_relationship,make_primary,allow_sms
      );
    else
      update public.guardians
      set full_name=guardian_name,phone=guardian_phone,email=guardian_email
      where id=v_guardian_id and school_id=p_school_id;
      update public.student_guardians
      set relationship=guardian_relationship,is_primary=make_primary,can_receive_sms=allow_sms
      where school_id=p_school_id and student_id=p_student_id and student_guardians.guardian_id=v_guardian_id;
    end if;
    saved_ids := array_append(saved_ids,v_guardian_id);
    saved_count := saved_count+1;
  end loop;

  -- Revoke parent access before unlinking removed contacts. Guardian rows are
  -- retained for audit/history and are never deleted by this operation.
  update public.parent_access_codes pac
  set status='revoked',revoked_at=now()
  where pac.school_id=p_school_id and pac.student_id=p_student_id
    and pac.status='active'
    and not (pac.guardian_id = any(saved_ids));

  update public.parent_portal_sessions ps
  set revoked_at=now()
  where ps.school_id=p_school_id and ps.student_id=p_student_id
    and ps.revoked_at is null
    and not (ps.guardian_id = any(saved_ids));

  delete from public.student_guardians sg
  where sg.school_id=p_school_id and sg.student_id=p_student_id
    and not (sg.guardian_id = any(saved_ids));

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(
    p_school_id,actor_user_id,'student.guardians.updated','student',p_student_id,
    jsonb_build_object('guardian_count',saved_count)
  );

  return jsonb_build_object('saved',true,'guardian_count',saved_count);
end;
$function$;

revoke all on function private.save_student_guardians(uuid,uuid,jsonb) from public, anon;
grant execute on function private.save_student_guardians(uuid,uuid,jsonb) to authenticated;

-- Keep the callable RPC in public as an invoker-only wrapper. The privileged
-- implementation lives in the non-exposed private schema.
create or replace function public.save_student_guardians(
  p_school_id uuid,
  p_student_id uuid,
  p_guardians jsonb
)
returns jsonb
language sql
security invoker
set search_path = public, private, pg_temp
as $wrapper$
  select private.save_student_guardians(p_school_id,p_student_id,p_guardians);
$wrapper$;

revoke all on function public.save_student_guardians(uuid,uuid,jsonb) from public, anon;
grant execute on function public.save_student_guardians(uuid,uuid,jsonb) to authenticated;
