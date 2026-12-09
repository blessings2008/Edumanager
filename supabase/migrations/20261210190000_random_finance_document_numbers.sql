-- New fee invoice and receipt numbers use random numeric suffixes.
-- Existing issued invoices and historical receipts are deliberately preserved.

-- Draft invoices are not yet issued, so reissue their public numbers randomly.
do $random$
declare
  invoice_row record;
  candidate text;
begin
  for invoice_row in
    select id,school_id,issue_date from public.student_invoices
    where status='draft' order by id
  loop
    loop
      candidate := 'INV-' || to_char(invoice_row.issue_date,'YYYY') || '-' || private.random_numeric_code(8);
      exit when not exists(
        select 1 from public.student_invoices i
        where i.school_id=invoice_row.school_id and i.invoice_number=candidate and i.id<>invoice_row.id
      );
    end loop;
    update public.student_invoices set invoice_number=candidate where id=invoice_row.id;
  end loop;
end;
$random$;

create or replace function public.record_fee_payment(
  p_school_id uuid,
  p_invoice_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_reference text default '',
  p_payer_name text default '',
  p_paid_at timestamptz default now(),
  p_notes text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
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
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','cheque','other') then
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

create or replace function public.create_fee_invoice_draft(
  p_school_id uuid,
  p_student_id uuid,
  p_academic_year_id uuid,
  p_due_date date default null,
  p_notes text default '',
  p_lines jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  invoice_id uuid;
  invoice_number text;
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
    invoice_number := 'INV-' || to_char(current_date, 'YYYY') || '-' || private.random_numeric_code(8);
    exit when not exists(select 1 from public.student_invoices i where i.school_id=p_school_id and i.invoice_number=invoice_number);
  end loop;

  insert into public.student_invoices(
    school_id, student_id, academic_year_id, invoice_number,
    due_date, status, currency_code, notes, created_by
  ) values (
    p_school_id, p_student_id, p_academic_year_id, invoice_number,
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
    jsonb_build_object('invoice_number',invoice_number,'student_id',p_student_id,
      'academic_year_id',p_academic_year_id,'line_count',inserted_lines,'currency_code',school_currency));

  return jsonb_build_object('invoice_id',invoice_id,'invoice_number',invoice_number,
    'status','draft','currency_code',school_currency,'line_count',inserted_lines);
end;
$function$;

revoke all on function public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) from public, anon;
grant execute on function public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) to authenticated;
