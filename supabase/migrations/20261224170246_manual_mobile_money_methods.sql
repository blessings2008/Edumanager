-- Extend manual fee payment methods; retain legacy mobile_money records.
alter table public.fee_payments drop constraint fee_payments_payment_method_check;
alter table public.fee_payments add constraint fee_payments_payment_method_check check (payment_method in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other'));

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
