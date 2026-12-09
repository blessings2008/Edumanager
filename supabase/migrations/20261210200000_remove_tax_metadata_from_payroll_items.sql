-- Remove tax-specific metadata from payroll items. Schools manage deductions
-- directly; EduManager does not calculate taxable pay or withhold income tax.

drop function if exists public.save_school_staff_pay_item(uuid,uuid,uuid,text,text,numeric,boolean,date,date,boolean);
alter table public.school_staff_pay_items drop column if exists taxable;

drop function if exists public.get_school_staff_pay_items(uuid,uuid);
create function public.get_school_staff_pay_items(p_school_id uuid,p_membership_id uuid)
returns table(id uuid,item_name text,item_type text,amount numeric,effective_from date,effective_to date,is_active boolean)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  if not exists(
    select 1 from public.school_staff_profiles p
    where p.school_id=p_school_id and p.membership_id=p_membership_id
  ) then
    raise exception 'Staff member was not found in this school';
  end if;
  return query
  select i.id,i.item_name,i.item_type,i.amount,i.effective_from,i.effective_to,i.is_active
  from public.school_staff_pay_items i
  where i.school_id=p_school_id and i.membership_id=p_membership_id
  order by i.is_active desc,i.effective_from desc,i.item_name;
end;
$function$;
revoke all on function public.get_school_staff_pay_items(uuid,uuid) from public,anon;
grant execute on function public.get_school_staff_pay_items(uuid,uuid) to authenticated;

create function public.save_school_staff_pay_item(
  p_school_id uuid,
  p_membership_id uuid,
  p_item_id uuid,
  p_item_name text,
  p_item_type text,
  p_amount numeric,
  p_effective_from date,
  p_effective_to date,
  p_is_active boolean
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  result_id uuid;
  clean_name text:=nullif(btrim(coalesce(p_item_name,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to manage payroll compensation';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if not exists(
    select 1 from public.school_staff_profiles p
    where p.school_id=p_school_id and p.membership_id=p_membership_id
  ) then
    raise exception 'Staff member was not found in this school';
  end if;
  if clean_name is null or length(clean_name)>100
    or p_item_type not in ('allowance','employee_deduction','employer_contribution')
    or p_amount is null or p_amount<=0 or p_amount>100000000000
    or p_effective_from is null
    or (p_effective_to is not null and p_effective_to<p_effective_from) then
    raise exception 'Enter valid payroll item details';
  end if;

  if p_item_id is null then
    insert into public.school_staff_pay_items(
      school_id,membership_id,item_name,item_type,amount,effective_from,effective_to,
      is_active,created_by,updated_by
    ) values(
      p_school_id,p_membership_id,clean_name,p_item_type,p_amount,p_effective_from,
      p_effective_to,coalesce(p_is_active,true),actor_id,actor_id
    ) returning id into result_id;
  else
    update public.school_staff_pay_items
    set item_name=clean_name,item_type=p_item_type,amount=p_amount,
      effective_from=p_effective_from,effective_to=p_effective_to,
      is_active=coalesce(p_is_active,true),updated_by=actor_id
    where id=p_item_id and school_id=p_school_id and membership_id=p_membership_id
    returning id into result_id;
    if result_id is null then raise exception 'Payroll item was not found for this staff member'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.pay_item.saved','school_staff_pay_item',result_id,
    jsonb_build_object('membership_id',p_membership_id,'item_type',p_item_type,'effective_from',p_effective_from));
  return result_id;
end;
$function$;

revoke all on function public.save_school_staff_pay_item(uuid,uuid,uuid,text,text,numeric,date,date,boolean) from public,anon;
grant execute on function public.save_school_staff_pay_item(uuid,uuid,uuid,text,text,numeric,date,date,boolean) to authenticated;
