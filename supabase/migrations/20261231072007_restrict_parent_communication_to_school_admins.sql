-- Restrict official school notices to school owners and school administrators.
-- Staff and teachers may continue reading published notices, but cannot create,
-- publish, edit, pin, archive, or trigger parent SMS delivery.
--
-- Preserve the complete current role-permission catalogue. Only remove notices:write
-- from non-administrative roles. Since member overrides are intersected with the
-- role ceiling, an override cannot restore this permission for staff or teachers.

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
      'finance:read','finance:write','reports:read','notices:read','notices:write',
      'staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage',
      'staff:payroll:approve'
    ]::text[]
    when 'school_admin' then array[
      'school:read','users:manage','students:read','students:write',
      'attendance:read','attendance:write','academics:read','academics:write',
      'finance:read','finance:write','reports:read','notices:read','notices:write',
      'staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage',
      'staff:payroll:approve'
    ]::text[]
    when 'school_staff' then array[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read',
      'notices:read','staff:read','staff:leave:request'
    ]::text[]
    when 'staff' then array[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read',
      'notices:read','staff:read','staff:leave:request'
    ]::text[]
    when 'teacher' then array[
      'school:read','students:read','attendance:read','attendance:write',
      'academics:read','academics:write','notices:read','staff:read',
      'staff:leave:request'
    ]::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$function$;

revoke all on function private.school_role_permissions(text)
  from public, anon, authenticated;
