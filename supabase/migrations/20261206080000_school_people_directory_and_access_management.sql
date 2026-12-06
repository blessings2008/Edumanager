-- School people directory and school-scoped membership administration.
-- Role privileges are surfaced from the same role defaults used by the API contracts.
create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    when 'school_admin' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$$;

create or replace function private.list_school_people(p_school_id uuid)
returns table(
  record_type text,
  id uuid,
  user_id uuid,
  email text,
  full_name text,
  role text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  permissions text[]
)
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select id into actor_user_id from public.users where auth_user_id=auth.uid() and status='active';
  if actor_user_id is null or not exists (
    select 1 from public.school_memberships m join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active'
      and m.role in ('school_owner','school_admin') and s.status='active'
  ) then raise exception 'You do not have permission to view this school directory'; end if;

  return query
    select 'member'::text,m.id,m.user_id,u.email,u.full_name,m.role,m.status,m.created_at,
      null::timestamptz,private.school_role_permissions(m.role)
    from public.school_memberships m join public.users u on u.id=m.user_id
    where m.school_id=p_school_id
    union all
    select 'invitation'::text,i.id,i.accepted_user_id,i.email,null::text,i.role,
      case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      i.created_at,i.expires_at,private.school_role_permissions(i.role)
    from public.school_invitations i
    where i.school_id=p_school_id and i.status<>'accepted'
    order by 8 desc;
end;
$$;

create or replace function private.update_school_member_role(p_school_id uuid,p_membership_id uuid,p_role text)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_user_id uuid;
  actor_role text;
  target_role text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if p_role not in ('school_admin','teacher','school_staff','student','guardian') then
    raise exception 'Select a valid school role';
  end if;
  select id into actor_user_id from public.users where auth_user_id=auth.uid() and status='active';
  select role into actor_role from public.school_memberships
    where school_id=p_school_id and user_id=actor_user_id and status='active';
  if actor_role not in ('school_owner','school_admin') then raise exception 'Only school owners and administrators can manage members'; end if;

  select role into target_role from public.school_memberships
    where id=p_membership_id and school_id=p_school_id for update;
  if target_role is null then raise exception 'School member not found'; end if;
  if target_role='school_owner' then raise exception 'School ownership cannot be changed from the member directory'; end if;
  if actor_role='school_admin' and (target_role='school_admin' or p_role='school_admin') then
    raise exception 'Only the school owner can change administrator access';
  end if;
  update public.school_memberships set role=p_role,updated_at=now()
    where id=p_membership_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'school.member.role_changed','school_membership',p_membership_id,
      jsonb_build_object('previous_role',target_role,'new_role',p_role));
end;
$$;

create or replace function private.update_school_member_status(p_school_id uuid,p_membership_id uuid,p_status text)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_user_id uuid;
  actor_role text;
  target_role text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if p_status not in ('active','suspended','revoked') then raise exception 'Select a valid membership status'; end if;
  select id into actor_user_id from public.users where auth_user_id=auth.uid() and status='active';
  select role into actor_role from public.school_memberships
    where school_id=p_school_id and user_id=actor_user_id and status='active';
  if actor_role not in ('school_owner','school_admin') then raise exception 'Only school owners and administrators can manage members'; end if;

  select role into target_role from public.school_memberships
    where id=p_membership_id and school_id=p_school_id for update;
  if target_role is null then raise exception 'School member not found'; end if;
  if target_role='school_owner' then raise exception 'The school owner cannot be suspended or removed here'; end if;
  if actor_role='school_admin' and target_role='school_admin' then
    raise exception 'Only the school owner can change administrator access';
  end if;
  update public.school_memberships set status=p_status,updated_at=now()
    where id=p_membership_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'school.member.status_changed','school_membership',p_membership_id,
      jsonb_build_object('new_status',p_status,'member_role',target_role));
end;
$$;

create or replace function private.revoke_school_invitation(p_school_id uuid,p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_user_id uuid;
  actor_role text;
  invitation_email text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select id into actor_user_id from public.users where auth_user_id=auth.uid() and status='active';
  select role into actor_role from public.school_memberships
    where school_id=p_school_id and user_id=actor_user_id and status='active';
  if actor_role not in ('school_owner','school_admin') then raise exception 'Only school owners and administrators can manage invitations'; end if;
  select email into invitation_email from public.school_invitations
    where id=p_invitation_id and school_id=p_school_id and status='pending' for update;
  if invitation_email is null then raise exception 'Pending invitation not found'; end if;
  update public.school_invitations set status='revoked',updated_at=now()
    where id=p_invitation_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'school.member.invitation_revoked','school_invitation',p_invitation_id,
      jsonb_build_object('email',invitation_email));
end;
$$;

revoke all on function private.school_role_permissions(text) from public,anon,authenticated;
revoke all on function private.list_school_people(uuid) from public,anon;
revoke all on function private.update_school_member_role(uuid,uuid,text) from public,anon;
revoke all on function private.update_school_member_status(uuid,uuid,text) from public,anon;
revoke all on function private.revoke_school_invitation(uuid,uuid) from public,anon;
grant execute on function private.list_school_people(uuid) to authenticated;
grant execute on function private.update_school_member_role(uuid,uuid,text) to authenticated;
grant execute on function private.update_school_member_status(uuid,uuid,text) to authenticated;
grant execute on function private.revoke_school_invitation(uuid,uuid) to authenticated;


-- The invitation table uses the external label 'staff'; memberships use 'school_staff'.
-- The invitation table uses the external label 'staff'; memberships use 'school_staff'.
create or replace function private.respond_to_school_invitation(p_invitation_id uuid,p_accept boolean)
returns jsonb language plpgsql security definer
set search_path=public,auth,pg_temp
as $respond$
declare
  actor_id uuid:=auth.uid();
  actor_email text;
  app_user_id uuid;
  invitation public.school_invitations%rowtype;
  membership_role text;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select lower(email) into actor_email from auth.users where id=actor_id and email_confirmed_at is not null;
  if actor_email is null then raise exception 'Verify your email address before responding to an invitation'; end if;
  select id into app_user_id from public.users where auth_user_id=actor_id and status='active';
  if app_user_id is null then raise exception 'Complete your EduManager account setup first'; end if;
  select * into invitation from public.school_invitations
    where id=p_invitation_id and email=actor_email for update;
  if invitation.id is null then raise exception 'This invitation was not found for your email address'; end if;
  if invitation.status<>'pending' or invitation.expires_at<=now() then raise exception 'This invitation is no longer active'; end if;

  if p_accept then
    if not exists(select 1 from public.schools where id=invitation.school_id and status='active') then
      raise exception 'This school is not currently accepting new members';
    end if;
    membership_role:=case when invitation.role='staff' then 'school_staff' else invitation.role end;
    insert into public.school_memberships(school_id,user_id,role,status)
      values(invitation.school_id,app_user_id,membership_role,'active')
      on conflict(school_id,user_id) do update set role=excluded.role,status='active',updated_at=now();
    update public.school_invitations set status='accepted',accepted_user_id=app_user_id,updated_at=now()
      where id=invitation.id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(invitation.school_id,app_user_id,'school.member.invitation_accepted','school_invitation',invitation.id,
        jsonb_build_object('role',membership_role));
    return jsonb_build_object('accepted',true,'school_id',invitation.school_id);
  end if;
  update public.school_invitations set status='declined',updated_at=now() where id=invitation.id;
  return jsonb_build_object('accepted',false,'school_id',invitation.school_id);
end;
$respond$;

create or replace function public.list_school_people(p_school_id uuid)
returns table(record_type text,id uuid,user_id uuid,email text,full_name text,role text,status text,created_at timestamptz,expires_at timestamptz,permissions text[])
language sql stable security invoker set search_path=public,private,pg_temp
as $$ select * from private.list_school_people(p_school_id); $$;
create or replace function public.update_school_member_role(p_school_id uuid,p_membership_id uuid,p_role text)
returns void language sql security invoker set search_path=public,private,pg_temp
as $$ select private.update_school_member_role(p_school_id,p_membership_id,p_role); $$;
create or replace function public.update_school_member_status(p_school_id uuid,p_membership_id uuid,p_status text)
returns void language sql security invoker set search_path=public,private,pg_temp
as $$ select private.update_school_member_status(p_school_id,p_membership_id,p_status); $$;
create or replace function public.revoke_school_invitation(p_school_id uuid,p_invitation_id uuid)
returns void language sql security invoker set search_path=public,private,pg_temp
as $$ select private.revoke_school_invitation(p_school_id,p_invitation_id); $$;

revoke all on function public.list_school_people(uuid) from public,anon;
revoke all on function public.update_school_member_role(uuid,uuid,text) from public,anon;
revoke all on function public.update_school_member_status(uuid,uuid,text) from public,anon;
revoke all on function public.revoke_school_invitation(uuid,uuid) from public,anon;
grant execute on function public.list_school_people(uuid) to authenticated;
grant execute on function public.update_school_member_role(uuid,uuid,text) to authenticated;
grant execute on function public.update_school_member_status(uuid,uuid,text) to authenticated;
grant execute on function public.revoke_school_invitation(uuid,uuid) to authenticated;
