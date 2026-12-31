-- School-owner-controlled module switches. Defaults remain enabled until explicitly changed.
create table if not exists private.school_feature_settings (
  school_id uuid not null references public.schools(id) on delete cascade,
  feature_key text not null check (feature_key in ('students','academics','attendance','finance','communications','staff')),
  enabled boolean not null default true,
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (school_id,feature_key)
);

revoke all on private.school_feature_settings from public, anon, authenticated;

create or replace function private.school_feature_enabled(p_school_id uuid,p_feature_key text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $function$
  select coalesce((
    select f.enabled from private.school_feature_settings f
    where f.school_id=p_school_id and f.feature_key=p_feature_key
  ),true);
$function$;

revoke all on function private.school_feature_enabled(uuid,text) from public, anon, authenticated;

-- Enforce switches in the shared permission check, not just the navigation UI.
create or replace function private.has_school_permission(p_school_id uuid,p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog
as $function$
declare
  internal_user_id uuid;
  permission_scope text;
  entitlement_key text;
  feature_key text;
  access_result jsonb;
  is_read_permission boolean;
begin
  if auth.uid() is null or p_school_id is null or p_permission is null then return false; end if;
  select u.id into internal_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if internal_user_id is null then return false; end if;
  if not (p_permission = any(private.school_member_effective_permissions(p_school_id,internal_user_id))) then return false; end if;

  is_read_permission := p_permission like '%:read';
  permission_scope := split_part(p_permission,':',1);
  feature_key := case permission_scope
    when 'students' then 'students'
    when 'academics' then 'academics'
    when 'attendance' then 'attendance'
    when 'finance' then 'finance'
    when 'notices' then 'communications'
    when 'staff' then 'staff'
    else null end;
  if feature_key is not null and not private.school_feature_enabled(p_school_id,feature_key) then
    return false;
  end if;

  entitlement_key := case permission_scope
    when 'students' then 'students'
    when 'academics' then 'academics'
    when 'attendance' then 'attendance'
    when 'finance' then 'finance'
    when 'notices' then 'communications'
    else null end;
  if entitlement_key is not null then
    access_result := public.platform_check_school_entitlement(auth.uid(),p_school_id,entitlement_key);
    if coalesce((access_result->>'allowed')::boolean,false) is not true and entitlement_key='finance' then
      access_result := public.platform_check_school_entitlement(auth.uid(),p_school_id,'finance_manual_recording');
    end if;
    if coalesce((access_result->>'allowed')::boolean,false) is not true then return false; end if;
  end if;

  if not is_read_permission then
    access_result := public.platform_check_school_entitlement(auth.uid(),p_school_id,'school_access');
    if coalesce((access_result->>'allowed')::boolean,false) is not true
      or access_result->>'accessMode'='read_only' then return false; end if;
  end if;
  return true;
end;
$function$;

revoke all on function private.has_school_permission(uuid,text) from public, anon;
grant execute on function private.has_school_permission(uuid,text) to authenticated;

-- Hide disabled modules from the permission list as well as denying their RPCs.
create or replace function public.get_my_school_permissions(p_school_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = pg_catalog
as $function$
declare
  internal_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into internal_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if internal_user_id is null then raise exception 'Active account required'; end if;
  return coalesce(array(
    select permission
    from unnest(private.school_member_effective_permissions(p_school_id,internal_user_id)) permission
    where private.school_feature_enabled(p_school_id,
      case split_part(permission,':',1)
        when 'students' then 'students'
        when 'academics' then 'academics'
        when 'attendance' then 'attendance'
        when 'finance' then 'finance'
        when 'notices' then 'communications'
        when 'staff' then 'staff'
        else 'unrestricted'
      end)
    order by permission
  ),array[]::text[]);
end;
$function$;

revoke all on function public.get_my_school_permissions(uuid) from public,anon;
grant execute on function public.get_my_school_permissions(uuid) to authenticated;

create or replace function public.get_school_feature_settings(p_school_id uuid)
returns table(feature_key text,enabled boolean,updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = public,private,pg_temp
as $function$
declare
  owner_user_id uuid;
begin
  select m.user_id into owner_user_id
  from public.school_memberships m
  join public.users u on u.id=m.user_id and u.auth_user_id=auth.uid() and u.status='active'
  where m.school_id=p_school_id and m.role='school_owner' and m.status='active'
  limit 1;
  if auth.uid() is null or owner_user_id is null then
    raise exception 'Only the school owner can manage school feature settings';
  end if;
  return query
  select keys.feature_key,coalesce(f.enabled,true),f.updated_at
  from (values ('students'),('academics'),('attendance'),('finance'),('communications'),('staff')) keys(feature_key)
  left join private.school_feature_settings f
    on f.school_id=p_school_id and f.feature_key=keys.feature_key
  order by keys.feature_key;
end;
$function$;

create or replace function public.update_school_feature_setting(p_school_id uuid,p_feature_key text,p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  actor_id uuid;
begin
  if p_feature_key is null or p_feature_key not in ('students','academics','attendance','finance','communications','staff') then
    raise exception 'Select a valid school feature';
  end if;
  if p_enabled is null then raise exception 'A feature setting is required'; end if;
  select m.user_id into actor_id
  from public.school_memberships m
  join public.users u on u.id=m.user_id and u.auth_user_id=auth.uid() and u.status='active'
  where m.school_id=p_school_id and m.role='school_owner' and m.status='active'
  limit 1;
  if auth.uid() is null or actor_id is null then
    raise exception 'Only the school owner can manage school feature settings';
  end if;

  insert into private.school_feature_settings(school_id,feature_key,enabled,updated_by,updated_at)
  values (p_school_id,p_feature_key,p_enabled,actor_id,now())
  on conflict (school_id,feature_key) do update
    set enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=excluded.updated_at;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (p_school_id,actor_id,'school.feature_setting.updated','school_feature_setting',p_school_id,
    jsonb_build_object('feature_key',p_feature_key,'enabled',p_enabled));
end;
$function$;

revoke all on function public.get_school_feature_settings(uuid) from public,anon;
revoke all on function public.update_school_feature_setting(uuid,text,boolean) from public,anon;
grant execute on function public.get_school_feature_settings(uuid) to authenticated;
grant execute on function public.update_school_feature_setting(uuid,text,boolean) to authenticated;
