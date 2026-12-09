-- School-wide profile settings are owner-managed; sensitive identity and finance fields remain immutable here.
create or replace function public.get_school_settings(p_school_id uuid)
returns table (
  school_id uuid,
  school_number text,
  school_name text,
  school_slug text,
  school_type text,
  education_levels text[],
  registration_number text,
  phone text,
  email text,
  website text,
  district text,
  physical_address text,
  country_code text,
  timezone text,
  currency_code text,
  school_status text,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'school:manage') then
    raise exception 'Only the school owner can view school-wide settings';
  end if;

  return query
  select s.id,s.school_number,s.name,s.slug,s.school_type,s.education_levels,
    s.registration_number,s.phone,s.email,s.website,s.district,s.physical_address,
    s.country_code::text,s.timezone,s.currency_code::text,s.status,s.updated_at
  from public.schools s
  where s.id=p_school_id and s.status='active';
  if not found then raise exception 'Active school not found'; end if;
end;
$function$;

create or replace function public.update_school_settings(
  p_school_id uuid,
  p_school_name text,
  p_school_type text,
  p_education_levels text[],
  p_registration_number text,
  p_phone text,
  p_email text,
  p_website text,
  p_district text,
  p_physical_address text
)
returns jsonb
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  updated_row public.schools%rowtype;
  clean_name text:=btrim(coalesce(p_school_name,''));
  clean_email text:=nullif(lower(btrim(coalesce(p_email,''))),'');
  clean_website text:=nullif(btrim(coalesce(p_website,'')),'');
  clean_registration text:=nullif(btrim(coalesce(p_registration_number,'')),'');
  clean_phone text:=nullif(btrim(coalesce(p_phone,'')),'');
  clean_district text:=nullif(btrim(coalesce(p_district,'')),'');
  clean_address text:=nullif(btrim(coalesce(p_physical_address,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'school:manage') then
    raise exception 'Only the school owner can update school-wide settings';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  if length(clean_name)<2 or length(clean_name)>160 then
    raise exception 'School name must be between 2 and 160 characters';
  end if;
  if p_school_type is null or p_school_type not in ('government','private','faith_based','community','international','other') then
    raise exception 'Select a valid school type';
  end if;
  if p_education_levels is null or cardinality(p_education_levels)<1 or cardinality(p_education_levels)>6
    or not (p_education_levels <@ array['early_childhood','primary','secondary','college','technical_vocational','other']::text[]) then
    raise exception 'Select at least one valid education level';
  end if;
  if clean_registration is not null and length(clean_registration)>80 then
    raise exception 'Registration number cannot exceed 80 characters';
  end if;
  if clean_phone is not null and length(clean_phone)>30 then
    raise exception 'School phone number cannot exceed 30 characters';
  end if;
  if clean_email is not null and (length(clean_email)>160 or clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'Enter a valid school email address';
  end if;
  if clean_website is not null and (length(clean_website)>200 or clean_website !~* '^https?://') then
    raise exception 'School website must start with https:// or http:// and be no longer than 200 characters';
  end if;
  if clean_district is not null and length(clean_district)>80 then
    raise exception 'District cannot exceed 80 characters';
  end if;
  if clean_address is not null and length(clean_address)>240 then
    raise exception 'Physical address cannot exceed 240 characters';
  end if;

  update public.schools s
  set name=clean_name,school_type=p_school_type,education_levels=array(
      select distinct level from unnest(p_education_levels) level order by level
    ),
    registration_number=clean_registration,phone=clean_phone,email=clean_email,
    website=clean_website,district=clean_district,physical_address=clean_address,
    updated_at=now()
  where s.id=p_school_id and s.status='active'
  returning s.* into updated_row;
  if updated_row.id is null then raise exception 'Active school not found'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (
    p_school_id,actor_id,'school.settings.updated','school',p_school_id,
    jsonb_build_object(
      'school_type',updated_row.school_type,
      'education_levels',updated_row.education_levels,
      'has_registration_number',updated_row.registration_number is not null,
      'has_phone',updated_row.phone is not null,
      'has_email',updated_row.email is not null,
      'has_website',updated_row.website is not null
    )
  );

  return jsonb_build_object('school_id',updated_row.id,'school_name',updated_row.name,'updated_at',updated_row.updated_at);
end;
$function$;

revoke all on function public.get_school_settings(uuid) from public,anon;
revoke all on function public.update_school_settings(uuid,text,text,text[],text,text,text,text,text,text) from public,anon;
grant execute on function public.get_school_settings(uuid) to authenticated;
grant execute on function public.update_school_settings(uuid,text,text,text[],text,text,text,text,text,text) to authenticated;
