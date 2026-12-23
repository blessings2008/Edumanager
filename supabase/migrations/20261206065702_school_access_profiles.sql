-- School-specific access profiles. Profiles can narrow a membership's role permissions,
-- never expand them. School owners retain their protected owner permission set.
create table if not exists public.school_access_profiles (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  name text not null,
  description text not null default '',
  permissions text[] not null default '{}'::text[],
  is_system boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_access_profiles_name_nonblank check (length(btrim(name)) between 2 and 60),
  constraint school_access_profiles_school_name_unique unique (school_id, name),
  constraint school_access_profiles_id_school_unique unique (id, school_id)
);

alter table public.school_memberships
  add column if not exists access_profile_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'school_memberships_access_profile_school_fk') then
    alter table public.school_memberships
      add constraint school_memberships_access_profile_school_fk
      foreign key (access_profile_id, school_id)
      references public.school_access_profiles(id, school_id)
      on delete set null (access_profile_id);
  end if;
end $$;

create index if not exists school_access_profiles_school_active_idx
  on public.school_access_profiles(school_id, is_active, is_system);
create index if not exists school_memberships_access_profile_idx
  on public.school_memberships(access_profile_id) where access_profile_id is not null;

alter table public.school_access_profiles enable row level security;
revoke all on public.school_access_profiles from anon, authenticated;
grant select on public.school_access_profiles to authenticated;

-- Seed school-scoped templates. Their permissions are intersected with each member's
-- existing role ceiling when effective permissions are calculated.
insert into public.school_access_profiles (school_id, name, description, permissions, is_system)
select s.id, p.name, p.description, p.permissions, true
from public.schools s
cross join (values
  ('Full Administrator', 'Broad operational access, excluding school ownership and protected settings.', array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]),
  ('Academic Manager', 'Manage student records, attendance and academic work.', array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','reports:read']::text[]),
  ('Finance Officer', 'Work with finance records and reports.', array['school:read','finance:read','finance:write','reports:read']::text[]),
  ('Teacher', 'Manage classroom attendance and academic work.', array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[])
) as p(name, description, permissions)
on conflict (school_id, name) do nothing;


create or replace function private.seed_school_access_profiles()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
begin
  insert into public.school_access_profiles (school_id, name, description, permissions, is_system)
  values
    (new.id, 'Full Administrator', 'Broad operational access, excluding school ownership and protected settings.', array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[], true),
    (new.id, 'Academic Manager', 'Manage student records, attendance and academic work.', array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','reports:read']::text[], true),
    (new.id, 'Finance Officer', 'Work with finance records and reports.', array['school:read','finance:read','finance:write','reports:read']::text[], true),
    (new.id, 'Teacher', 'Manage classroom attendance and academic work.', array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[], true)
  on conflict (school_id, name) do nothing;
  return new;
end;
$function$;

drop trigger if exists seed_school_access_profiles_after_insert on public.schools;
create trigger seed_school_access_profiles_after_insert
after insert on public.schools
for each row execute function private.seed_school_access_profiles();

create or replace function private.school_member_effective_permissions(p_school_id uuid, p_user_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare
  member_role text;
  profile_permissions text[];
  role_permissions text[];
  profile_is_active boolean;
begin
  if p_school_id is null or p_user_id is null then return array[]::text[]; end if;
  select m.role, ap.permissions
    into member_role, profile_permissions
  from public.school_memberships m
  left join public.school_access_profiles ap
    on ap.id = m.access_profile_id
   and ap.school_id = m.school_id
   and ap.is_active = true
  join public.schools s on s.id = m.school_id and s.status = 'active'
  join public.users u on u.id = m.user_id and u.status = 'active'
  where m.school_id = p_school_id and m.user_id = p_user_id and m.status = 'active';
  if member_role is null then return array[]::text[]; end if;
  role_permissions := private.school_role_permissions(member_role);
  if member_role = 'school_owner' or profile_permissions is null then
    return role_permissions;
  end if;
  if profile_is_active is false then return array[]::text[]; end if;
  return coalesce(array(
    select permission
    from unnest(role_permissions) as permission
    where permission = any(profile_permissions)
    order by permission
  ), array[]::text[]);
end;
$function$;

create or replace function public.get_my_school_permissions(p_school_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare
  internal_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into internal_user_id from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if internal_user_id is null then raise exception 'Active account required'; end if;
  return private.school_member_effective_permissions(p_school_id, internal_user_id);
end;
$function$;

create or replace function private.manage_school_access_profiles(
  p_school_id uuid,
  p_action text,
  p_profile_id uuid default null,
  p_name text default null,
  p_description text default '',
  p_permissions text[] default '{}'::text[],
  p_membership_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare
  actor_id uuid;
  profile_row public.school_access_profiles%rowtype;
  allowed_permissions constant text[] := array[
    'school:read','users:manage','students:read','students:write',
    'attendance:read','attendance:write','academics:read','academics:write',
    'finance:read','finance:write','reports:read','portal:self:read'
  ]::text[];
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_id is null or not exists (
    select 1 from public.school_memberships m join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_id and m.role='school_owner'
      and m.status='active' and s.status='active'
  ) then raise exception 'Only the school owner can manage access profiles'; end if;

  if p_action = 'list' then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id', ap.id, 'name', ap.name, 'description', ap.description,
      'permissions', ap.permissions, 'is_system', ap.is_system, 'is_active', ap.is_active
    ) order by ap.is_system desc, ap.name)
    from public.school_access_profiles ap where ap.school_id=p_school_id and ap.is_active), '[]'::jsonb);
  elsif p_action = 'create' then
    if p_name is null or length(btrim(p_name)) not between 2 and 60 then raise exception 'Profile name must be 2 to 60 characters'; end if;
    if p_permissions is null or exists (select 1 from unnest(p_permissions) x where not (x = any(allowed_permissions))) then
      raise exception 'One or more permissions are not supported';
    end if;
    insert into public.school_access_profiles(school_id,name,description,permissions,created_by)
    values(p_school_id,btrim(p_name),coalesce(p_description,''),array(select distinct x from unnest(p_permissions) x order by x),actor_id)
    returning * into profile_row;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_id,'school.access_profile.created','school_access_profile',profile_row.id,jsonb_build_object('name',profile_row.name,'permissions',profile_row.permissions));
    return jsonb_build_object('id',profile_row.id,'name',profile_row.name,'description',profile_row.description,'permissions',profile_row.permissions,'is_system',profile_row.is_system,'is_active',profile_row.is_active);
  elsif p_action = 'update' then
    if p_profile_id is null then raise exception 'Profile is required'; end if;
    if p_name is null or length(btrim(p_name)) not between 2 and 60 then raise exception 'Profile name must be 2 to 60 characters'; end if;
    if p_permissions is null or exists (select 1 from unnest(p_permissions) x where not (x = any(allowed_permissions))) then
      raise exception 'One or more permissions are not supported';
    end if;
    update public.school_access_profiles ap set name=btrim(p_name), description=coalesce(p_description,''),
      permissions=array(select distinct x from unnest(p_permissions) x order by x), updated_at=now()
    where ap.id=p_profile_id and ap.school_id=p_school_id and ap.is_system=false and ap.is_active=true
    returning * into profile_row;
    if profile_row.id is null then raise exception 'Custom profile not found or cannot be edited'; end if;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_id,'school.access_profile.updated','school_access_profile',profile_row.id,jsonb_build_object('name',profile_row.name,'permissions',profile_row.permissions));
    return jsonb_build_object('id',profile_row.id,'name',profile_row.name,'description',profile_row.description,'permissions',profile_row.permissions,'is_system',profile_row.is_system,'is_active',profile_row.is_active);
  elsif p_action = 'deactivate' then
    if p_profile_id is null then raise exception 'Profile is required'; end if;
    if exists (select 1 from public.school_memberships m where m.school_id=p_school_id and m.access_profile_id=p_profile_id and m.status='active') then
      raise exception 'Reassign active members before deactivating this profile';
    end if;
    update public.school_access_profiles ap set is_active=false, updated_at=now()
    where ap.id=p_profile_id and ap.school_id=p_school_id and ap.is_system=false and ap.is_active=true
    returning * into profile_row;
    if profile_row.id is null then raise exception 'Custom profile not found or cannot be deactivated'; end if;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_id,'school.access_profile.deactivated','school_access_profile',profile_row.id,jsonb_build_object('name',profile_row.name));
    return jsonb_build_object('id',profile_row.id,'is_active',profile_row.is_active);
  elsif p_action = 'assign' then
    if p_profile_id is not null and not exists (
      select 1 from public.school_access_profiles ap
      where ap.id=p_profile_id and ap.school_id=p_school_id and ap.is_active
    ) then raise exception 'Active profile not found in this school'; end if;
    update public.school_memberships m set access_profile_id=p_profile_id, updated_at=now()
    where m.id=p_membership_id and m.school_id=p_school_id and m.status='active'
      and m.role not in ('school_owner');
    if not found then raise exception 'Membership not found or protected'; end if;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_id,'school.access_profile.assigned','school_membership',p_membership_id,jsonb_build_object('access_profile_id',p_profile_id));
    return jsonb_build_object('membership_id',p_membership_id,'access_profile_id',p_profile_id);
  else
    raise exception 'Unsupported access profile action';
  end if;
end;
$function$;

create or replace function public.manage_school_access_profiles(
  p_school_id uuid,
  p_action text,
  p_profile_id uuid default null,
  p_name text default null,
  p_description text default '',
  p_permissions text[] default '{}'::text[],
  p_membership_id uuid default null
)
returns jsonb
language sql
security definer
set search_path to 'public','private','pg_temp'
as $function$
  select private.manage_school_access_profiles(p_school_id,p_action,p_profile_id,p_name,p_description,p_permissions,p_membership_id);
$function$;

revoke all on function private.school_member_effective_permissions(uuid,uuid) from public, anon, authenticated;
revoke all on function private.manage_school_access_profiles(uuid,text,uuid,text,text,text[],uuid) from public, anon, authenticated;
revoke all on function public.get_my_school_permissions(uuid) from public, anon;
revoke all on function public.manage_school_access_profiles(uuid,text,uuid,text,text,text[],uuid) from public, anon;
grant execute on function public.get_my_school_permissions(uuid) to authenticated;
grant execute on function public.manage_school_access_profiles(uuid,text,uuid,text,text,text[],uuid) to authenticated;

-- Extend the existing directory payload with each member's assigned profile.
drop function if exists public.list_school_people(uuid);
drop function if exists private.list_school_people(uuid);
create function private.list_school_people(p_school_id uuid)
returns table(record_type text, id uuid, user_id uuid, email text, full_name text, role text, status text, created_at timestamptz, expires_at timestamptz, permissions text[], access_profile_id uuid, access_profile_name text)
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare actor_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not exists (
    select 1 from public.school_memberships m join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active'
      and m.role in ('school_owner','school_admin') and s.status='active'
  ) then raise exception 'You do not have permission to view this school directory'; end if;
  return query
    select 'member'::text,m.id,m.user_id,u.email,u.full_name,m.role,m.status,m.created_at,
      null::timestamptz,
      case when m.role='school_owner' then private.school_role_permissions(m.role)
        when ap.id is null then private.school_role_permissions(m.role)
        when ap.is_active=false then array[]::text[]
        else coalesce(array(select x from unnest(private.school_role_permissions(m.role)) x where x=any(ap.permissions) order by x),array[]::text[]) end,
      ap.id,ap.name
    from public.school_memberships m join public.users u on u.id=m.user_id
    left join public.school_access_profiles ap on ap.id=m.access_profile_id and ap.school_id=m.school_id
    where m.school_id=p_school_id
    union all
    select 'invitation'::text,i.id,i.accepted_user_id,i.email,null::text,i.role,
      case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      i.created_at,i.expires_at,private.school_role_permissions(i.role),null::uuid,null::text
    from public.school_invitations i where i.school_id=p_school_id and i.status<>'accepted'
    order by 8 desc;
end;
$function$;

create function public.list_school_people(p_school_id uuid)
returns table(record_type text, id uuid, user_id uuid, email text, full_name text, role text, status text, created_at timestamptz, expires_at timestamptz, permissions text[], access_profile_id uuid, access_profile_name text)
language sql
stable
set search_path to 'public','private','pg_temp'
as $function$ select * from private.list_school_people(p_school_id); $function$;

revoke all on function private.list_school_people(uuid) from public, anon, authenticated;
revoke all on function public.list_school_people(uuid) from public, anon;
grant execute on function public.list_school_people(uuid) to authenticated;


-- Resolve effective permissions from the authenticated identity for RLS policies.
create or replace function private.has_school_permission(p_school_id uuid, p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare internal_user_id uuid;
begin
  if auth.uid() is null or p_school_id is null or p_permission is null then return false; end if;
  select u.id into internal_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if internal_user_id is null then return false; end if;
  return p_permission = any(private.school_member_effective_permissions(p_school_id, internal_user_id));
end;
$function$;
revoke all on function private.has_school_permission(uuid,text) from public, anon;
grant execute on function private.has_school_permission(uuid,text) to authenticated;

-- Student registration is security-definer, so explicitly check the effective profile grant.
alter function public.register_student(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid)
  rename to register_student_role_legacy;
create function public.register_student(
  p_school_id uuid,p_first_name text,p_last_name text,p_other_names text,p_date_of_birth date,p_admission_date date,
  p_sex text,p_nationality text,p_district text,p_traditional_authority text,p_village text,p_residential_address text,
  p_student_phone text,p_student_email text,p_previous_school text,p_guardian_1_name text,p_guardian_1_relationship text,
  p_guardian_1_phone text,p_guardian_1_email text,p_guardian_2_name text,p_guardian_2_relationship text,
  p_guardian_2_phone text,p_guardian_2_email text,p_class_id uuid,p_academic_year_id uuid
)
returns public.students
language plpgsql
security definer
set search_path to 'public','private','pg_temp'
as $function$
begin
  if not private.has_school_permission(p_school_id,'students:write') then
    raise exception 'You do not have permission to register students';
  end if;
  return public.register_student_role_legacy(
    p_school_id,p_first_name,p_last_name,p_other_names,p_date_of_birth,p_admission_date,
    p_sex,p_nationality,p_district,p_traditional_authority,p_village,p_residential_address,
    p_student_phone,p_student_email,p_previous_school,p_guardian_1_name,p_guardian_1_relationship,
    p_guardian_1_phone,p_guardian_1_email,p_guardian_2_name,p_guardian_2_relationship,
    p_guardian_2_phone,p_guardian_2_email,p_class_id,p_academic_year_id
  );
end;
$function$;
revoke all on function public.register_student_role_legacy(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
revoke all on function public.register_student(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid) from public,anon;
grant execute on function public.register_student(uuid,text,text,text,date,date,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,uuid,uuid) to authenticated;




-- Ensure security-definer membership administration RPCs honour the profile's users:manage grant.
alter function private.create_school_invitation(uuid,text,text) rename to create_school_invitation_role_legacy;
alter function private.revoke_school_invitation(uuid,uuid) rename to revoke_school_invitation_role_legacy;
alter function private.update_school_member_role(uuid,uuid,text) rename to update_school_member_role_role_legacy;
alter function private.update_school_member_status(uuid,uuid,text) rename to update_school_member_status_role_legacy;

create function private.create_school_invitation(p_school_id uuid,p_email text,p_role text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog'
as $function$
begin
  if not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to invite school members';
  end if;
  return private.create_school_invitation_role_legacy(p_school_id,p_email,p_role);
end;
$function$;

create function private.revoke_school_invitation(p_school_id uuid,p_invitation_id uuid)
returns void language plpgsql security definer set search_path to 'pg_catalog'
as $function$
begin
  if not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage school invitations';
  end if;
  perform private.revoke_school_invitation_role_legacy(p_school_id,p_invitation_id);
end;
$function$;

create function private.update_school_member_role(p_school_id uuid,p_membership_id uuid,p_role text)
returns void language plpgsql security definer set search_path to 'pg_catalog'
as $function$
begin
  if not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage school members';
  end if;
  perform private.update_school_member_role_role_legacy(p_school_id,p_membership_id,p_role);
end;
$function$;

create function private.update_school_member_status(p_school_id uuid,p_membership_id uuid,p_status text)
returns void language plpgsql security definer set search_path to 'pg_catalog'
as $function$
begin
  if not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage school members';
  end if;
  perform private.update_school_member_status_role_legacy(p_school_id,p_membership_id,p_status);
end;
$function$;

revoke all on function private.create_school_invitation_role_legacy(uuid,text,text) from public,anon,authenticated;
revoke all on function private.revoke_school_invitation_role_legacy(uuid,uuid) from public,anon,authenticated;
revoke all on function private.update_school_member_role_role_legacy(uuid,uuid,text) from public,anon,authenticated;
revoke all on function private.update_school_member_status_role_legacy(uuid,uuid,text) from public,anon,authenticated;
revoke all on function private.create_school_invitation(uuid,text,text) from public,anon;
revoke all on function private.revoke_school_invitation(uuid,uuid) from public,anon;
revoke all on function private.update_school_member_role(uuid,uuid,text) from public,anon;
revoke all on function private.update_school_member_status(uuid,uuid,text) from public,anon;
grant execute on function private.create_school_invitation(uuid,text,text) to authenticated;
grant execute on function private.revoke_school_invitation(uuid,uuid) to authenticated;
grant execute on function private.update_school_member_role(uuid,uuid,text) to authenticated;
grant execute on function private.update_school_member_status(uuid,uuid,text) to authenticated;

create or replace function public.create_school_invitation(p_school_id uuid,p_email text,p_role text)
returns jsonb language sql set search_path to 'public','private','pg_temp'
as $function$ select private.create_school_invitation(p_school_id,p_email,p_role); $function$;
create or replace function public.revoke_school_invitation(p_school_id uuid,p_invitation_id uuid)
returns void language sql set search_path to 'public','private','pg_temp'
as $function$ select private.revoke_school_invitation(p_school_id,p_invitation_id); $function$;
create or replace function public.update_school_member_role(p_school_id uuid,p_membership_id uuid,p_role text)
returns void language sql set search_path to 'public','private','pg_temp'
as $function$ select private.update_school_member_role(p_school_id,p_membership_id,p_role); $function$;
create or replace function public.update_school_member_status(p_school_id uuid,p_membership_id uuid,p_status text)
returns void language sql set search_path to 'public','private','pg_temp'
as $function$ select private.update_school_member_status(p_school_id,p_membership_id,p_status); $function$;

-- Student records: profiles control read and write independently.
drop policy if exists students_authenticated_admin_read on public.students;
create policy students_authenticated_admin_read on public.students
for select to authenticated
using (private.has_school_permission(school_id,'students:read'));
drop policy if exists students_authenticated_admin_insert on public.students;
create policy students_authenticated_admin_insert on public.students
for insert to authenticated
with check (private.has_school_permission(school_id,'students:write'));
drop policy if exists students_authenticated_admin_update on public.students;
create policy students_authenticated_admin_update on public.students
for update to authenticated
using (private.has_school_permission(school_id,'students:write'))
with check (private.has_school_permission(school_id,'students:write'));

-- Academic years and terms.
drop policy if exists academic_years_authenticated_admin_read on public.academic_years;
create policy academic_years_authenticated_admin_read on public.academic_years
for select to authenticated
using (private.has_school_permission(school_id,'academics:read'));
drop policy if exists academic_years_authenticated_admin_insert on public.academic_years;
create policy academic_years_authenticated_admin_insert on public.academic_years
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists academic_years_authenticated_admin_update on public.academic_years;
create policy academic_years_authenticated_admin_update on public.academic_years
for update to authenticated
using (private.has_school_permission(school_id,'academics:write'))
with check (private.has_school_permission(school_id,'academics:write'));

drop policy if exists academic_terms_authenticated_admin_read on public.academic_terms;
create policy academic_terms_authenticated_admin_read on public.academic_terms
for select to authenticated
using (private.has_school_permission(school_id,'academics:read'));
drop policy if exists academic_terms_authenticated_admin_insert on public.academic_terms;
create policy academic_terms_authenticated_admin_insert on public.academic_terms
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists academic_terms_authenticated_admin_update on public.academic_terms;
create policy academic_terms_authenticated_admin_update on public.academic_terms
for update to authenticated
using (private.has_school_permission(school_id,'academics:write'))
with check (private.has_school_permission(school_id,'academics:write'));

-- Class rosters and linked student/guardian records.
drop policy if exists school_classes_authenticated_admin_read on public.school_classes;
create policy school_classes_authenticated_admin_read on public.school_classes
for select to authenticated
using (private.has_school_permission(school_id,'academics:read'));
drop policy if exists school_classes_authenticated_admin_insert on public.school_classes;
create policy school_classes_authenticated_admin_insert on public.school_classes
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists school_classes_authenticated_admin_update on public.school_classes;
create policy school_classes_authenticated_admin_update on public.school_classes
for update to authenticated
using (private.has_school_permission(school_id,'academics:write'))
with check (private.has_school_permission(school_id,'academics:write'));

drop policy if exists class_enrolments_authenticated_admin_read on public.class_enrolments;
create policy class_enrolments_authenticated_admin_read on public.class_enrolments
for select to authenticated
using (private.has_school_permission(school_id,'students:read'));
drop policy if exists guardians_authenticated_admin_read on public.guardians;
create policy guardians_authenticated_admin_read on public.guardians
for select to authenticated
using (private.has_school_permission(school_id,'students:read'));
drop policy if exists student_guardians_authenticated_admin_read on public.student_guardians;
create policy student_guardians_authenticated_admin_read on public.student_guardians
for select to authenticated
using (private.has_school_permission(school_id,'students:read'));

-- Timetables use the existing academics permission family.
drop policy if exists schedule_entries_active_member_read on public.schedule_entries;
create policy schedule_entries_active_member_read on public.schedule_entries
for select to authenticated
using (private.has_school_permission(school_id,'academics:read'));
drop policy if exists schedule_entries_admin_insert on public.schedule_entries;
create policy schedule_entries_admin_insert on public.schedule_entries
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists schedule_entries_admin_update on public.schedule_entries;
create policy schedule_entries_admin_update on public.schedule_entries
for update to authenticated
using (private.has_school_permission(school_id,'academics:write'))
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists schedule_entries_admin_delete on public.schedule_entries;
create policy schedule_entries_admin_delete on public.schedule_entries
for delete to authenticated
using (private.has_school_permission(school_id,'academics:write'));

drop policy if exists school_schedules_active_member_read on public.school_schedules;
create policy school_schedules_active_member_read on public.school_schedules
for select to authenticated
using (private.has_school_permission(school_id,'academics:read'));
drop policy if exists school_schedules_admin_insert on public.school_schedules;
create policy school_schedules_admin_insert on public.school_schedules
for insert to authenticated
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists school_schedules_admin_update on public.school_schedules;
create policy school_schedules_admin_update on public.school_schedules
for update to authenticated
using (private.has_school_permission(school_id,'academics:write'))
with check (private.has_school_permission(school_id,'academics:write'));
drop policy if exists school_schedules_admin_delete on public.school_schedules;
create policy school_schedules_admin_delete on public.school_schedules
for delete to authenticated
using (private.has_school_permission(school_id,'academics:write'));

comment on table public.school_access_profiles is 'School-scoped access profiles; effective permissions are capped by the member role.';
