-- Cash flow classifications must be backed by a journal with an actual cash movement.
-- This excludes non-cash acquisitions (for example, equipment purchased on credit)
-- from reported cash inflows/outflows while retaining the balance-sheet ledger.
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
  operating_cash_rows jsonb;
  investing_cash_rows jsonb;
  financing_cash_rows jsonb;
  operating_inflows numeric(16,2);
  operating_outflows numeric(16,2);
  investing_inflows numeric(16,2);
  investing_outflows numeric(16,2);
  financing_inflows numeric(16,2);
  financing_outflows numeric(16,2);
  opening_cash numeric(16,2);
  closing_cash numeric(16,2);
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


  -- Cash flow is derived from the net movement in non-cash ledger accounts.
  -- Transfers between cash/bank/mobile-money accounts are excluded.

  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,
    'inflows',greatest(q.net_amount,0),'outflows',greatest(-q.net_amount,0),'net',q.net_amount
  ) order by q.account_code),'[]'::jsonb),
    coalesce(sum(greatest(q.net_amount,0)),0),
    coalesce(sum(greatest(-q.net_amount,0)),0)
  into operating_cash_rows,operating_inflows,operating_outflows
  from (
    select a.id account_id,a.account_code,a.account_name,
      round(sum(l.credit-l.debit),2) net_amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and j.status='posted'
      and j.entry_date between period_row.period_start and period_row.period_end
      and exists (
        select 1
        from public.school_finance_journal_lines cash_line
        join public.school_chart_of_accounts cash_account
          on cash_account.school_id=cash_line.school_id
          and cash_account.id=cash_line.account_id
        where cash_line.school_id=j.school_id
          and cash_line.journal_entry_id=j.id
          and cash_account.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      )
      and coalesce(a.system_key,'') not in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and (a.account_type in ('income','expense') or a.system_key in ('student_fee_receivables','prepaid_expenses','accounts_payable','accrued_payroll','fees_received_advance','statutory_deductions_payable'))
    group by a.id,a.account_code,a.account_name
    having round(sum(l.credit-l.debit),2)<>0
  ) q;


  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,
    'inflows',greatest(q.net_amount,0),'outflows',greatest(-q.net_amount,0),'net',q.net_amount
  ) order by q.account_code),'[]'::jsonb),
    coalesce(sum(greatest(q.net_amount,0)),0),
    coalesce(sum(greatest(-q.net_amount,0)),0)
  into investing_cash_rows,investing_inflows,investing_outflows
  from (
    select a.id account_id,a.account_code,a.account_name,
      round(sum(l.credit-l.debit),2) net_amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and j.status='posted'
      and j.entry_date between period_row.period_start and period_row.period_end
      and exists (
        select 1
        from public.school_finance_journal_lines cash_line
        join public.school_chart_of_accounts cash_account
          on cash_account.school_id=cash_line.school_id
          and cash_account.id=cash_line.account_id
        where cash_line.school_id=j.school_id
          and cash_line.journal_entry_id=j.id
          and cash_account.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      )
      and coalesce(a.system_key,'') not in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and (a.account_type='asset' and coalesce(a.system_key,'') not in ('student_fee_receivables','prepaid_expenses'))
    group by a.id,a.account_code,a.account_name
    having round(sum(l.credit-l.debit),2)<>0
  ) q;


  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',q.account_id,'code',q.account_code,'name',q.account_name,
    'inflows',greatest(q.net_amount,0),'outflows',greatest(-q.net_amount,0),'net',q.net_amount
  ) order by q.account_code),'[]'::jsonb),
    coalesce(sum(greatest(q.net_amount,0)),0),
    coalesce(sum(greatest(-q.net_amount,0)),0)
  into financing_cash_rows,financing_inflows,financing_outflows
  from (
    select a.id account_id,a.account_code,a.account_name,
      round(sum(l.credit-l.debit),2) net_amount
    from public.school_chart_of_accounts a
    join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
    join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
    where a.school_id=p_school_id and j.status='posted'
      and j.entry_date between period_row.period_start and period_row.period_end
      and exists (
        select 1
        from public.school_finance_journal_lines cash_line
        join public.school_chart_of_accounts cash_account
          on cash_account.school_id=cash_line.school_id
          and cash_account.id=cash_line.account_id
        where cash_line.school_id=j.school_id
          and cash_line.journal_entry_id=j.id
          and cash_account.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      )
      and coalesce(a.system_key,'') not in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and (a.account_type in ('liability','equity') and coalesce(a.system_key,'') not in ('accounts_payable','accrued_payroll','fees_received_advance','statutory_deductions_payable'))
    group by a.id,a.account_code,a.account_name
    having round(sum(l.credit-l.debit),2)<>0
  ) q;

  select coalesce(sum(l.debit-l.credit),0) into opening_cash
  from public.school_chart_of_accounts a
  join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where a.school_id=p_school_id and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    and j.status='posted' and j.entry_date<period_row.period_start;

  select coalesce(sum(l.debit-l.credit),0) into closing_cash
  from public.school_chart_of_accounts a
  join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where a.school_id=p_school_id and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    and j.status='posted' and j.entry_date<=period_row.period_end;

  return jsonb_build_object(
    'period',jsonb_build_object('id',period_row.id,'name',period_row.name,
      'start',period_row.period_start,'end',period_row.period_end),
    'incomeStatement',jsonb_build_object('income',income_rows,'expenses',expense_rows,
      'totalIncome',income_total,'totalExpenses',expense_total,'netResult',income_total-expense_total),
    'balanceSheet',jsonb_build_object('accounts',balance_rows,'assets',asset_total,
      'liabilities',liability_total,'equity',equity_total,'retainedEarnings',retained_earnings,
      'totalEquityIncludingResults',equity_total+retained_earnings,
      'balanced',round(asset_total-liability_total-equity_total-retained_earnings,2)=0),
    'cashFlowStatement',jsonb_build_object(
      'method','indirect_ledger_movement',
      'operating',jsonb_build_object('accounts',operating_cash_rows,'inflows',operating_inflows,'outflows',operating_outflows,'net',operating_inflows-operating_outflows),
      'investing',jsonb_build_object('accounts',investing_cash_rows,'inflows',investing_inflows,'outflows',investing_outflows,'net',investing_inflows-investing_outflows),
      'financing',jsonb_build_object('accounts',financing_cash_rows,'inflows',financing_inflows,'outflows',financing_outflows,'net',financing_inflows-financing_outflows),
      'openingCash',opening_cash,'closingCash',closing_cash,
      'netChange',closing_cash-opening_cash,
      'classifiedNetChange',(operating_inflows-operating_outflows)+(investing_inflows-investing_outflows)+(financing_inflows-financing_outflows),
      'reconciles',round((closing_cash-opening_cash)-((operating_inflows-operating_outflows)+(investing_inflows-investing_outflows)+(financing_inflows-financing_outflows)),2)=0
    )
  );
end;
$function$;

revoke all on function public.get_school_financial_statements(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_statements(uuid,uuid) to authenticated;
