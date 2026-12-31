-- Restrict official school notices to school owners and school administrators.
-- Staff and teachers may continue reading published notices, but cannot create,
-- publish, edit, pin, archive, or trigger parent SMS delivery.
--
-- This role ceiling also prevents an individual membership override from granting
-- notices:write to a non-administrative role because effective permissions are
-- intersected with the role's permissions.

create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $function$
  select case p_role
    when 'school_owner' then array[
      'school:read','school:manage','users:manage','students:read','students:write',
      'attendance:read','attendance:write','academics:read','academics:write',
      'finance:read','finance:write','reports:read','notices:read','notices:write'
    ]::text[]
    when 'school_admin' then array[
      'school:read','users:manage','students:read','students:write',
      'attendance:read','attendance:write','academics:read','academics:write',
      'finance:read','finance:write','reports:read','notices:read','notices:write'
    ]::text[]
    when 'school_staff' then array[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read','notices:read'
    ]::text[]
    when 'staff' then array[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read','notices:read'
    ]::text[]
    when 'teacher' then array[
      'school:read','students:read','attendance:read','attendance:write',
      'academics:read','academics:write','notices:read'
    ]::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$function$;

revoke all on function private.school_role_permissions(text)
  from public, anon, authenticated;
