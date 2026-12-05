-- Public EduManager accounts with school-scoped invitations.
-- Any verified account may create a profile. School access still requires an active membership.

create or replace function private.ensure_current_user_profile()
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  auth_email text;
  verified_at timestamptz;
  metadata jsonb;
  app_user_id uuid;
  linked_auth_user_id uuid;
  app_user_status text;
  resolved_name text;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;

  select lower(btrim(u.email)), u.email_confirmed_at, u.raw_user_meta_data
    into auth_email, verified_at, metadata
  from auth.users u where u.id = actor_id;

  if auth_email is null then raise exception 'The authenticated account could not be found'; end if;
  if verified_at is null then raise exception 'Verify your email address before continuing'; end if;

  select u.id, u.auth_user_id, u.status
    into app_user_id, linked_auth_user_id, app_user_status
  from public.users u where lower(u.email) = auth_email for update;

  if app_user_id is not null then
    if linked_auth_user_id is not null and linked_auth_user_id <> actor_id then
      raise exception 'This email is already linked to another EduManager account';
    end if;
    if app_user_status <> 'active' then raise exception 'This EduManager account is not active'; end if;
    update public.users set auth_user_id = actor_id,
      email_verified_at = coalesce(email_verified_at, verified_at)
    where id = app_user_id;
    return app_user_id;
  end if;

  resolved_name := coalesce(
    nullif(btrim(metadata ->> 'full_name'), ''),
    nullif(btrim(metadata ->> 'name'), ''),
    nullif(btrim(metadata ->> 'display_name'), ''),
    split_part(auth_email, '@', 1)
  );

  insert into public.users(email, full_name, status, email_verified_at, auth_user_id)
  values(auth_email, resolved_name, 'active', verified_at, actor_id)
  returning id into app_user_id;
  return app_user_id;
end;
$$;
revoke all on function private.ensure_current_user_profile() from public, anon;
grant execute on function private.ensure_current_user_profile() to authenticated;

create table if not exists public.school_invitations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  email text not null,
  role text not null check (role in ('school_admin','teacher','staff','student','guardian')),
  invited_by uuid not null references public.users(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','accepted','declined','revoked','expired')),
  expires_at timestamptz not null default (now() + interval '14 days'),
  accepted_user_id uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_invitations_email_lowercase check (email = lower(email))
);
create unique index if not exists school_invitations_one_pending_per_school_email
  on public.school_invitations(school_id,email) where status = 'pending';
create index if not exists school_invitations_email_status_idx
  on public.school_invitations(email,status,expires_at);
alter table public.school_invitations enable row level security;
revoke all on table public.school_invitations from public, anon, authenticated;
grant select on table public.school_invitations to authenticated;

create or replace function private.create_school_invitation(p_school_id uuid,p_email text,p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_user_id uuid;
  normalized_email text := lower(btrim(p_email));
  invitation_id uuid;
  school_name text;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select id into actor_user_id from public.users where auth_user_id=actor_id and status='active';
  if actor_user_id is null then raise exception 'An active EduManager account is required'; end if;
  if normalized_email is null or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+ raise exception 'Enter a valid email address'; end if;
  if p_role is null or p_role not in ('school_admin','teacher','staff','student','guardian') then raise exception 'Select a valid school role'; end if;
  if not exists(select 1 from public.school_memberships m join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active'
      and m.role in ('school_owner','school_admin') and s.status='active') then
    raise exception 'Only an active school owner or administrator can invite members';
  end if;
  if exists(select 1 from public.school_memberships m join public.users u on u.id=m.user_id
    where m.school_id=p_school_id and lower(u.email)=normalized_email and m.status='active') then
    raise exception 'This person already has active access to the school';
  end if;
  select name into school_name from public.schools where id=p_school_id;
  insert into public.school_invitations(school_id,email,role,invited_by,status,expires_at)
  values(p_school_id,normalized_email,p_role,actor_user_id,'pending',now()+interval '14 days')
  on conflict (school_id,email) where status='pending'
  do update set role=excluded.role, invited_by=excluded.invited_by, expires_at=excluded.expires_at, updated_at=now()
  returning id into invitation_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'school.member.invited','school_invitation',invitation_id,
    jsonb_build_object('email',normalized_email,'role',p_role));
  return jsonb_build_object('invitation_id',invitation_id,'email',normalized_email,'role',p_role,'school_name',school_name);
end;
$$;

create or replace function private.list_my_school_invitations()
returns table(id uuid,school_id uuid,school_name text,school_number text,email text,role text,status text,expires_at timestamptz,created_at timestamptz)
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select i.id,i.school_id,s.name,s.school_number,i.email,i.role,
    case when i.expires_at <= now() and i.status='pending' then 'expired' else i.status end,
    i.expires_at,i.created_at
  from public.school_invitations i
  join public.schools s on s.id=i.school_id
  join auth.users au on lower(au.email)=i.email
  where au.id=auth.uid()
    and i.status in ('pending','accepted','declined')
  order by i.created_at desc
  limit 100;
$$;

create or replace function private.respond_to_school_invitation(p_invitation_id uuid,p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_email text;
  app_user_id uuid;
  invitation public.school_invitations%rowtype;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select lower(email) into actor_email from auth.users where id=actor_id and email_confirmed_at is not null;
  if actor_email is null then raise exception 'Verify your email address before responding to an invitation'; end if;
  select id into app_user_id from public.users where auth_user_id=actor_id and status='active';
  if app_user_id is null then raise exception 'Complete your EduManager account setup first'; end if;

  select * into invitation from public.school_invitations
  where id=p_invitation_id and email=actor_email
  for update;
  if invitation.id is null then raise exception 'This invitation was not found for your email address'; end if;
  if invitation.status <> 'pending' or invitation.expires_at <= now() then
    raise exception 'This invitation is no longer active';
  end if;

  if p_accept then
    if not exists(select 1 from public.schools where id=invitation.school_id and status='active') then
      raise exception 'This school is not currently accepting new members';
    end if;
    insert into public.school_memberships(school_id,user_id,role,status)
    values(invitation.school_id,app_user_id,invitation.role,'active')
    on conflict (school_id,user_id) do update set role=excluded.role,status='active',updated_at=now();
    update public.school_invitations set status='accepted',accepted_user_id=app_user_id,updated_at=now()
    where id=invitation.id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(invitation.school_id,app_user_id,'school.member.invitation_accepted','school_invitation',invitation.id,
      jsonb_build_object('role',invitation.role));
    return jsonb_build_object('accepted',true,'school_id',invitation.school_id);
  end if;

  update public.school_invitations set status='declined',updated_at=now() where id=invitation.id;
  return jsonb_build_object('accepted',false,'school_id',invitation.school_id);
end;
$$;

revoke all on function private.create_school_invitation(uuid,text,text) from public,anon;
revoke all on function private.list_my_school_invitations() from public,anon;
revoke all on function private.respond_to_school_invitation(uuid,boolean) from public,anon;
grant execute on function private.create_school_invitation(uuid,text,text) to authenticated;
grant execute on function private.list_my_school_invitations() to authenticated;
grant execute on function private.respond_to_school_invitation(uuid,boolean) to authenticated;

create or replace function public.create_school_invitation(p_school_id uuid,p_email text,p_role text)
returns jsonb language sql security invoker set search_path=public,private,pg_temp
as $$ select private.create_school_invitation(p_school_id,p_email,p_role); $$;
create or replace function public.list_my_school_invitations()
returns table(id uuid,school_id uuid,school_name text,school_number text,email text,role text,status text,expires_at timestamptz,created_at timestamptz)
language sql stable security invoker set search_path=public,private,pg_temp
as $$ select * from private.list_my_school_invitations(); $$;
create or replace function public.respond_to_school_invitation(p_invitation_id uuid,p_accept boolean)
returns jsonb language sql security invoker set search_path=public,private,pg_temp
as $$ select private.respond_to_school_invitation(p_invitation_id,p_accept); $$;

revoke all on function public.create_school_invitation(uuid,text,text) from public,anon;
revoke all on function public.list_my_school_invitations() from public,anon;
revoke all on function public.respond_to_school_invitation(uuid,boolean) from public,anon;
grant execute on function public.create_school_invitation(uuid,text,text) to authenticated;
grant execute on function public.list_my_school_invitations() to authenticated;
grant execute on function public.respond_to_school_invitation(uuid,boolean) to authenticated;
 then raise exception 'Enter a valid email address'; end if;
  if p_role not in ('school_admin','teacher','staff','student','guardian') then raise exception 'Select a valid school role'; end if;
  if not exists(select 1 from public.school_memberships m join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active'
      and m.role in ('school_owner','school_admin') and s.status='active') then
    raise exception 'Only an active school owner or administrator can invite members';
  end if;
  if exists(select 1 from public.school_memberships m join public.users u on u.id=m.user_id
    where m.school_id=p_school_id and lower(u.email)=normalized_email and m.status='active') then
    raise exception 'This person already has active access to the school';
  end if;
  select name into school_name from public.schools where id=p_school_id;
  insert into public.school_invitations(school_id,email,role,invited_by,status,expires_at)
  values(p_school_id,normalized_email,p_role,actor_user_id,'pending',now()+interval '14 days')
  on conflict (school_id,email) where status='pending'
  do update set role=excluded.role, invited_by=excluded.invited_by, expires_at=excluded.expires_at, updated_at=now()
  returning id into invitation_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'school.member.invited','school_invitation',invitation_id,
    jsonb_build_object('email',normalized_email,'role',p_role));
  return jsonb_build_object('invitation_id',invitation_id,'email',normalized_email,'role',p_role,'school_name',school_name);
end;
$$;

create or replace function private.list_my_school_invitations()
returns table(id uuid,school_id uuid,school_name text,school_number text,email text,role text,status text,expires_at timestamptz,created_at timestamptz)
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select i.id,i.school_id,s.name,s.school_number,i.email,i.role,
    case when i.expires_at <= now() and i.status='pending' then 'expired' else i.status end,
    i.expires_at,i.created_at
  from public.school_invitations i
  join public.schools s on s.id=i.school_id
  join auth.users au on lower(au.email)=i.email
  where au.id=auth.uid()
    and i.status in ('pending','accepted','declined')
  order by i.created_at desc
  limit 100;
$$;

create or replace function private.respond_to_school_invitation(p_invitation_id uuid,p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_email text;
  app_user_id uuid;
  invitation public.school_invitations%rowtype;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select lower(email) into actor_email from auth.users where id=actor_id and email_confirmed_at is not null;
  if actor_email is null then raise exception 'Verify your email address before responding to an invitation'; end if;
  select id into app_user_id from public.users where auth_user_id=actor_id and status='active';
  if app_user_id is null then raise exception 'Complete your EduManager account setup first'; end if;

  select * into invitation from public.school_invitations
  where id=p_invitation_id and email=actor_email
  for update;
  if invitation.id is null then raise exception 'This invitation was not found for your email address'; end if;
  if invitation.status <> 'pending' or invitation.expires_at <= now() then
    raise exception 'This invitation is no longer active';
  end if;

  if p_accept then
    insert into public.school_memberships(school_id,user_id,role,status)
    values(invitation.school_id,app_user_id,invitation.role,'active')
    on conflict (school_id,user_id) do update set role=excluded.role,status='active',updated_at=now();
    update public.school_invitations set status='accepted',accepted_user_id=app_user_id,updated_at=now()
    where id=invitation.id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(invitation.school_id,app_user_id,'school.member.invitation_accepted','school_invitation',invitation.id,
      jsonb_build_object('role',invitation.role));
    return jsonb_build_object('accepted',true,'school_id',invitation.school_id);
  end if;

  update public.school_invitations set status='declined',updated_at=now() where id=invitation.id;
  return jsonb_build_object('accepted',false,'school_id',invitation.school_id);
end;
$$;

revoke all on function private.create_school_invitation(uuid,text,text) from public,anon;
revoke all on function private.list_my_school_invitations() from public,anon;
revoke all on function private.respond_to_school_invitation(uuid,boolean) from public,anon;
grant execute on function private.create_school_invitation(uuid,text,text) to authenticated;
grant execute on function private.list_my_school_invitations() to authenticated;
grant execute on function private.respond_to_school_invitation(uuid,boolean) to authenticated;

create or replace function public.create_school_invitation(p_school_id uuid,p_email text,p_role text)
returns jsonb language sql security invoker set search_path=public,private,pg_temp
as $$ select private.create_school_invitation(p_school_id,p_email,p_role); $$;
create or replace function public.list_my_school_invitations()
returns table(id uuid,school_id uuid,school_name text,school_number text,email text,role text,status text,expires_at timestamptz,created_at timestamptz)
language sql stable security invoker set search_path=public,private,pg_temp
as $$ select * from private.list_my_school_invitations(); $$;
create or replace function public.respond_to_school_invitation(p_invitation_id uuid,p_accept boolean)
returns jsonb language sql security invoker set search_path=public,private,pg_temp
as $$ select private.respond_to_school_invitation(p_invitation_id,p_accept); $$;

revoke all on function public.create_school_invitation(uuid,text,text) from public,anon;
revoke all on function public.list_my_school_invitations() from public,anon;
revoke all on function public.respond_to_school_invitation(uuid,boolean) from public,anon;
grant execute on function public.create_school_invitation(uuid,text,text) to authenticated;
grant execute on function public.list_my_school_invitations() to authenticated;
grant execute on function public.respond_to_school_invitation(uuid,boolean) to authenticated;
