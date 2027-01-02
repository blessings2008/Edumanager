-- PayChangu receipts settle through a dedicated clearing account. Keep the
-- merchant proceeds separate from cash, bank and mobile-money collections.

create or replace function public.seed_school_chart_of_accounts(p_school_id uuid)
returns integer
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
declare
  inserted_count integer;
begin
  if p_school_id is null or not exists(select 1 from public.schools s where s.id=p_school_id) then
    raise exception 'A valid school is required';
  end if;

  insert into public.school_chart_of_accounts(
    school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting
  ) values
    (p_school_id,'1000','Cash on Hand','asset','debit','cash_on_hand',true),
    (p_school_id,'1010','Bank Accounts','asset','debit','bank_accounts',true),
    (p_school_id,'1020','Mobile Money Clearing','asset','debit','mobile_money_clearing',true),
    (p_school_id,'1030','PayChangu Clearing','asset','debit','paychangu_clearing',true),
    (p_school_id,'1100','Student Fee Receivables','asset','debit','student_fee_receivables',true),
    (p_school_id,'1200','Prepaid Expenses','asset','debit','prepaid_expenses',true),
    (p_school_id,'1500','Property and Equipment','asset','debit','property_equipment',true),
    (p_school_id,'2000','Accounts Payable','liability','credit','accounts_payable',true),
    (p_school_id,'2100','Accrued Payroll','liability','credit','accrued_payroll',true),
    (p_school_id,'2200','Fees Received in Advance','liability','credit','fees_received_advance',true),
    (p_school_id,'2300','Statutory Deductions Payable','liability','credit','statutory_deductions_payable',true),
    (p_school_id,'3000','Accumulated School Funds','equity','credit','accumulated_funds',true),
    (p_school_id,'4000','Tuition Fee Income','income','credit','tuition_fee_income',true),
    (p_school_id,'4100','Other Fee Income','income','credit','other_fee_income',true),
    (p_school_id,'4200','Grants and Donations','income','credit','grants_donations',true),
    (p_school_id,'4300','Other Income','income','credit','other_income',true),
    (p_school_id,'5000','Staff Salaries','expense','debit','staff_salaries',true),
    (p_school_id,'5100','Teaching and Learning Materials','expense','debit','teaching_materials',true),
    (p_school_id,'5200','Utilities','expense','debit','utilities',true),
    (p_school_id,'5300','Transport','expense','debit','transport_expense',true),
    (p_school_id,'5400','Repairs and Maintenance','expense','debit','repairs_maintenance',true),
    (p_school_id,'5500','Administration','expense','debit','administration',true),
    (p_school_id,'5600','Bank and Payment Charges','expense','debit','bank_payment_charges',true)
  on conflict (school_id,system_key) do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$function$;

-- Add the clearing account to schools that already have a chart of accounts.
select public.seed_school_chart_of_accounts(s.id) from public.schools s;

create or replace function public.post_allocated_fee_receipt(
  p_school_id uuid,p_payment_id uuid,p_period_id uuid,p_deposit_account_id uuid,p_entry_date date
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  payment_row public.fee_payments%rowtype;
  deposit_key text;
  receivable_id uuid;
  allocated numeric;
  existing public.school_finance_journal_entries%rowtype;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select * into payment_row from public.fee_payments
    where school_id=p_school_id and id=p_payment_id for update;
  if not found or payment_row.status<>'confirmed' or payment_row.account_student_id is null then
    raise exception 'A confirmed student-account payment is required';
  end if;
  select * into existing from public.school_finance_journal_entries
    where school_id=p_school_id and idempotency_key='fee-receipt:'||p_payment_id::text;
  if found then
    return jsonb_build_object('id',existing.id,'entryNumber',existing.entry_number,
      'status',existing.status,'alreadyPosted',true);
  end if;
  deposit_key := case payment_row.payment_method
    when 'cash' then 'cash_on_hand'
    when 'bank_transfer' then 'bank_accounts'
    when 'cheque' then 'bank_accounts'
    when 'airtel_money' then 'mobile_money_clearing'
    when 'mpamba' then 'mobile_money_clearing'
    when 'mobile_money' then 'mobile_money_clearing'
    when 'paychangu' then 'paychangu_clearing'
    else null end;
  if deposit_key is null or not exists(
    select 1 from public.school_chart_of_accounts where school_id=p_school_id
      and id=p_deposit_account_id and system_key=deposit_key
      and account_type='asset' and is_active and allow_posting
  ) then raise exception 'Select a matching deposit account for the payment method'; end if;
  select id into receivable_id from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='student_fee_receivables'
      and account_type='asset' and is_active and allow_posting;
  if receivable_id is null then raise exception 'Student receivables account is unavailable'; end if;
  select coalesce(sum(amount),0) into allocated from public.fee_payment_charge_allocations
    where school_id=p_school_id and payment_id=p_payment_id;
  if allocated<=0 or allocated<>payment_row.amount then
    raise exception 'Allocate the full receipt before posting';
  end if;
  if exists(
    select 1 from public.fee_payment_charge_allocations a
    join public.student_fee_charges c on c.school_id=a.school_id and c.id=a.charge_id
    where a.school_id=p_school_id and a.payment_id=p_payment_id and (
      c.student_id<>payment_row.account_student_id or c.academic_year_id<>payment_row.account_academic_year_id
      or c.currency_code<>payment_row.currency_code or not exists(
        select 1 from public.school_finance_journal_entries j
        where j.school_id=p_school_id and j.source_type='fee_charge' and j.source_id=c.id and j.status='posted'
      )
    )
  ) then raise exception 'Every allocated charge must have a posted accrual journal'; end if;
  return public.post_school_finance_journal(p_school_id,p_period_id,p_entry_date,
    'Student fee receipt '||payment_row.receipt_number,'fee_payment',p_payment_id,
    'fee-receipt:'||p_payment_id::text,jsonb_build_array
    (jsonb_build_object('accountId',p_deposit_account_id,'debit',payment_row.amount,'credit',0,'description','Receipt deposit'),
     jsonb_build_object('accountId',receivable_id,'debit',0,'credit',payment_row.amount,'description','Clear student receivables')));
end;
$function$;
