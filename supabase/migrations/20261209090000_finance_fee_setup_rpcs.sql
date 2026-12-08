-- Audited school-scoped fee setup operations.
-- Browser roles remain read-only; only these RPCs may create fee setup records.

create or replace function public.create_fee_category(
  p_school_id uuid,
  p_code text,
  p_name text,
  p_description text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  normalized_code text;
  category_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to create fee categories';
  end if;

  normalized_code := upper(btrim(coalesce(p_code, '')));
  if normalized_code !~ '^[A-Z0-9_-]{2,32}$'
    or length(btrim(coalesce(p_name, ''))) not between 2 and 100
    or length(coalesce(p_description, '')) > 500 then
    raise exception 'The fee category details are invalid';
  end if;

  if not exists (select 1 from public.schools s where s.id=p_school_id and s.status='active') then
    raise exception 'An active school is required';
  end if;

  insert into public.fee_categories(school_id,code,name,description,created_by)
  values(p_school_id,normalized_code,btrim(p_name),btrim(coalesce(p_description,'')),actor_user_id)
  returning id into category_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_category.created','fee_category',category_id,
    jsonb_build_object('code',normalized_code,'name',btrim(p_name)));

  return jsonb_build_object('category_id',category_id,'code',normalized_code,'name',btrim(p_name),'is_active',true);
end;
$function$;

create or replace function public.create_fee_structure(
  p_school_id uuid,
  p_academic_year_id uuid,
  p_class_id uuid,
  p_category_id uuid,
  p_name text,
  p_amount numeric,
  p_due_date date default null,
  p_is_mandatory boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  structure_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to create fee structures';
  end if;

  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2)
    or length(btrim(coalesce(p_name, ''))) not between 2 and 120 then
    raise exception 'The fee structure details are invalid';
  end if;

  select s.currency_code into school_currency
  from public.schools s where s.id=p_school_id and s.status='active';
  if school_currency is null then raise exception 'An active school is required'; end if;

  if not exists (
    select 1 from public.academic_years y
    where y.id=p_academic_year_id and y.school_id=p_school_id and y.status in ('planned','active')
  ) then raise exception 'An available academic year in this school is required'; end if;

  if p_class_id is not null and not exists (
    select 1 from public.school_classes c
    where c.id=p_class_id and c.school_id=p_school_id and c.academic_year_id=p_academic_year_id
  ) then raise exception 'The selected class does not belong to this academic year'; end if;

  if not exists (
    select 1 from public.fee_categories c
    where c.id=p_category_id and c.school_id=p_school_id and c.is_active=true
  ) then raise exception 'An active fee category in this school is required'; end if;

  insert into public.fee_structures(
    school_id,academic_year_id,class_id,category_id,name,amount,currency_code,due_date,is_mandatory,created_by
  ) values (
    p_school_id,p_academic_year_id,p_class_id,p_category_id,btrim(p_name),p_amount,
    school_currency,p_due_date,coalesce(p_is_mandatory,true),actor_user_id
  ) returning id into structure_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_structure.created','fee_structure',structure_id,
    jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,
      'category_id',p_category_id,'amount',p_amount,'currency_code',school_currency));

  return jsonb_build_object('structure_id',structure_id,'name',btrim(p_name),
    'amount',p_amount,'currency_code',school_currency,'status','active');
end;
$function$;

revoke all on function public.create_fee_category(uuid,text,text,text) from public, anon;
revoke all on function public.create_fee_structure(uuid,uuid,uuid,uuid,text,numeric,date,boolean) from public, anon;
grant execute on function public.create_fee_category(uuid,text,text,text) to authenticated;
grant execute on function public.create_fee_structure(uuid,uuid,uuid,uuid,text,numeric,date,boolean) to authenticated;
