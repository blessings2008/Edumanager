-- Separate Basic/manual fee recording from advanced accounting entitlements.
-- The general finance permission must require the full finance entitlement.
CREATE OR REPLACE FUNCTION private.has_school_permission(p_school_id uuid, p_permission text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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


CREATE OR REPLACE FUNCTION private.has_school_manual_finance_permission(p_school_id uuid, p_permission text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
declare
  internal_user_id uuid;
  access_result jsonb;
  is_read_permission boolean;
begin
  if auth.uid() is null or p_school_id is null or p_permission is null
    or p_permission not in ('finance:read','finance:write') then return false; end if;

  select u.id into internal_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if internal_user_id is null then return false; end if;
  if not (p_permission = any(private.school_member_effective_permissions(p_school_id,internal_user_id))) then return false; end if;
  if not private.school_feature_enabled(p_school_id,'finance') then return false; end if;

  access_result := public.platform_check_school_entitlement(auth.uid(),p_school_id,'finance_manual_recording');
  if coalesce((access_result->>'allowed')::boolean,false) is not true then return false; end if;

  is_read_permission := p_permission like '%:read';
  if not is_read_permission then
    access_result := public.platform_check_school_entitlement(auth.uid(),p_school_id,'school_access');
    if coalesce((access_result->>'allowed')::boolean,false) is not true
      or access_result->>'accessMode'='read_only' then return false; end if;
  end if;
  return true;
end;
$function$;

REVOKE ALL ON FUNCTION private.has_school_manual_finance_permission(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.has_school_manual_finance_permission(uuid,text) TO authenticated,service_role;


CREATE OR REPLACE FUNCTION public.create_class_fee_package(p_school_id uuid, p_academic_year_id uuid, p_academic_term_id uuid, p_class_id uuid, p_name text, p_due_date date, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  v_package_id uuid;
  item jsonb;
  item_category uuid;
  item_name text;
  item_amount numeric(14,2);
  item_mandatory boolean;
  item_position integer := 0;
  item_count integer := 0;
  student_count integer := 0;
  charge_count integer := 0;
  student_row record;
  package_item record;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to create class fee packages';
  end if;

  select s.currency_code into school_currency from public.schools s
    where s.id=p_school_id and s.status='active';
  if school_currency is null then raise exception 'An active school is required'; end if;
  if not exists(select 1 from public.academic_years y
    where y.id=p_academic_year_id and y.school_id=p_school_id and y.status in ('planned','active')) then
    raise exception 'An available academic year in this school is required';
  end if;
  if p_academic_term_id is not null and not exists(select 1 from public.academic_terms t
    where t.id=p_academic_term_id and t.school_id=p_school_id and t.academic_year_id=p_academic_year_id) then
    raise exception 'The selected term does not belong to this academic year';
  end if;
  if p_class_id is not null and not exists(select 1 from public.school_classes c
    where c.id=p_class_id and c.school_id=p_school_id and c.academic_year_id=p_academic_year_id) then
    raise exception 'The selected class does not belong to this academic year';
  end if;
  if length(btrim(coalesce(p_name,''))) not between 2 and 120 then
    raise exception 'Enter a valid fee package name';
  end if;
  if p_items is null or jsonb_typeof(p_items)<>'array'
    or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>50 then
    raise exception 'A fee package must contain between 1 and 50 items';
  end if;

  insert into public.fee_packages(school_id,academic_year_id,academic_term_id,class_id,name,due_date,created_by)
  values(p_school_id,p_academic_year_id,p_academic_term_id,p_class_id,btrim(p_name),p_due_date,actor_user_id)
  returning id into v_package_id;

  for item in select value from jsonb_array_elements(p_items)
  loop
    item_category := nullif(item->>'categoryId','')::uuid;
    item_name := btrim(coalesce(item->>'name',''));
    item_amount := nullif(item->>'amount','')::numeric;
    item_mandatory := coalesce((item->>'isMandatory')::boolean,true);
    if jsonb_typeof(item)<>'object' or item_category is null
      or length(item_name) not between 2 and 120
      or item_amount is null or item_amount<=0 or item_amount<>round(item_amount,2) then
      raise exception 'A fee package item contains invalid category, name or amount';
    end if;
    if not exists(select 1 from public.fee_categories c
      where c.id=item_category and c.school_id=p_school_id and c.is_active) then
      raise exception 'Every package item must use an active fee category in this school';
    end if;
    insert into public.fee_package_items(school_id,package_id,category_id,name,amount,is_mandatory,position)
    values(p_school_id,v_package_id,item_category,item_name,item_amount,item_mandatory,item_position);
    item_position := item_position+1;
    item_count := item_count+1;
  end loop;

  if not exists(select 1 from public.fee_package_items i
    where i.school_id=p_school_id and i.package_id=v_package_id and i.is_mandatory) then
    raise exception 'At least one item must be mandatory so student balances can be created';
  end if;

  for student_row in
    select distinct s.id as student_id, ce.class_id
    from public.class_enrolments ce
    join public.students s on s.id=ce.student_id and s.school_id=ce.school_id
    where ce.school_id=p_school_id and ce.academic_year_id=p_academic_year_id
      and ce.status='active' and s.status='active'
      and (p_class_id is null or ce.class_id=p_class_id)
    order by s.id,ce.class_id
  loop
    for package_item in
      select i.* from public.fee_package_items i
      where i.school_id=p_school_id and i.package_id=v_package_id and i.is_mandatory
      order by i.position
    loop
      insert into public.student_fee_charges(
        school_id,student_id,academic_year_id,class_id,package_id,package_item_id,
        category_id,description,amount,currency_code,due_date,created_by
      ) values (
        p_school_id,student_row.student_id,p_academic_year_id,student_row.class_id,
        v_package_id,package_item.id,package_item.category_id,package_item.name,
        package_item.amount,school_currency,p_due_date,actor_user_id
      ) on conflict(package_id,student_id,package_item_id) do nothing;
      if found then charge_count:=charge_count+1; end if;
    end loop;
    student_count:=student_count+1;
  end loop;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_package.created','fee_package',v_package_id,
    jsonb_build_object('name',btrim(p_name),'academic_year_id',p_academic_year_id,
      'academic_term_id',p_academic_term_id,'class_id',p_class_id,'item_count',item_count,
      'student_count',student_count,'charge_count',charge_count,'currency_code',school_currency));

  return jsonb_build_object('package_id',v_package_id,'name',btrim(p_name),
    'item_count',item_count,'student_count',student_count,'charge_count',charge_count,
    'currency_code',school_currency,'status','active');
end;
$function$;


CREATE OR REPLACE FUNCTION public.create_fee_category(p_school_id uuid, p_code text, p_name text, p_description text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  normalized_code text;
  category_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:write') then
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


CREATE OR REPLACE FUNCTION public.create_fee_structure(p_school_id uuid, p_academic_year_id uuid, p_class_id uuid, p_category_id uuid, p_name text, p_amount numeric, p_due_date date DEFAULT NULL::date, p_is_mandatory boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  structure_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:write') then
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


CREATE OR REPLACE FUNCTION public.get_fee_payment_receipt(p_school_id uuid, p_payment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  recorded_by_name text;
  legacy_allocations jsonb;
  account_allocations jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:read') then
    raise exception 'You do not have permission to view fee receipts';
  end if;

  select * into payment_row
  from public.fee_payments p
  where p.id = p_payment_id and p.school_id = p_school_id;
  if payment_row.id is null then
    raise exception 'Payment receipt was not found in this school';
  end if;

  select u.full_name into recorded_by_name
  from public.users u
  where u.id = payment_row.recorded_by;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationType', 'invoice',
    'invoiceId', i.id,
    'invoiceNumber', i.invoice_number,
    'studentId', i.student_id,
    'studentName', concat_ws(' ', s.first_name, nullif(s.other_names,''), s.last_name),
    'amount', a.amount
  ) order by i.invoice_number), '[]'::jsonb)
  into legacy_allocations
  from public.fee_payment_allocations a
  join public.student_invoices i
    on i.id = a.invoice_id and i.school_id = a.school_id
  join public.students s
    on s.id = i.student_id and s.school_id = i.school_id
  where a.school_id = p_school_id and a.payment_id = p_payment_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationType', 'student_account',
    'invoiceId', null,
    'invoiceNumber', null,
    'studentId', a.student_id,
    'studentName', concat_ws(' ', s.first_name, nullif(s.other_names,''), s.last_name),
    'academicYearId', a.academic_year_id,
    'amount', a.amount
  ) order by s.last_name,s.first_name), '[]'::jsonb)
  into account_allocations
  from public.fee_payment_account_allocations a
  join public.students s
    on s.id = a.student_id and s.school_id = a.school_id
  where a.school_id = p_school_id and a.payment_id = p_payment_id;

  return jsonb_build_object(
    'id', payment_row.id,
    'receiptNumber', payment_row.receipt_number,
    'amount', payment_row.amount,
    'currencyCode', payment_row.currency_code,
    'paymentMethod', payment_row.payment_method,
    'status', payment_row.status,
    'payerName', payment_row.payer_name,
    'reference', payment_row.reference,
    'notes', payment_row.notes,
    'paidAt', payment_row.paid_at,
    'recordedAt', payment_row.created_at,
    'recordedBy', coalesce(recorded_by_name, 'School finance team'),
    'reversedAt', payment_row.reversed_at,
    'reversalReason', payment_row.reversal_reason,
    'allocations', coalesce(legacy_allocations, '[]'::jsonb) || coalesce(account_allocations, '[]'::jsonb)
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.record_fee_account_payment(p_school_id uuid, p_student_id uuid, p_academic_year_id uuid, p_amount numeric, p_payment_method text, p_reference text DEFAULT ''::text, p_payer_name text DEFAULT ''::text, p_paid_at timestamp with time zone DEFAULT now(), p_notes text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_student_id::text||':'||p_academic_year_id::text,0));
  select c.school_id,c.student_id,c.academic_year_id,c.currency_code,
    coalesce(sum(c.amount),0)::numeric(14,2) as charged_total
  into account_row
  from public.student_fee_charges c
  where c.school_id=p_school_id and c.student_id=p_student_id
    and c.academic_year_id=p_academic_year_id
  group by c.school_id,c.student_id,c.academic_year_id,c.currency_code;
  if account_row.student_id is null then
    raise exception 'No fee balance exists for this student and academic year';
  end if;
  select account_row.charged_total-coalesce(sum(a.amount),0) into outstanding
  from public.fee_payment_account_allocations a
  join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
  where a.school_id=p_school_id and a.student_id=p_student_id
    and a.academic_year_id=p_academic_year_id and p.status='confirmed';
  outstanding:=coalesce(outstanding,account_row.charged_total);
  if outstanding<=0 or p_amount>outstanding then
    raise exception 'Payment exceeds the student''s outstanding fee balance';
  end if;

  loop
    receipt:='EDU-'||to_char(paid_at_value at time zone 'Africa/Blantyre','YYYY')||'-'||private.random_numeric_code(8);
    exit when not exists(select 1 from public.fee_payments p
      where p.school_id=p_school_id and p.receipt_number=receipt);
  end loop;

  insert into public.fee_payments(
    school_id,receipt_number,amount,currency_code,payment_method,payer_name,
    reference,notes,paid_at,recorded_by,account_student_id,account_academic_year_id
  ) values (
    p_school_id,receipt,p_amount,account_row.currency_code,p_payment_method,
    coalesce(nullif(btrim(p_payer_name),''),''),coalesce(nullif(btrim(p_reference),''),''),
    coalesce(nullif(btrim(p_notes),''),''),paid_at_value,actor_user_id,
    p_student_id,p_academic_year_id
  ) returning id into payment_id;

  insert into public.fee_payment_account_allocations(
    school_id,payment_id,student_id,academic_year_id,amount
  ) values(p_school_id,payment_id,p_student_id,p_academic_year_id,p_amount);

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_payment.recorded','fee_payment',payment_id,
    jsonb_build_object('student_id',p_student_id,'academic_year_id',p_academic_year_id,
      'amount',p_amount,'currency_code',account_row.currency_code,
      'payment_method',p_payment_method,'receipt_number',receipt));

  return jsonb_build_object('payment_id',payment_id,'receipt_number',receipt,
    'amount',p_amount,'currency_code',account_row.currency_code,
    'outstanding_balance',outstanding-p_amount);
end;
$function$;


CREATE OR REPLACE FUNCTION public.record_fee_payment(p_school_id uuid, p_invoice_id uuid, p_amount numeric, p_payment_method text, p_reference text DEFAULT ''::text, p_payer_name text DEFAULT ''::text, p_paid_at timestamp with time zone DEFAULT now(), p_notes text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  invoice_row public.student_invoices%rowtype;
  invoice_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_manual_finance_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;
  select * into invoice_row
  from public.student_invoices
  where id = p_invoice_id and school_id = p_school_id
  for update;
  if invoice_row.id is null or invoice_row.status <> 'issued' then
    raise exception 'An issued invoice in this school is required';
  end if;

  select coalesce(sum(line_total),0) into invoice_total
  from public.student_invoice_lines
  where school_id = p_school_id and invoice_id = p_invoice_id;
  select coalesce(sum(a.amount),0) into paid_total
  from public.fee_payment_allocations a
  join public.fee_payments p on p.id = a.payment_id and p.school_id = a.school_id
  where a.school_id = p_school_id and a.invoice_id = p_invoice_id and p.status = 'confirmed';
  select invoice_total
    + coalesce(sum(case when adjustment_type='debit' then amount else -amount end),0)
  into invoice_total
  from public.student_fee_adjustments
  where school_id = p_school_id and invoice_id = p_invoice_id and status = 'approved';
  outstanding := invoice_total - paid_total;
  if outstanding <= 0 or p_amount > outstanding then
    raise exception 'Payment exceeds the outstanding invoice balance';
  end if;

  loop
    receipt := 'EDU-' || to_char(coalesce(p_paid_at,now()), 'YYYY') || '-' || private.random_numeric_code(8);
    exit when not exists(select 1 from public.fee_payments p where p.school_id=p_school_id and p.receipt_number=receipt);
  end loop;
  insert into public.fee_payments(
    school_id, receipt_number, amount, currency_code, payment_method,
    payer_name, reference, notes, paid_at, recorded_by
  ) values (
    p_school_id, receipt, p_amount, invoice_row.currency_code, p_payment_method,
    coalesce(nullif(btrim(p_payer_name),''),''), coalesce(nullif(btrim(p_reference),''),''),
    coalesce(nullif(btrim(p_notes),''),''), coalesce(p_paid_at,now()), actor_user_id
  ) returning id into payment_id;

  insert into public.fee_payment_allocations(school_id,payment_id,invoice_id,amount)
  values(p_school_id,payment_id,p_invoice_id,p_amount);

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_payment.recorded','fee_payment',payment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'amount',p_amount,'currency_code',invoice_row.currency_code,
      'payment_method',p_payment_method,'receipt_number',receipt));

  return jsonb_build_object('payment_id',payment_id,'receipt_number',receipt,'amount',p_amount,
    'currency_code',invoice_row.currency_code,'outstanding_balance',outstanding-p_amount);
end;
$function$;



-- Basic/manual finance users retain access to fee setup, student balances and receipts.
DROP POLICY IF EXISTS fee_categories_finance_read ON public.fee_categories;
CREATE POLICY fee_categories_finance_read ON public.fee_categories FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_categories_finance_write ON public.fee_categories;
CREATE POLICY fee_categories_finance_write ON public.fee_categories FOR INSERT TO authenticated
WITH CHECK (private.has_school_manual_finance_permission(school_id,'finance:write'));
DROP POLICY IF EXISTS fee_categories_finance_update ON public.fee_categories;
CREATE POLICY fee_categories_finance_update ON public.fee_categories FOR UPDATE TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:write'))
WITH CHECK (private.has_school_manual_finance_permission(school_id,'finance:write'));

DROP POLICY IF EXISTS fee_package_invoices_school_read ON public.fee_package_invoices;
CREATE POLICY fee_package_invoices_school_read ON public.fee_package_invoices FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_package_items_school_read ON public.fee_package_items;
CREATE POLICY fee_package_items_school_read ON public.fee_package_items FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_packages_school_read ON public.fee_packages;
CREATE POLICY fee_packages_school_read ON public.fee_packages FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
-- These catalogue tables are read-only to app users; row access remains controlled by RLS.
GRANT SELECT ON public.fee_packages, public.fee_package_items, public.fee_package_invoices TO authenticated;
DROP POLICY IF EXISTS fee_payment_account_allocations_school_read ON public.fee_payment_account_allocations;
CREATE POLICY fee_payment_account_allocations_school_read ON public.fee_payment_account_allocations FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_payment_allocations_finance_read ON public.fee_payment_allocations;
CREATE POLICY fee_payment_allocations_finance_read ON public.fee_payment_allocations FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_payments_finance_read ON public.fee_payments;
CREATE POLICY fee_payments_finance_read ON public.fee_payments FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));

DROP POLICY IF EXISTS fee_structures_finance_read ON public.fee_structures;
CREATE POLICY fee_structures_finance_read ON public.fee_structures FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS fee_structures_finance_write ON public.fee_structures;
CREATE POLICY fee_structures_finance_write ON public.fee_structures FOR INSERT TO authenticated
WITH CHECK (private.has_school_manual_finance_permission(school_id,'finance:write'));
DROP POLICY IF EXISTS fee_structures_finance_update ON public.fee_structures;
CREATE POLICY fee_structures_finance_update ON public.fee_structures FOR UPDATE TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:write'))
WITH CHECK (private.has_school_manual_finance_permission(school_id,'finance:write'));
DROP POLICY IF EXISTS student_fee_charges_school_read ON public.student_fee_charges;
CREATE POLICY student_fee_charges_school_read ON public.student_fee_charges FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));

-- Keep historical invoices readable, but retire direct invoice creation and editing.
DROP POLICY IF EXISTS student_invoices_finance_read ON public.student_invoices;
CREATE POLICY student_invoices_finance_read ON public.student_invoices FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS student_invoice_lines_finance_read ON public.student_invoice_lines;
CREATE POLICY student_invoice_lines_finance_read ON public.student_invoice_lines FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
-- Historical invoice balances include approved adjustments. Keep those rows readable
-- for manual-finance users while all adjustment creation/review remains advanced-only.
DROP POLICY IF EXISTS student_fee_adjustments_finance_read ON public.student_fee_adjustments;
CREATE POLICY student_fee_adjustments_finance_read ON public.student_fee_adjustments FOR SELECT TO authenticated
USING (private.has_school_manual_finance_permission(school_id,'finance:read'));
DROP POLICY IF EXISTS student_invoices_finance_write ON public.student_invoices;
DROP POLICY IF EXISTS student_invoice_lines_finance_write ON public.student_invoice_lines;
DROP POLICY IF EXISTS student_invoice_lines_finance_update ON public.student_invoice_lines;
DROP POLICY IF EXISTS student_invoice_lines_finance_delete_draft ON public.student_invoice_lines;

REVOKE ALL ON FUNCTION public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_fee_invoice(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

