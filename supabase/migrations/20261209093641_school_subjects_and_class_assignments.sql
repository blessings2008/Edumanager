-- School subject catalogue and school-scoped class-subject assignments.
create table public.school_subjects (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
  name text not null check (length(btrim(name)) between 2 and 100),
  description text check (description is null or length(description)<=500),
  status text not null default 'active' check (status in ('active','archived')),
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_subjects_school_id_unique unique (school_id,id)
);
create unique index school_subjects_school_code_unique_idx
  on public.school_subjects(school_id,upper(code));
create index school_subjects_school_status_name_idx
  on public.school_subjects(school_id,status,name);

create table public.school_class_subjects (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  academic_year_id uuid not null,
  class_id uuid not null,
  subject_id uuid not null,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint school_class_subjects_school_id_unique unique (school_id,id),
  constraint school_class_subjects_unique unique (school_id,academic_year_id,class_id,subject_id),
  constraint school_class_subjects_year_same_school_fk
    foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint school_class_subjects_class_year_same_school_fk
    foreign key (school_id,class_id,academic_year_id)
    references public.school_classes(school_id,id,academic_year_id) on delete restrict,
  constraint school_class_subjects_subject_same_school_fk
    foreign key (school_id,subject_id)
    references public.school_subjects(school_id,id) on delete restrict
);
create index school_class_subjects_school_year_class_idx
  on public.school_class_subjects(school_id,academic_year_id,class_id);

alter table public.school_subjects enable row level security;
alter table public.school_class_subjects enable row level security;
revoke all on public.school_subjects,public.school_class_subjects from public,anon,authenticated,service_role;

create trigger school_subjects_set_updated_at
  before update on public.school_subjects
  for each row execute function public.set_updated_at();

create or replace function public.get_school_subjects(p_school_id uuid)
returns table (
  subject_id uuid,
  code text,
  name text,
  description text,
  subject_status text,
  assignment_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view school subjects';
  end if;

  return query
  select s.id,s.code,s.name,s.description,s.status,
    count(a.id),s.created_at,s.updated_at
  from public.school_subjects s
  left join public.school_class_subjects a
    on a.school_id=s.school_id and a.subject_id=s.id
  where s.school_id=p_school_id
  group by s.id
  order by s.status,s.name;
end;
$function$;

create or replace function public.get_school_class_subjects(
  p_school_id uuid,
  p_academic_year_id uuid default null
)
returns table (
  assignment_id uuid,
  academic_year_id uuid,
  academic_year_name text,
  class_id uuid,
  class_name text,
  stream text,
  subject_id uuid,
  subject_code text,
  subject_name text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view class subject assignments';
  end if;
  if p_academic_year_id is not null and not exists (
    select 1 from public.academic_years y
    where y.school_id=p_school_id and y.id=p_academic_year_id
  ) then raise exception 'Academic year not found in this school'; end if;

  return query
  select a.id,a.academic_year_id,y.name,c.id,c.name,c.stream,s.id,s.code,s.name,a.created_at
  from public.school_class_subjects a
  join public.academic_years y on y.school_id=a.school_id and y.id=a.academic_year_id
  join public.school_classes c on c.school_id=a.school_id and c.id=a.class_id and c.academic_year_id=a.academic_year_id
  join public.school_subjects s on s.school_id=a.school_id and s.id=a.subject_id
  where a.school_id=p_school_id
    and (p_academic_year_id is null or a.academic_year_id=p_academic_year_id)
  order by y.starts_on desc,c.name,c.stream,s.name;
end;
$function$;

create or replace function public.save_school_subject(
  p_school_id uuid,
  p_subject_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_status text
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  saved_id uuid;
  clean_code text:=upper(btrim(coalesce(p_code,'')));
  clean_name text:=btrim(coalesce(p_name,''));
  clean_description text:=nullif(btrim(coalesce(p_description,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage school subjects';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if clean_code !~ '^[A-Z0-9][A-Z0-9_-]{1,19}$' then
    raise exception 'Subject code must be 2–20 characters using letters, numbers, hyphens or underscores';
  end if;
  if length(clean_name)<2 or length(clean_name)>100 then
    raise exception 'Subject name must be between 2 and 100 characters';
  end if;
  if clean_description is not null and length(clean_description)>500 then
    raise exception 'Subject description cannot exceed 500 characters';
  end if;
  if p_status is null or p_status not in ('active','archived') then
    raise exception 'Select a valid subject status';
  end if;

  if p_subject_id is null then
    insert into public.school_subjects(school_id,code,name,description,status,created_by,updated_by)
    values(p_school_id,clean_code,clean_name,clean_description,p_status,actor_id,actor_id)
    returning id into saved_id;
  else
    update public.school_subjects s
    set code=clean_code,name=clean_name,description=clean_description,status=p_status,updated_by=actor_id
    where s.id=p_subject_id and s.school_id=p_school_id
    returning s.id into saved_id;
    if saved_id is null then raise exception 'Subject not found in this school'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when p_subject_id is null then 'school.subject.created' else 'school.subject.updated' end,
    'school_subject',saved_id,jsonb_build_object('code',clean_code,'status',p_status));
  return saved_id;
exception
  when unique_violation then raise exception 'A subject with this code already exists in this school';
end;
$function$;

create or replace function public.set_school_class_subject(
  p_school_id uuid,
  p_academic_year_id uuid,
  p_class_id uuid,
  p_subject_id uuid,
  p_assigned boolean
)
returns jsonb
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  assignment_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage class subject assignments';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  if p_assigned then
    if not exists (
      select 1 from public.academic_years y
      join public.school_classes c on c.school_id=y.school_id and c.academic_year_id=y.id
      join public.school_subjects s on s.school_id=y.school_id
      where y.school_id=p_school_id and y.id=p_academic_year_id
        and c.id=p_class_id and c.status='active'
        and s.id=p_subject_id and s.status='active'
    ) then raise exception 'Select an active subject and a class belonging to the selected academic year'; end if;

    insert into public.school_class_subjects(school_id,academic_year_id,class_id,subject_id,created_by)
    values(p_school_id,p_academic_year_id,p_class_id,p_subject_id,actor_id)
    on conflict (school_id,academic_year_id,class_id,subject_id) do nothing
    returning id into assignment_id;

    if assignment_id is not null then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,'school.class_subject.assigned','school_class_subject',assignment_id,
        jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,'subject_id',p_subject_id));
    end if;
  else
    delete from public.school_class_subjects a
    where a.school_id=p_school_id and a.academic_year_id=p_academic_year_id
      and a.class_id=p_class_id and a.subject_id=p_subject_id
    returning a.id into assignment_id;

    if assignment_id is not null then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,'school.class_subject.unassigned','school_class_subject',assignment_id,
        jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,'subject_id',p_subject_id));
    end if;
  end if;

  return jsonb_build_object('assigned',coalesce(p_assigned,false),'assignment_id',assignment_id);
end;
$function$;

revoke all on function public.get_school_subjects(uuid) from public,anon;
revoke all on function public.get_school_class_subjects(uuid,uuid) from public,anon;
revoke all on function public.save_school_subject(uuid,uuid,text,text,text,text) from public,anon;
revoke all on function public.set_school_class_subject(uuid,uuid,uuid,uuid,boolean) from public,anon;
grant execute on function public.get_school_subjects(uuid) to authenticated;
grant execute on function public.get_school_class_subjects(uuid,uuid) to authenticated;
grant execute on function public.save_school_subject(uuid,uuid,text,text,text,text) to authenticated;
grant execute on function public.set_school_class_subject(uuid,uuid,uuid,uuid,boolean) to authenticated;
