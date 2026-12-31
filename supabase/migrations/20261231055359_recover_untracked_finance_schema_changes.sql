-- Reconcile database-only finance changes from the verified live schema.
-- This is a forward recovery snapshot, not a claim that the original eight
-- historical SQL bodies have been recovered. It restores their final effects
-- after the complete repository migration chain.
UPDATE private.platform_subscription_plan_versions v
SET entitlements = (coalesce(v.entitlements,'{}'::jsonb) - 'finance_manual' - 'manual_finance')
  || jsonb_build_object('finance_manual_recording', true)
FROM private.platform_subscription_plans p
WHERE p.id=v.plan_id
  AND p.code IN ('basic','standard','premium','premium_trial')
  AND v.status='active';

INSERT INTO public.fee_categories(school_id,code,name,description,created_by)
SELECT s.id,c.code,c.name,'',owner.user_id
FROM public.schools s
JOIN LATERAL (
  SELECT m.user_id
  FROM public.school_memberships m
  WHERE m.school_id=s.id AND m.role='school_owner' AND m.status='active'
  ORDER BY m.created_at,m.id
  LIMIT 1
) owner ON true
CROSS JOIN (VALUES
  ('ADMISSION','Admission Fee'),
  ('BOARDING','Boarding Fee'),
  ('BOOKS','Books and Learning Materials'),
  ('MEALS','Meals Fee'),
  ('OTHER','Other Fees'),
  ('REGISTRATION','Registration Fee'),
  ('SPORTS','Sports and Activities'),
  ('TRANSPORT','Transport Fee'),
  ('UNIFORM','Uniform Fee')
) AS c(code,name)
ON CONFLICT (school_id,code) DO NOTHING;

CREATE OR REPLACE FUNCTION private.has_full_finance_subscription(p_school_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (public.platform_check_school_entitlement(auth.uid(), p_school_id, 'finance')->>'allowed')::boolean,
    false
  );
$function$;

CREATE OR REPLACE FUNCTION public.create_fee_adjustment(p_school_id uuid, p_invoice_id uuid, p_adjustment_type text, p_amount numeric, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor_user_id uuid; invoice_status text; adjustment_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write')
    or not private.has_full_finance_subscription(p_school_id) then
    raise exception 'Full Finance access is required to create fee adjustments';
  end if;
  if p_adjustment_type not in ('scholarship','discount','waiver','credit','debit')
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or length(btrim(coalesce(p_reason,''))) not between 3 and 500 then
    raise exception 'The fee adjustment details are invalid';
  end if;
  select i.status into invoice_status from public.student_invoices i
  where i.id=p_invoice_id and i.school_id=p_school_id for update;
  if invoice_status is distinct from 'draft' then
    raise exception 'Fee adjustments can only be added to a draft invoice';
  end if;
  insert into public.student_fee_adjustments(school_id,invoice_id,adjustment_type,amount,reason,created_by)
  values(p_school_id,p_invoice_id,p_adjustment_type,p_amount,btrim(p_reason),actor_user_id)
  returning id into adjustment_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_adjustment.created','student_fee_adjustment',adjustment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'adjustment_type',p_adjustment_type,'amount',p_amount,'reason',btrim(p_reason)));
  return jsonb_build_object('adjustment_id',adjustment_id,'invoice_id',p_invoice_id,
    'adjustment_type',p_adjustment_type,'amount',p_amount,'reason',btrim(p_reason),'status','pending');
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_school_fee_collection_report(p_school_id uuid, p_from_date date, p_to_date date)
 RETURNS TABLE(payment_date date, currency_code text, payment_method text, confirmed_count integer, confirmed_amount numeric, reversed_count integer, reversed_amount numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read')
    or not private.has_full_finance_subscription(p_school_id) then
    raise exception 'Full Finance access is required to view fee collection reports';
  end if;
  if p_from_date is null or p_to_date is null or p_from_date>p_to_date then
    raise exception 'Select a valid fee collection report date range';
  end if;
  if p_to_date-p_from_date>365 then
    raise exception 'Fee collection reports are limited to a maximum range of 366 days';
  end if;
  return query
  select p.paid_at::date,p.currency_code::text,p.payment_method,
    count(*) filter(where p.status='confirmed')::integer,
    coalesce(sum(p.amount) filter(where p.status='confirmed'),0)::numeric,
    count(*) filter(where p.status='reversed')::integer,
    coalesce(sum(p.amount) filter(where p.status='reversed'),0)::numeric
  from public.fee_payments p
  where p.school_id=p_school_id and p.paid_at::date between p_from_date and p_to_date
  group by p.paid_at::date,p.currency_code,p.payment_method
  order by p.paid_at::date desc,p.currency_code,p.payment_method;
end;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_fee_payment(p_school_id uuid, p_payment_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  reversal_time timestamptz := now();
  reason_text text := nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write')
    or not private.has_full_finance_subscription(p_school_id) then
    raise exception 'Full Finance access is required to reverse fee payments';
  end if;
  if reason_text is null or length(reason_text)<3 or length(reason_text)>500 then
    raise exception 'Provide a reversal reason between 3 and 500 characters';
  end if;
  select * into payment_row from public.fee_payments p
  where p.id=p_payment_id and p.school_id=p_school_id for update;
  if payment_row.id is null then raise exception 'Payment was not found in this school'; end if;
  if payment_row.status <> 'confirmed' then raise exception 'Only confirmed fee payments can be reversed'; end if;
  update public.fee_payments set status='reversed',reversed_by=actor_user_id,
    reversed_at=reversal_time,reversal_reason=reason_text
  where id=p_payment_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_payment.reversed','fee_payment',p_payment_id,
    jsonb_build_object('receipt_number',payment_row.receipt_number,'amount',payment_row.amount,
      'currency_code',payment_row.currency_code,'reason',reason_text));
  return jsonb_build_object('paymentId',p_payment_id,'receiptNumber',payment_row.receipt_number,
    'status','reversed','reversedAt',reversal_time,'reversalReason',reason_text);
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_fee_adjustment(p_school_id uuid, p_adjustment_id uuid, p_decision text, p_review_note text DEFAULT ''::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  adjustment_row public.student_fee_adjustments%rowtype;
  invoice_status text;
  base_total numeric(14,2);
  other_adjustments numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write')
    or not private.has_full_finance_subscription(p_school_id) then
    raise exception 'Full Finance access is required to review fee adjustments';
  end if;
  if p_decision not in ('approved','rejected') then raise exception 'Choose approve or reject'; end if;
  select a.* into adjustment_row from public.student_fee_adjustments a
  where a.id=p_adjustment_id and a.school_id=p_school_id and a.status='pending' for update;
  if adjustment_row.id is null then raise exception 'A pending adjustment in this school is required'; end if;
  select status into invoice_status from public.student_invoices
  where id=adjustment_row.invoice_id and school_id=p_school_id for update;
  if invoice_status <> 'draft' then raise exception 'Adjustments can only be reviewed before invoice issue'; end if;
  if p_decision='approved' and adjustment_row.adjustment_type <> 'debit' then
    select coalesce(sum(line_total),0) into base_total from public.student_invoice_lines
    where school_id=p_school_id and invoice_id=adjustment_row.invoice_id;
    select coalesce(sum(case when adjustment_type='debit' then amount else -amount end),0)
    into other_adjustments from public.student_fee_adjustments
    where school_id=p_school_id and invoice_id=adjustment_row.invoice_id
      and status='approved' and id<>adjustment_row.id;
    if adjustment_row.amount > base_total + other_adjustments then
      raise exception 'Approved credits and waivers cannot exceed the invoice value';
    end if;
  end if;
  update public.student_fee_adjustments set status=p_decision,reviewed_by=actor_user_id,
    reviewed_at=now(),review_note=coalesce(nullif(btrim(p_review_note),''),'')
  where id=p_adjustment_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_adjustment.'||p_decision,'student_fee_adjustment',p_adjustment_id,
    jsonb_build_object('invoice_id',adjustment_row.invoice_id,'adjustment_type',adjustment_row.adjustment_type,'amount',adjustment_row.amount));
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_fee_invoice_draft(p_school_id uuid, p_student_id uuid, p_academic_year_id uuid, p_due_date date DEFAULT NULL::date, p_notes text DEFAULT ''::text, p_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  invoice_id uuid;
  generated_invoice_number text;
  line_item jsonb;
  line_description text;
  line_quantity numeric(12,3);
  line_amount numeric(14,2);
  line_category_id uuid;
  line_structure_id uuid;
  inserted_lines integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;

  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to create fee invoices';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 50 then
    raise exception 'An invoice must contain between 1 and 50 line items';
  end if;

  select s.currency_code into school_currency
  from public.schools s
  where s.id = p_school_id and s.status = 'active';

  if school_currency is null then raise exception 'An active school is required'; end if;

  if not exists (
    select 1 from public.students s
    where s.id = p_student_id and s.school_id = p_school_id and s.status = 'active'
  ) then raise exception 'An active student in this school is required'; end if;

  if not exists (
    select 1 from public.academic_years y
    where y.id = p_academic_year_id and y.school_id = p_school_id
      and y.status in ('planned','active')
  ) then raise exception 'An available academic year in this school is required'; end if;

  loop
    generated_invoice_number := 'INV-' || to_char(current_date, 'YYYY') || '-' || private.random_numeric_code(8);
    exit when not exists (
      select 1 from public.student_invoices i
      where i.school_id = p_school_id and i.invoice_number = generated_invoice_number
    );
  end loop;

  insert into public.student_invoices(
    school_id, student_id, academic_year_id, invoice_number,
    due_date, status, currency_code, notes, created_by
  ) values (
    p_school_id, p_student_id, p_academic_year_id, generated_invoice_number,
    p_due_date, 'draft', school_currency, coalesce(nullif(btrim(p_notes), ''), ''), actor_user_id
  ) returning id into invoice_id;

  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(line_item) <> 'object' then
      raise exception 'Each invoice line must be an object';
    end if;
    line_description := btrim(coalesce(line_item->>'description', ''));
    line_quantity := coalesce(nullif(line_item->>'quantity','')::numeric, 1);
    line_amount := nullif(line_item->>'unitAmount','')::numeric;
    line_category_id := nullif(line_item->>'categoryId','')::uuid;
    line_structure_id := nullif(line_item->>'feeStructureId','')::uuid;

    if length(line_description) < 2 or length(line_description) > 200
      or line_quantity <= 0 or line_quantity <> round(line_quantity, 3)
      or line_amount is null or line_amount < 0 or line_amount <> round(line_amount, 2) then
      raise exception 'An invoice line contains invalid description, quantity or amount';
    end if;

    if line_category_id is not null and not exists (
      select 1 from public.fee_categories c
      where c.id=line_category_id and c.school_id=p_school_id and c.is_active=true
    ) then
      raise exception 'An active fee category in this school is required';
    end if;

    if line_structure_id is not null and not exists (
      select 1 from public.fee_structures fs
      where fs.id=line_structure_id and fs.school_id=p_school_id
        and fs.academic_year_id=p_academic_year_id and fs.category_id=line_category_id
        and fs.amount=line_amount and fs.status='active'
        and (
          fs.class_id is null or exists (
            select 1 from public.class_enrolments ce
            where ce.school_id=p_school_id and ce.student_id=p_student_id
              and ce.class_id=fs.class_id and ce.academic_year_id=p_academic_year_id
              and ce.status='active'
          )
        )
    ) then
      raise exception 'The selected fee structure is not active or does not apply to this student';
    end if;

    insert into public.student_invoice_lines(
      school_id, invoice_id, category_id, fee_structure_id,
      description, quantity, unit_amount
    ) values (
      p_school_id, invoice_id, line_category_id, line_structure_id,
      line_description, line_quantity, line_amount
    );
    inserted_lines := inserted_lines + 1;
  end loop;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_invoice.draft_created','student_invoice',invoice_id,
    jsonb_build_object('invoice_number',generated_invoice_number,'student_id',p_student_id,
      'academic_year_id',p_academic_year_id,'line_count',inserted_lines,'currency_code',school_currency));

  return jsonb_build_object('invoice_id',invoice_id,'invoice_number',generated_invoice_number,
    'status','draft','currency_code',school_currency,'line_count',inserted_lines);
end;
$function$;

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
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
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

REVOKE ALL ON FUNCTION private.has_full_finance_subscription(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_fee_adjustment(uuid,uuid,text,numeric,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_fee_adjustment(uuid,uuid,text,numeric,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_school_fee_collection_report(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_school_fee_collection_report(uuid,date,date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.reverse_fee_payment(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_fee_payment(uuid,uuid,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.review_fee_adjustment(uuid,uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_fee_adjustment(uuid,uuid,text,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) TO authenticated, service_role;
