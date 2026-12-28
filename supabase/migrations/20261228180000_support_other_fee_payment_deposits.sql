-- "other" is an accepted fee-payment method. Let finance staff choose
-- the actual school cash/bank/mobile-money deposit account when posting it.
-- Keep strict account matching for named payment methods.
create or replace function public.post_allocated_fee_receipt(
  p_school_id uuid,p_payment_id uuid,p_period_id uuid,p_deposit_account_id uuid,p_entry_date date
) returns jsonb
language plpgsql security definer
set search_path = public,private,auth,pg_temp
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
    else null end;
  if payment_row.payment_method='other' then
    if not exists(
      select 1 from public.school_chart_of_accounts
      where school_id=p_school_id and id=p_deposit_account_id
        and system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
        and account_type='asset' and is_active and allow_posting
    ) then
      raise exception 'Select an active school cash, bank or mobile-money deposit account';
    end if;
  elsif deposit_key is null or not exists(
    select 1 from public.school_chart_of_accounts where school_id=p_school_id
      and id=p_deposit_account_id and system_key=deposit_key
      and account_type='asset' and is_active and allow_posting
  ) then
    raise exception 'Select a matching deposit account for the payment method';
  end if;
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
revoke all on function public.post_allocated_fee_receipt(uuid,uuid,uuid,uuid,date) from public,anon;
grant execute on function public.post_allocated_fee_receipt(uuid,uuid,uuid,uuid,date) to authenticated;
