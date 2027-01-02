-- Require a recorded reason whenever published assessment results are reopened.
-- School management permission remains the authority for this action.
drop function if exists public.reopen_school_assessment(uuid,uuid);

create function public.reopen_school_assessment(
  p_school_id uuid,
  p_assessment_id uuid,
  p_reason text
) returns void
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  clean_reason text := btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'Only school management can reopen published results';
  end if;
  if length(clean_reason)<10 or length(clean_reason)>1000 then
    raise exception 'Enter a reason of between 10 and 1000 characters before reopening results';
  end if;
  select u.id into actor_id
  from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  update public.school_assessments
  set status='draft',published_at=null,updated_by=actor_id,updated_at=now()
  where id=p_assessment_id and school_id=p_school_id and status='published';
  if not found then raise exception 'Published assessment not found'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(
    p_school_id,actor_id,'school.assessment.results.reopened','school_assessment',
    p_assessment_id,jsonb_build_object('reason',clean_reason)
  );
end;
$function$;

revoke all on function public.reopen_school_assessment(uuid,uuid,text) from public,anon;
grant execute on function public.reopen_school_assessment(uuid,uuid,text) to authenticated;
