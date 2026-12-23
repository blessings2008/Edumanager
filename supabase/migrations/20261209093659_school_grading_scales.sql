-- School-configurable grading bands; no grading convention is assumed by default.
create table public.school_grade_bands (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  grade_code text not null,
  label text not null,
  min_percentage numeric(5,2) not null,
  max_percentage numeric(5,2) not null,
  sort_order integer not null,
  remark text not null default '',
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_grade_bands_code_nonblank check (length(btrim(grade_code)) between 1 and 12),
  constraint school_grade_bands_label_nonblank check (length(btrim(label)) between 1 and 80),
  constraint school_grade_bands_percentage_range check (
    min_percentage>=0 and max_percentage<=100 and min_percentage<=max_percentage
  ),
  constraint school_grade_bands_sort_order_positive check (sort_order>0),
  constraint school_grade_bands_remark_length check (length(remark)<=240),
  constraint school_grade_bands_school_code_unique unique (school_id,grade_code),
  constraint school_grade_bands_school_order_unique unique (school_id,sort_order),
  constraint school_grade_bands_school_id_unique unique (school_id,id)
);
create index school_grade_bands_school_order_idx
  on public.school_grade_bands(school_id,sort_order,min_percentage desc);
alter table public.school_grade_bands enable row level security;
revoke all on public.school_grade_bands from public,anon,authenticated,service_role;
create trigger school_grade_bands_set_updated_at
  before update on public.school_grade_bands
  for each row execute function public.set_updated_at();

create or replace function public.get_school_grade_bands(p_school_id uuid)
returns table (
  grade_band_id uuid,
  grade_code text,
  label text,
  min_percentage numeric,
  max_percentage numeric,
  sort_order integer,
  remark text
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view school grading scales';
  end if;
  return query
  select b.id,b.grade_code,b.label,b.min_percentage,b.max_percentage,b.sort_order,b.remark
  from public.school_grade_bands b
  where b.school_id=p_school_id
  order by b.sort_order,b.min_percentage desc;
end;
$function$;

create or replace function public.save_school_grade_band(
  p_school_id uuid,
  p_grade_band_id uuid,
  p_grade_code text,
  p_label text,
  p_min_percentage numeric,
  p_max_percentage numeric,
  p_sort_order integer,
  p_remark text default ''
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  grade_band_id uuid;
  clean_code text:=upper(btrim(coalesce(p_grade_code,'')));
  clean_label text:=btrim(coalesce(p_label,''));
  clean_remark text:=btrim(coalesce(p_remark,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage school grading scales';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if clean_code='' or length(clean_code)>12 or clean_label='' or length(clean_label)>80 then
    raise exception 'Enter a grade code and label within the allowed lengths';
  end if;
  if p_min_percentage is null or p_max_percentage is null
    or p_min_percentage<0 or p_max_percentage>100 or p_min_percentage>p_max_percentage
    or p_min_percentage<>round(p_min_percentage,2) or p_max_percentage<>round(p_max_percentage,2)
    or p_sort_order is null or p_sort_order<1 or length(clean_remark)>240 then
    raise exception 'Enter a valid percentage range, display order and remark';
  end if;

  -- Serialize edits per school so two concurrent saves cannot create overlapping bands.
  perform 1 from public.schools s where s.id=p_school_id for update;
  if not found then raise exception 'The selected school could not be found'; end if;
  if exists (
    select 1 from public.school_grade_bands b
    where b.school_id=p_school_id
      and (p_grade_band_id is null or b.id<>p_grade_band_id)
      and p_min_percentage<=b.max_percentage
      and p_max_percentage>=b.min_percentage
  ) then raise exception 'Grading percentage ranges cannot overlap'; end if;

  if p_grade_band_id is null then
    insert into public.school_grade_bands(
      school_id,grade_code,label,min_percentage,max_percentage,sort_order,remark,created_by,updated_by
    ) values (
      p_school_id,clean_code,clean_label,p_min_percentage,p_max_percentage,p_sort_order,clean_remark,actor_id,actor_id
    ) returning id into grade_band_id;
  else
    update public.school_grade_bands
    set grade_code=clean_code,label=clean_label,min_percentage=p_min_percentage,
        max_percentage=p_max_percentage,sort_order=p_sort_order,remark=clean_remark,updated_by=actor_id
    where school_id=p_school_id and id=p_grade_band_id
    returning id into grade_band_id;
    if grade_band_id is null then raise exception 'The selected grade band could not be found'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when p_grade_band_id is null then 'academics.grade_band.created' else 'academics.grade_band.updated' end,
    'school_grade_band',grade_band_id,
    jsonb_build_object('grade_code',clean_code,'min_percentage',p_min_percentage,
      'max_percentage',p_max_percentage,'sort_order',p_sort_order));
  return grade_band_id;
end;
$function$;

create or replace function public.delete_school_grade_band(p_school_id uuid,p_grade_band_id uuid)
returns boolean
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  removed_count integer;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage school grading scales';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  delete from public.school_grade_bands where school_id=p_school_id and id=p_grade_band_id;
  get diagnostics removed_count=row_count;
  if removed_count=0 then return false; end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'academics.grade_band.deleted','school_grade_band',p_grade_band_id,'{}'::jsonb);
  return true;
end;
$function$;

revoke all on function public.get_school_grade_bands(uuid) from public,anon;
revoke all on function public.save_school_grade_band(uuid,uuid,text,text,numeric,numeric,integer,text) from public,anon;
revoke all on function public.delete_school_grade_band(uuid,uuid) from public,anon;
grant execute on function public.get_school_grade_bands(uuid) to authenticated;
grant execute on function public.save_school_grade_band(uuid,uuid,text,text,numeric,numeric,integer,text) to authenticated;
grant execute on function public.delete_school_grade_band(uuid,uuid) to authenticated;

comment on table public.school_grade_bands is
  'School-configured, non-overlapping percentage bands. No default grading convention is imposed.';
