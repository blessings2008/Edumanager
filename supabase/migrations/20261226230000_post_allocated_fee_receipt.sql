-- Explicit posting of fully allocated receipts. No automatic historical backfill.
create or replace function public.post_allocated_fee_receipt(
  p_school_id uuid,p_payment_id uuid,p_period_id uuid,p_deposit_account_id uuid,p_entry_date date
) returns jsonb
language plpgsql security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  payment_row public.fee_payments%rowtype;
  deposit_key text;
  allocated numeric;
  unmapped integer;
  lines jsonb;
  result jsonb;
begin
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if auth.uid() is null or actor_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select * into payment_row from public.fee_payments p
    where p.school_id=p_school_id and p.id=p_payment_id for update;
  if not found or payment_row.status<>'confirmed' or payment_row.account_student_id is null then
    raise exception 'A confirmed student-account payment is required';
  end if;
  deposit_key := case payment_row.payment_method
    when 'cash' then 'cash_on_hand'
    when 'bank_transfer' then 'bank_accounts'
    when 'cheque' then 'bank_accounts'
    when 'airtel_money' then 'mobile_money_clearing'
    when 'mpamba' then 'mobile_money_clearing'
    when 'mobile_money' then 'mobile_money_clearing'
    else null end;
  if deposit_key is null or not exists(
    select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id
      and a.id=p_deposit_account_id and a.system_key=deposit_key
      and a.account_type='asset' and a.is_active and a.allow_posting
  ) then raise exception 'Select a matching deposit account for the payment method'; end if;
  select coalesce(sum(a.amount),0) into allocated
    from public.fee_payment_charge_allocations a
    where a.school_id=p_school_id and a.payment_id=p_payment_id;
  if allocated<>payment_row.amount or allocated<=0 then
    raise exception 'Allocate the full receipt before posting';
  end if;
  select count(*) into unmapped
  from public.fee_payment_charge_allocations a
  join public.student_fee_charges c on c.school_id=a.school_id and c.id=a.charge_id
  left join public.school_fee_category_income_accounts m on m.school_id=c.school_id and m.category_id=c.category_id
  left join public.school_chart_of_accounts i on i.school_id=m.school_id and i.id=m.income_account_id
  where a.school_id=p_school_id and a.payment_id=p_payment_id
    and (i.id is null or i.account_type<>'income' or not i.is_active or not i.allow_posting
      or c.student_id<>payment_row.account_student_id
      or c.academic_year_id<>payment_row.account_academic_year_id
      or c.currency_code<>payment_row.currency_code);
  if unmapped>0 then raise exception 'Every allocation needs a valid matching income account'; end if;
  select jsonb_build_array(jsonb_build_object('accountId',p_deposit_account_id,'debit',payment_row.amount,'credit',0,'description','Fee receipt deposit'))
    || coalesce(jsonb_agg(jsonb_build_object('accountId',q.income_account_id,'debit',0,'credit',q.amount,'description','Fee category income') order by q.income_account_id),'[]'::jsonb)
  into lines
  from (
    select m.income_account_id,sum(a.amount) as amount
    from public.fee_payment_charge_allocations a
    join public.student_fee_charges c on c.school_id=a.school_id and c.id=a.charge_id
    join public.school_fee_category_income_accounts m on m.school_id=c.school_id and m.category_id=c.category_id
    where a.school_id=p_school_id and a.payment_id=p_payment_id
    group by m.income_account_id
  ) q;
  result := public.post_school_finance_journal(p_school_id,p_period_id,p_entry_date,
    'Student fee receipt '||payment_row.receipt_number,'fee_payment',p_payment_id,
    'fee-receipt:'||p_payment_id::text,lines);
  return result;
end;
$function$;
revoke all on function public.post_allocated_fee_receipt(uuid,uuid,uuid,uuid,date) from public,anon;
grant execute on function public.post_allocated_fee_receipt(uuid,uuid,uuid,uuid,date) to authenticated;

-- Until a balanced reversal workflow is implemented, prevent a posted receipt
-- from being marked reversed independently of its ledger entry.
create or replace function private.guard_posted_fee_receipt_reversal()
returns trigger language plpgsql security definer
set search_path = public,private,pg_temp
as $function$
begin
  if old.status='confirmed' and new.status<>'confirmed' and exists (
    select 1 from public.school_finance_journal_entries j
    where j.school_id=old.school_id and j.source_type='fee_payment'
      and j.source_id=old.id and j.status='posted'
  ) then
    raise exception 'Posted fee receipts require a balanced accounting reversal';
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_posted_fee_receipt_reversal() from public,anon,authenticated;
create trigger guard_posted_fee_receipt_reversal
  before update of status on public.fee_payments
  for each row execute function private.guard_posted_fee_receipt_reversal();
