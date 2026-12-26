-- Read-only financial statements derived solely from posted ledger journals.
-- The balance sheet includes cumulative retained earnings (including current
-- and prior-period net results) so schools need not run artificial closing entries.
create or replace function public.get_school_financial_statements(
  p_school_id uuid,p_period_id uuid
) returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  period_row public.school_financial_periods%rowtype;
  income_rows jsonb;
  expense_rows jsonb;
  balance_rows jsonb;
  income_total numeric(16,2);
  expense_total numeric(16,2);
  asset_total numeric(16,2);
  liability_total numeric(16,2);
  equity_total numeric(16,2);
  retained_earnings numeric(16,2);
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and id=p_period_id;
  if not found then raise exception 'Financial period not found'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,'amount',q.amount
  ) order by q.account_code),'[]'::jsonb),coalesce(sum(q.amount),0)
  into income_rows,income_total
  from (
    select a.id account_id,a.account_code,a.account_name,
      round(sum(l.credit-l.debit),2) amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and a.account_type='income' and j.status='posted'
      and j.entry_date between period_row.period_start and period_row.period_end
    group by a.id,a.account_code,a.account_name
    having round(sum(l.credit-l.debit),2)<>0
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,'amount',q.amount
  ) order by q.account_code),'[]'::jsonb),coalesce(sum(q.amount),0)
  into expense_rows,expense_total
  from (
    select a.id account_id,a.account_code,a.account_name,
      round(sum(l.debit-l.credit),2) amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and a.account_type='expense' and j.status='posted'
      and j.entry_date between period_row.period_start and period_row.period_end
    group by a.id,a.account_code,a.account_name
    having round(sum(l.debit-l.credit),2)<>0
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,
    'type',q.account_type,'amount',q.amount
  ) order by q.account_code),'[]'::jsonb),
    coalesce(sum(q.amount) filter(where q.account_type='asset'),0),
    coalesce(sum(q.amount) filter(where q.account_type='liability'),0),
    coalesce(sum(q.amount) filter(where q.account_type='equity'),0)
  into balance_rows,asset_total,liability_total,equity_total
  from (
    select a.id account_id,a.account_code,a.account_name,a.account_type,
      round(sum(case when a.account_type in ('asset','expense')
        then l.debit-l.credit else l.credit-l.debit end),2) amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and a.account_type in ('asset','liability','equity')
      and j.status='posted' and j.entry_date<=period_row.period_end
    group by a.id,a.account_code,a.account_name,a.account_type
    having round(sum(case when a.account_type in ('asset','expense')
      then l.debit-l.credit else l.credit-l.debit end),2)<>0
  ) q;

  select coalesce(sum(l.credit-l.debit),0) into retained_earnings
  from public.school_chart_of_accounts a
  join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where a.school_id=p_school_id and a.account_type='income'
    and j.status='posted' and j.entry_date<=period_row.period_end;
  retained_earnings:=retained_earnings-coalesce((
    select sum(l.debit-l.credit) from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and a.account_type='expense'
      and j.status='posted' and j.entry_date<=period_row.period_end
  ),0);

  return jsonb_build_object(
    'period',jsonb_build_object('id',period_row.id,'name',period_row.name,
      'start',period_row.period_start,'end',period_row.period_end),
    'incomeStatement',jsonb_build_object('income',income_rows,'expenses',expense_rows,
      'totalIncome',income_total,'totalExpenses',expense_total,'netResult',income_total-expense_total),
    'balanceSheet',jsonb_build_object('accounts',balance_rows,'assets',asset_total,
      'liabilities',liability_total,'equity',equity_total,'retainedEarnings',retained_earnings,
      'totalEquityIncludingResults',equity_total+retained_earnings,
      'balanced',round(asset_total-liability_total-equity_total-retained_earnings,2)=0)
  );
end;
$function$;
revoke all on function public.get_school_financial_statements(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_statements(uuid,uuid) to authenticated;
