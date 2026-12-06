-- Qualify columns that overlap RETURNS TABLE output names in PL/pgSQL.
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
set search_path = pg_catalog
as $school_people$
declare
  actor_user_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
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
$school_people$;
