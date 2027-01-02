-- A school administrator may manage ordinary school invitations, but only the
-- current school owner may grant administrator access. Keep this consistent with
-- update_school_member_role_role_legacy, which already reserves admin-role changes
-- for the owner.

begin;

create or replace function private.create_school_invitation_role_legacy(
  p_school_id uuid,
  p_email text,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth', 'pg_temp'
as $function$
declare
  actor_id uuid := auth.uid();
  actor_user_id uuid;
  actor_role text;
  normalized_email text := lower(btrim(p_email));
  invitation_id uuid;
  school_name text;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select id into actor_user_id
  from public.users where auth_user_id = actor_id and status = 'active';
  if actor_user_id is null then raise exception 'An active EduManager account is required'; end if;

  if normalized_email is null or position('@' in normalized_email) < 2
    or position('.' in split_part(normalized_email, '@', 2)) < 2 then
    raise exception 'Enter a valid email address';
  end if;
  if p_role is null or p_role not in ('school_owner','school_admin','teacher','staff','student','guardian') then
    raise exception 'Select a valid school role';
  end if;

  select m.role into actor_role
  from public.school_memberships m
  join public.schools s on s.id = m.school_id
  where m.school_id = p_school_id and m.user_id = actor_user_id
    and m.status = 'active' and s.status = 'active';

  if actor_role is null or actor_role not in ('school_owner','school_admin') then
    raise exception 'Only an active school owner or administrator can invite members';
  end if;
  if p_role = 'school_owner' and actor_role <> 'school_owner' then
    raise exception 'Only the current school owner can initiate an ownership transfer';
  end if;
  if p_role = 'school_admin' and actor_role <> 'school_owner' then
    raise exception 'Only the school owner can invite administrators';
  end if;

  if p_role <> 'school_owner' and exists (
    select 1 from public.school_memberships m
    join public.users u on u.id = m.user_id
    where m.school_id = p_school_id and lower(u.email) = normalized_email
      and m.status = 'active'
  ) then
    raise exception 'This person already has active access to the school';
  end if;

  select name into school_name from public.schools where id = p_school_id;
  insert into public.school_invitations(school_id,email,role,invited_by,status,expires_at)
  values(p_school_id,normalized_email,p_role,actor_user_id,'pending',now()+interval '14 days')
  on conflict(school_id,email) where status='pending'
  do update set role=excluded.role,invited_by=excluded.invited_by,
    expires_at=excluded.expires_at,updated_at=now()
  returning id into invitation_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,
    case when p_role='school_owner' then 'school.ownership.transfer_invited' else 'school.member.invited' end,
    'school_invitation',invitation_id,
    jsonb_build_object('email',normalized_email,'role',p_role));

  return jsonb_build_object(
    'invitation_id',invitation_id,'email',normalized_email,
    'role',p_role,'school_name',school_name
  );
end;
$function$;

commit;
