-- Explicit allocation only. No historical backfill and no ledger posting yet.
-- Allocations are made as a complete set; retries must match the stored set.
create or replace function public.allocate_fee_payment_to_charges(
  p_school_id uuid, p_payment_id uuid, p_allocations jsonb
) returns jsonb
language plpgsql security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  payment_row public.fee_payments%rowtype;
  charge_row public.student_fee_charges%rowtype;
  item jsonb;
  charge_id uuid;
  amt numeric;
  total numeric := 0;
  used numeric;
  seen uuid[] := array[]::uuid[];
  existing_count integer;
  matching_count integer := 0;
begin
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if auth.uid() is null or actor_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_allocations is null or jsonb_typeof(p_allocations)<>'array'
    or jsonb_array_length(p_allocations) not between 1 and 50 then
    raise exception 'Provide between 1 and 50 charge allocations';
  end if;
  select * into payment_row from public.fee_payments p
    where p.school_id=p_school_id and p.id=p_payment_id for update;
  if not found or payment_row.status<>'confirmed' or payment_row.account_student_id is null
    or payment_row.account_academic_year_id is null then
    raise exception 'A confirmed student-account payment is required';
  end if;
  -- Serialize against other allocations for the same student/year.
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||
    payment_row.account_student_id::text||':'||payment_row.account_academic_year_id::text,0));
  select count(*) into existing_count from public.fee_payment_charge_allocations a
    where a.school_id=p_school_id and a.payment_id=p_payment_id;
  for item in select value from jsonb_array_elements(p_allocations) loop
    if jsonb_typeof(item)<>'object'
      or coalesce(item->>'chargeId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(item->>'amount','') !~ '^[0-9]+([.][0-9]{1,2})?$' then
      raise exception 'Invalid charge allocation';
    end if;
    charge_id := (item->>'chargeId')::uuid;
    amt := (item->>'amount')::numeric;
    if amt<=0 or charge_id=any(seen) then raise exception 'Invalid or duplicate charge allocation'; end if;
    seen := array_append(seen,charge_id);
    select * into charge_row from public.student_fee_charges c
      where c.school_id=p_school_id and c.id=charge_id;
    if not found or charge_row.student_id<>payment_row.account_student_id
      or charge_row.academic_year_id<>payment_row.account_academic_year_id
      or charge_row.currency_code<>payment_row.currency_code then
      raise exception 'Charge must match payment school, student, year and currency';
    end if;
    total := total+amt;
    if existing_count>0 then
      if exists(select 1 from public.fee_payment_charge_allocations a
        where a.school_id=p_school_id and a.payment_id=p_payment_id
          and a.charge_id=charge_row.id and a.amount=amt) then
        matching_count := matching_count+1;
      end if;
    else
      select coalesce(sum(a.amount),0) into used
      from public.fee_payment_charge_allocations a
      join public.fee_payments p on p.school_id=a.school_id and p.id=a.payment_id
      where a.school_id=p_school_id and a.charge_id=charge_row.id and p.status='confirmed';
      if used+amt>charge_row.amount then raise exception 'Allocation exceeds remaining charge'; end if;
    end if;
  end loop;
  if total<>payment_row.amount then raise exception 'Allocations must equal the receipt total'; end if;
  if existing_count>0 then
    if matching_count<>existing_count or matching_count<>cardinality(seen) then
      raise exception 'This payment already has a different allocation';
    end if;
    return jsonb_build_object('paymentId',p_payment_id,'alreadyAllocated',true);
  end if;
  for item in select value from jsonb_array_elements(p_allocations) loop
    insert into public.fee_payment_charge_allocations(school_id,payment_id,charge_id,amount,created_by)
    values(p_school_id,p_payment_id,(item->>'chargeId')::uuid,(item->>'amount')::numeric,actor_id);
  end loop;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'finance.fee_payment.allocated','fee_payment',p_payment_id,
    jsonb_build_object('allocations',p_allocations));
  return jsonb_build_object('paymentId',p_payment_id,'alreadyAllocated',false);
end;
$function$;
revoke all on function public.allocate_fee_payment_to_charges(uuid,uuid,jsonb) from public,anon;
grant execute on function public.allocate_fee_payment_to_charges(uuid,uuid,jsonb) to authenticated;
