-- School-scoped notices and announcements.
-- Notices are stored in the database; publishing does not send external messages.
create table public.school_notices (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  title text not null check (length(btrim(title)) between 3 and 120),
  body text not null check (length(btrim(body)) between 10 and 5000),
  category text not null check (category in ('academic','events','administration','urgent')),
  audience text not null check (audience in ('all_school','students','teaching_staff','parents_guardians','all_staff')),
  status text not null default 'draft' check (status in ('draft','published','archived')),
  pinned boolean not null default false,
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  published_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_notices_id_school_unique unique (id,school_id),
  constraint school_notices_pinned_published check (not pinned or status='published'),
  constraint school_notices_archived_state check ((status='archived') = (archived_at is not null))
);

create index school_notices_school_status_created_idx
  on public.school_notices(school_id,status,created_at desc);
create index school_notices_school_pinned_published_idx
  on public.school_notices(school_id,pinned desc,published_at desc)
  where status='published';

alter table public.school_notices enable row level security;
revoke all on public.school_notices from public,anon,authenticated,service_role;

create trigger school_notices_set_updated_at
  before update on public.school_notices
  for each row execute function public.set_updated_at();

-- Extend the role ceilings. Individual membership overrides still apply.
create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $function$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write']::text[]
    when 'school_admin' then array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write','notices:read']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$function$;

revoke all on function private.school_role_permissions(text) from public,anon,authenticated;

create or replace function public.get_school_notices(
  p_school_id uuid,
  p_status text default 'all',
  p_category text default null,
  p_search text default null,
  p_limit integer default 100
)
returns table (
  notice_id uuid,
  title text,
  body text,
  category text,
  audience text,
  notice_status text,
  pinned boolean,
  published_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  author_name text
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:read') then
    raise exception 'You do not have permission to view school notices';
  end if;
  if p_status is null or p_status not in ('all','draft','published','archived') then
    raise exception 'Select a valid notice status';
  end if;
  if p_category is not null and p_category not in ('academic','events','administration','urgent') then
    raise exception 'Select a valid notice category';
  end if;
  if p_limit is null or p_limit<1 or p_limit>200 then
    raise exception 'Notice page size must be between 1 and 200';
  end if;

  return query
  select n.id,n.title,n.body,n.category,n.audience,n.status,n.pinned,
    n.published_at,n.archived_at,n.created_at,n.updated_at,coalesce(u.full_name,'School member')
  from public.school_notices n
  join public.schools s on s.id=n.school_id and s.status='active'
  left join public.users u on u.id=n.updated_by
  where n.school_id=p_school_id
    and (p_status='all' or n.status=p_status)
    and (p_category is null or n.category=p_category)
    and (private.has_school_permission(p_school_id,'notices:write') or n.status='published')
    and (nullif(btrim(p_search),'') is null
      or n.title ilike '%'||btrim(p_search)||'%'
      or n.body ilike '%'||btrim(p_search)||'%')
  order by n.pinned desc,n.created_at desc
  limit p_limit;
end;
$function$;

create or replace function public.save_school_notice(
  p_school_id uuid,
  p_notice_id uuid,
  p_title text,
  p_body text,
  p_category text,
  p_audience text,
  p_status text,
  p_pinned boolean default false
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  saved_id uuid;
  clean_title text:=btrim(coalesce(p_title,''));
  clean_body text:=btrim(coalesce(p_body,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to create or update school notices';
  end if;
  select u.id into actor_id
  from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  if length(clean_title)<3 or length(clean_title)>120 then
    raise exception 'Notice title must be between 3 and 120 characters';
  end if;
  if length(clean_body)<10 or length(clean_body)>5000 then
    raise exception 'Notice message must be between 10 and 5000 characters';
  end if;
  if p_category is null or p_category not in ('academic','events','administration','urgent') then
    raise exception 'Select a valid notice category';
  end if;
  if p_audience is null or p_audience not in ('all_school','students','teaching_staff','parents_guardians','all_staff') then
    raise exception 'Select a valid notice audience';
  end if;
  if p_status is null or p_status not in ('draft','published','archived') then
    raise exception 'Select a valid notice status';
  end if;
  if coalesce(p_pinned,false) and p_status<>'published' then
    raise exception 'Only published notices can be pinned';
  end if;

  if p_notice_id is null then
    insert into public.school_notices(
      school_id,title,body,category,audience,status,pinned,created_by,updated_by,published_at,archived_at
    ) values (
      p_school_id,clean_title,clean_body,p_category,p_audience,p_status,
      coalesce(p_pinned,false),actor_id,actor_id,
      case when p_status='published' then now() else null end,
      case when p_status='archived' then now() else null end
    ) returning id into saved_id;
  else
    update public.school_notices n
    set title=clean_title,body=clean_body,category=p_category,audience=p_audience,
      status=p_status,pinned=coalesce(p_pinned,false),updated_by=actor_id,
      published_at=case
        when p_status='published' then coalesce(n.published_at,now())
        else null
      end,
      archived_at=case when p_status='archived' then coalesce(n.archived_at,now()) else null end
    where n.id=p_notice_id and n.school_id=p_school_id
    returning n.id into saved_id;
    if saved_id is null then raise exception 'Notice not found in this school'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (
    p_school_id,actor_id,
    case when p_notice_id is null then 'school.notice.created' else 'school.notice.updated' end,
    'school_notice',saved_id,
    jsonb_build_object('status',p_status,'category',p_category,'audience',p_audience,'pinned',coalesce(p_pinned,false))
  );
  return saved_id;
end;
$function$;

revoke all on function public.get_school_notices(uuid,text,text,text,integer) from public,anon;
revoke all on function public.save_school_notice(uuid,uuid,text,text,text,text,text,boolean) from public,anon;
grant execute on function public.get_school_notices(uuid,text,text,text,integer) to authenticated;
grant execute on function public.save_school_notice(uuid,uuid,text,text,text,text,text,boolean) to authenticated;
