-- Replace reusable school access profiles with permissions stored directly on each membership.
alter table public.school_memberships
  add column if not exists permissions_override text[];

-- Preserve existing assignments as individual member overrides before removing the profile system.
update public.school_memberships m
set permissions_override = coalesce((
  select array(
    select permission
    from unnest(private.school_role_permissions(m.role)) permission
    where permission = any(ap.permissions)
    order by permission
  )
  from public.school_access_profiles ap
  where ap.id = m.access_profile_id and ap.school_id = m.school_id and ap.is_active
), array[]::text[])
where m.access_profile_id is not null and m.role <> 'school_owner';

-- Effective permissions are the intersection of the member's role ceiling and their
-- individual override. NULL means use all permissions supplied by the role.
create or replace function private.school_member_effective_permissions(p_school_id uuid, p_user_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare
  member_role text;
  member_override text[];
  role_permissions text[];
begin
  if p_school_id is null or p_user_id is null then return array[]::text[]; end if;
  select m.role, m.permissions_override
    into member_role, member_override
  from public.school_memberships m
  join public.schools s on s.id = m.school_id and s.status = 'active'
  join public.users u on u.id = m.user_id and u.status = 'active'
  where m.school_id = p_school_id and m.user_id = p_user_id and m.status = 'active';
  if member_role is null then return array[]::text[]; end if;
  role_permissions := private.school_role_permissions(member_role);
  if member_role = 'school_owner' or member_override is null then
    return role_permissions;
  end if;
  return coalesce(array(
    select permission
    from unnest(role_permissions) permission
    where permission = any(member_override)
    order by permission
  ), array[]::text[]);
end;
$function$;

-- Owners manage privileges on each individual membership, not reusable templates.
drop function if exists public.manage_school_access_profiles(uuid,text,uuid,text,text,text[],uuid);
drop function if exists private.manage_school_access_profiles(uuid,text,uuid,text,text,text[],uuid);
drop trigger if exists seed_school_access_profiles_after_insert on public.schools;
drop function if exists private.seed_school_access_profiles();
drop table if exists public.school_access_profiles cascade;

create or replace function private.manage_school_member_permissions(
  p_school_id uuid,
  p_membership_id uuid,
  p_permissions text[]
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare
  actor_id uuid;
  target_role text;
  role_permissions text[];
  cleaned_permissions text[];
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_id
  from public.users u where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_id is null or not exists (
    select 1 from public.school_memberships owner_membership
    join public.schools s on s.id = owner_membership.school_id
    where owner_membership.school_id = p_school_id
      and owner_membership.user_id = actor_id
      and owner_membership.role = 'school_owner'
      and owner_membership.status = 'active'
      and s.status = 'active'
  ) then
    raise exception 'Only the school owner can manage individual member privileges';
  end if;

  select m.role into target_role
  from public.school_memberships m
  where m.id = p_membership_id and m.school_id = p_school_id
    and m.status = 'active' and m.role <> 'school_owner'
  for update;
  if target_role is null then raise exception 'Active member not found or protected'; end if;

  role_permissions := private.school_role_permissions(target_role);
  if p_permissions is null then
    cleaned_permissions := null;
  else
    if exists (
      select 1 from unnest(p_permissions) requested
      where not (requested = any(role_permissions))
    ) then
      raise exception 'A selected permission is not available to this member role';
    end if;
    cleaned_permissions := array(select distinct x from unnest(p_permissions) x order by x);
  end if;

  update public.school_memberships
  set permissions_override = cleaned_permissions, updated_at = now()
  where id = p_membership_id and school_id = p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (
    p_school_id, actor_id, 'school.member.permissions.updated',
    'school_membership', p_membership_id,
    jsonb_build_object('role', target_role, 'permissions', cleaned_permissions,
      'reset_to_role_defaults', p_permissions is null)
  );

  return jsonb_build_object(
    'membership_id', p_membership_id,
    'permissions', coalesce(cleaned_permissions, role_permissions),
    'uses_role_defaults', cleaned_permissions is null
  );
end;
$function$;

create or replace function public.manage_school_member_permissions(
  p_school_id uuid,
  p_membership_id uuid,
  p_permissions text[] default null
)
returns jsonb
language sql
security definer
set search_path to 'public','private','pg_temp'
as $function$
  select private.manage_school_member_permissions(p_school_id,p_membership_id,p_permissions);
$function$;

revoke all on function private.manage_school_member_permissions(uuid,uuid,text[]) from public, anon, authenticated;
revoke all on function public.manage_school_member_permissions(uuid,uuid,text[]) from public, anon;
grant execute on function public.manage_school_member_permissions(uuid,uuid,text[]) to authenticated;

-- Rebuild the directory payload with both role ceilings and each member's effective privileges.
drop function if exists public.list_school_people(uuid);
drop function if exists private.list_school_people(uuid);
create function private.list_school_people(p_school_id uuid)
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
  if actor_user_id is null or not exists (
    select 1 from public.school_memberships m
    join public.schools s on s.id = m.school_id
    where m.school_id = p_school_id and m.user_id = actor_user_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
      and s.status = 'active'
  ) then raise exception 'You do not have permission to view this school directory'; end if;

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

create function public.list_school_people(p_school_id uuid)
returns table(
  record_type text, id uuid, user_id uuid, email text, full_name text,
  role text, status text, created_at timestamptz, expires_at timestamptz,
  permissions text[], role_permissions text[]
)
language sql
stable
set search_path to 'public','private','pg_temp'
as $function$
  select * from private.list_school_people(p_school_id);
$function$;

revoke all on function private.list_school_people(uuid) from public, anon, authenticated;
revoke all on function public.list_school_people(uuid) from public, anon;
grant execute on function private.list_school_people(uuid) to authenticated;
grant execute on function public.list_school_people(uuid) to authenticated;
