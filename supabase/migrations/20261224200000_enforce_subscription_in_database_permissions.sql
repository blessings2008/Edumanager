-- Enforce school subscription state inside the database permission boundary.
-- SECURITY DEFINER RPCs and direct PostgREST writes both use this function.
create or replace function private.has_school_permission(p_school_id uuid, p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare
  internal_user_id uuid;
  permission_scope text;
  entitlement_key text;
  access_result jsonb;
  is_read_permission boolean;
begin
  if auth.uid() is null or p_school_id is null or p_permission is null then
    return false;
  end if;

  select u.id into internal_user_id
  from public.users u
  where u.auth_user_id = auth.uid()
    and u.status = 'active';

  if internal_user_id is null then
    return false;
  end if;

  if not (p_permission = any(private.school_member_effective_permissions(p_school_id, internal_user_id))) then
    return false;
  end if;

  is_read_permission := p_permission like '%:read';
  permission_scope := split_part(p_permission, ':', 1);

  entitlement_key := case permission_scope
    when 'students' then 'students'
    when 'academics' then 'academics'
    when 'attendance' then 'attendance'
    when 'finance' then 'finance'
    when 'notices' then 'communications'
    else null
  end;

  -- Feature checks also apply to direct database reads, including read-only
  -- accounts, so a school can only view modules included in its plan.
  if entitlement_key is not null then
    access_result := public.platform_check_school_entitlement(
      auth.uid(), p_school_id, entitlement_key
    );
    if coalesce((access_result ->> 'allowed')::boolean, false) is not true then
      return false;
    end if;
  end if;

  -- Read permissions survive expiry. Every other permission is a mutation
  -- or privileged operation and must be denied once the grace period ends.
  if not is_read_permission then
    access_result := public.platform_check_school_entitlement(
      auth.uid(), p_school_id, 'school_access'
    );
    if coalesce((access_result ->> 'allowed')::boolean, false) is not true
      or access_result ->> 'accessMode' = 'read_only'
    then
      return false;
    end if;
  end if;

  return true;
end;
$function$;
