-- Accrual recognition for new, explicitly selected student charges.
-- No historical backfill or automatic conversion of cash-basis receipts.
alter table public.school_finance_journal_entries
  drop constraint school_finance_journal_entries_source_type_check;
alter table public.school_finance_journal_entries add constraint school_finance_journal_entries_source_type_check
  check (source_type in ('manual','fee_charge','fee_payment','fee_adjustment','expense','payroll','bank_transfer','opening_balance','reversal','other'));

create or replace function public.post_student_fee_charge(
  p_school_id uuid,p_charge_id uuid,p_period_id uuid,p_entry_date date
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  c public.student_fee_charges%rowtype;
  receivable_id uuid;
  income_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select * into c from public.student_fee_charges
    where school_id=p_school_id and id=p_charge_id for update;
  if not found or c.amount<=0 then raise exception 'A valid student fee charge is required'; end if;
  select id into receivable_id from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='student_fee_receivables'
      and account_type='asset' and is_active and allow_posting;
  select a.id into income_id from public.school_fee_category_income_accounts m
    join public.school_chart_of_accounts a on a.school_id=m.school_id and a.id=m.income_account_id
    where m.school_id=p_school_id and m.category_id=c.category_id
      and a.account_type='income' and a.is_active and a.allow_posting;
  if receivable_id is null or income_id is null then
    raise exception 'Configure student receivables and fee category income accounts first';
  end if;
  return public.post_school_finance_journal(p_school_id,p_period_id,p_entry_date,
    'Student fee charge '||c.id::text,'fee_charge',c.id,'fee-charge:'||c.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',receivable_id,'debit',c.amount,'credit',0,'description','Student receivable'),
      jsonb_build_object('accountId',income_id,'debit',0,'credit',c.amount,'description','Fee income')
    ));
end;
$function$;
revoke all on function public.post_student_fee_charge(uuid,uuid,uuid,date) from public,anon;
grant execute on function public.post_student_fee_charge(uuid,uuid,uuid,date) to authenticated;
