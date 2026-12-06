-- Fail closed when a caller has no active membership in the requested school.
create or replace function private.update_school_member_role(p_school_id uuid,p_membership_id uuid,p_role text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $member_role$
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
  if actor_role is null or actor_role not in ('school_owner','school_admin') then
    raise exception 'Only school owners and administrators can manage members';
  end if;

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
$member_role$;

create or replace function private.update_school_member_status(p_school_id uuid,p_membership_id uuid,p_status text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $member_status$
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
  if actor_role is null or actor_role not in ('school_owner','school_admin') then
    raise exception 'Only school owners and administrators can manage members';
  end if;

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
$member_status$;

create or replace function private.revoke_school_invitation(p_school_id uuid,p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $revoke_invitation$
declare
  actor_user_id uuid;
  actor_role text;
  invitation_email text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select id into actor_user_id from public.users where auth_user_id=auth.uid() and status='active';
  select role into actor_role from public.school_memberships
    where school_id=p_school_id and user_id=actor_user_id and status='active';
  if actor_role is null or actor_role not in ('school_owner','school_admin') then
    raise exception 'Only school owners and administrators can manage invitations';
  end if;
  select email into invitation_email from public.school_invitations
    where id=p_invitation_id and school_id=p_school_id and status='pending' for update;
  if invitation_email is null then raise exception 'Pending invitation not found'; end if;
  update public.school_invitations set status='revoked',updated_at=now()
    where id=p_invitation_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'school.member.invitation_revoked','school_invitation',p_invitation_id,
      jsonb_build_object('email',invitation_email));
end;
$revoke_invitation$;
