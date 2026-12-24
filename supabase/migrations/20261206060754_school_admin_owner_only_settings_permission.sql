-- Keep school-wide configuration authority exclusive to the school owner.
create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    when 'school_admin' then array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$$;

-- The privileged routines reference all objects by schema; lock their search paths
-- to pg_catalog to prevent object-shadowing attacks.
alter function private.list_school_people(uuid) set search_path = pg_catalog;
alter function private.update_school_member_role(uuid,uuid,text) set search_path = pg_catalog;
alter function private.update_school_member_status(uuid,uuid,text) set search_path = pg_catalog;
alter function private.revoke_school_invitation(uuid,uuid) set search_path = pg_catalog;
alter function private.respond_to_school_invitation(uuid,boolean) set search_path = pg_catalog;
