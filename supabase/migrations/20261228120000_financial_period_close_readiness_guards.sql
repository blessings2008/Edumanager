-- Financial period closure must not strand pending finance work.
-- Writers that create period-dated expenses, fee receipts or reconciliation
-- sessions take a shared period lock; closing takes an exclusive row lock.

create or replace function public.get_school_financial_period_close_readiness(
  p_school_id uuid,p_financial_period_id uuid
) returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  open_reconciliations integer;
  pending_expenses integer;
  unposted_expenses integer;
  unposted_fee_receipts integer;
  unposted_income integer;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.id=p_financial_period_id;
  if not found then raise exception 'Financial period not found'; end if;

  select count(*) into open_reconciliations
  from public.school_finance_reconciliations r
  where r.school_id=p_school_id and r.financial_period_id=p_financial_period_id
    and r.status='in_progress';

  select count(*) into pending_expenses
  from public.school_finance_expenses e
  where e.school_id=p_school_id and e.status='pending_approval'
    and e.expense_date between period_row.period_start and period_row.period_end;

  select count(*) into unposted_expenses
  from public.school_finance_expenses e
  where e.school_id=p_school_id and (
    (e.status in ('approved','paid')
      and e.expense_date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=e.school_id and j.id=e.journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (e.status='paid'
      and (e.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=e.school_id and j.id=e.payment_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
  );

  select count(*) into unposted_fee_receipts
  from public.fee_payments p
  where p.school_id=p_school_id and p.status='confirmed'
    and p.account_student_id is not null
    and (p.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
    and not exists(select 1 from public.school_finance_journal_entries j
      where j.school_id=p.school_id and j.source_type='fee_payment'
        and j.source_id=p.id and j.status='posted'
        and j.entry_date between period_row.period_start and period_row.period_end);

  select count(*) into unposted_income
  from public.school_finance_income_records i
  where i.school_id=p_school_id
    and i.income_date between period_row.period_start and period_row.period_end
    and not exists(select 1 from public.school_finance_journal_entries j
      where j.school_id=i.school_id and j.id=i.journal_entry_id
        and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end);

  return jsonb_build_object(
    'periodId',p_financial_period_id,'periodStatus',period_row.status,
    'openReconciliations',open_reconciliations,
    'pendingExpenses',pending_expenses,'unpostedExpenses',unposted_expenses,
    'unpostedFeeReceipts',unposted_fee_receipts,'unpostedIncome',unposted_income,
    'ready',period_row.status='open' and open_reconciliations=0 and pending_expenses=0
      and unposted_expenses=0 and unposted_fee_receipts=0 and unposted_income=0
  );
end;
$function$;

drop function if exists public.close_school_financial_period(uuid,uuid);

create function public.close_school_financial_period(
  p_school_id uuid,p_financial_period_id uuid,
  p_reports_reviewed boolean,p_exceptions_reviewed boolean
) returns boolean
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  open_reconciliations integer;
  pending_expenses integer;
  unposted_expenses integer;
  unposted_fee_receipts integer;
  unposted_income integer;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to close financial periods';
  end if;
  if p_reports_reviewed is distinct from true or p_exceptions_reviewed is distinct from true then
    raise exception 'Review the financial statements and outstanding exceptions before closing the period';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id for update;
  if not found then raise exception 'The financial period was not found'; end if;
  if period_row.status<>'open' then return false; end if;

  select count(*) into open_reconciliations
  from public.school_finance_reconciliations r
  where r.school_id=p_school_id and r.financial_period_id=p_financial_period_id and r.status='in_progress';
  if open_reconciliations>0 then
    raise exception 'Complete or cancel all in-progress reconciliations before closing this period';
  end if;

  select count(*) into pending_expenses
  from public.school_finance_expenses e
  where e.school_id=p_school_id and e.status='pending_approval'
    and e.expense_date between period_row.period_start and period_row.period_end;
  if pending_expenses>0 then
    raise exception 'Approve or reject all pending expenses dated in this period before closing it';
  end if;

  select count(*) into unposted_expenses
  from public.school_finance_expenses e
  where e.school_id=p_school_id and (
    (e.status in ('approved','paid')
      and e.expense_date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=e.school_id and j.id=e.journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (e.status='paid'
      and (e.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=e.school_id and j.id=e.payment_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
  );
  if unposted_expenses>0 then
    raise exception 'Resolve approved expenses with missing or out-of-period ledger postings before closing this period';
  end if;

  select count(*) into unposted_fee_receipts
  from public.fee_payments p
  where p.school_id=p_school_id and p.status='confirmed' and p.account_student_id is not null
    and (p.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
    and not exists(select 1 from public.school_finance_journal_entries j
      where j.school_id=p.school_id and j.source_type='fee_payment'
        and j.source_id=p.id and j.status='posted'
        and j.entry_date between period_row.period_start and period_row.period_end);
  if unposted_fee_receipts>0 then
    raise exception 'Post all confirmed student-account fee receipts dated in this period before closing it';
  end if;

  select count(*) into unposted_income
  from public.school_finance_income_records i
  where i.school_id=p_school_id
    and i.income_date between period_row.period_start and period_row.period_end
    and not exists(select 1 from public.school_finance_journal_entries j
      where j.school_id=i.school_id and j.id=i.journal_entry_id
        and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end);
  if unposted_income>0 then
    raise exception 'Resolve non-fee income records without a posted journal in this period before closing it';
  end if;

  update public.school_financial_periods
    set status='closed',closed_by=actor_user_id,closed_at=now(),updated_at=now()
    where id=p_financial_period_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.period.closed','school_financial_period',p_financial_period_id,
    jsonb_build_object('periodName',period_row.name,'periodStart',period_row.period_start,
      'periodEnd',period_row.period_end,'reportsReviewed',p_reports_reviewed,
      'exceptionsReviewed',p_exceptions_reviewed));
  return true;
end;
$function$;

revoke all on function public.close_school_financial_period(uuid,uuid,boolean,boolean) from public,anon;
grant execute on function public.close_school_financial_period(uuid,uuid,boolean,boolean) to authenticated;

-- Do not allow a pending expense to be created for a period that is already
-- closed, and serialize creation with period closure.
create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,
  p_notes text default null,p_cost_centre_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row public.school_chart_of_accounts%rowtype;
  cost_centre_row public.school_finance_cost_centres%rowtype;
  supplier_row public.school_finance_suppliers%rowtype;
  school_currency_code text;
  period_id uuid;
  expense_id uuid;
  expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres
    where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,
    nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

drop function if exists public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Income is recorded in the school's base accounting currency; accepting
-- another currency without an FX rate would misstate the posted ledger.
create or replace function public.record_school_finance_income(
  p_school_id uuid,p_income_source text,p_description text,p_income_date date,p_amount numeric,
  p_currency_code text,p_income_account_id uuid,p_deposit_account_id uuid,p_payment_method text,
  p_reference text default null,p_notes text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  income_id uuid;
  income_number text;
  period_row public.school_financial_periods%rowtype;
  income_account public.school_chart_of_accounts%rowtype;
  deposit_account public.school_chart_of_accounts%rowtype;
  journal_result jsonb;
  school_currency_code text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record income';
  end if;
  if p_income_source is null or p_income_source not in ('grant','donation','rental','investment','other')
    or char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_income_date is null or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  school_currency_code text;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3} from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid income source, description, date, amount, currency and payment method';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Income currency must match the school accounting currency';
  end if;

  select * into income_account from public.school_chart_of_accounts a
    where a.id=p_income_account_id and a.school_id=p_school_id and a.account_type='income'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active income account'; end if;
  select * into deposit_account from public.school_chart_of_accounts a
    where a.id=p_deposit_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and deposit_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and deposit_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and deposit_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_income_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the income date'; end if;

  income_id:=gen_random_uuid();
  income_number:='INC-'||to_char(p_income_date,'YYYYMMDD')||'-'||upper(substr(replace(income_id::text,'-',''),1,8));
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_income_date,'Income received: '||income_number,
    'other',null,'income-record-'||income_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',deposit_account.id,'description',btrim(p_description),'debit',p_amount,'credit',0),
      jsonb_build_object('accountId',income_account.id,'description',btrim(p_description),'debit',0,'credit',p_amount)
    )
  );
  insert into public.school_finance_income_records(
    id,school_id,income_number,income_source,description,income_date,amount,currency_code,
    income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by
  ) values (
    income_id,p_school_id,income_number,p_income_source,btrim(p_description),p_income_date,p_amount,p_currency_code,
    p_income_account_id,p_deposit_account_id,p_payment_method,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    (journal_result->>'id')::uuid,actor_user_id
  );
  return jsonb_build_object('id',income_id,'incomeNumber',income_number,'status','posted',
    'journalEntryId',journal_result->>'id');
end;
$function$;

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Reconciliation currency must match the school accounting currency';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid income source, description, date, amount, currency and payment method';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Income currency must match the school accounting currency';
  end if;

  select * into income_account from public.school_chart_of_accounts a
    where a.id=p_income_account_id and a.school_id=p_school_id and a.account_type='income'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active income account'; end if;
  select * into deposit_account from public.school_chart_of_accounts a
    where a.id=p_deposit_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and deposit_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and deposit_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and deposit_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_income_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the income date'; end if;

  income_id:=gen_random_uuid();
  income_number:='INC-'||to_char(p_income_date,'YYYYMMDD')||'-'||upper(substr(replace(income_id::text,'-',''),1,8));
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_income_date,'Income received: '||income_number,
    'other',null,'income-record-'||income_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',deposit_account.id,'description',btrim(p_description),'debit',p_amount,'credit',0),
      jsonb_build_object('accountId',income_account.id,'description',btrim(p_description),'debit',0,'credit',p_amount)
    )
  );
  insert into public.school_finance_income_records(
    id,school_id,income_number,income_source,description,income_date,amount,currency_code,
    income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by
  ) values (
    income_id,p_school_id,income_number,p_income_source,btrim(p_description),p_income_date,p_amount,p_currency_code,
    p_income_account_id,p_deposit_account_id,p_payment_method,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    (journal_result->>'id')::uuid,actor_user_id
  );
  return jsonb_build_object('id',income_id,'incomeNumber',income_number,'status','posted',
    'journalEntryId',journal_result->>'id');
end;
$function$;

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

-- Enforce a single school base currency across fee charges and receipts.
create or replace function private.guard_school_base_currency()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
declare
  school_currency_code text;
begin
  select s.currency_code into school_currency_code
  from public.schools s where s.id=new.school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if new.currency_code is null or btrim(new.currency_code)<>btrim(school_currency_code) then
    raise exception 'Currency must match the school accounting currency';
  end if;
  return new;
end;
$function$;

drop trigger if exists fee_payments_school_base_currency on public.fee_payments;
create trigger fee_payments_school_base_currency
before insert or update of school_id,currency_code on public.fee_payments
for each row execute function private.guard_school_base_currency();

drop trigger if exists student_fee_charges_school_base_currency on public.student_fee_charges;
create trigger student_fee_charges_school_base_currency
before insert or update of school_id,currency_code on public.student_fee_charges
for each row execute function private.guard_school_base_currency();

revoke all on function private.guard_school_base_currency() from public,anon,authenticated;

-- Once accounting activity exists, changing the school's base currency would
-- reinterpret historical ledger balances without an FX conversion.
create or replace function private.guard_school_currency_change()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
begin
  if old.currency_code is distinct from new.currency_code then
    if exists(select 1 from public.school_finance_journal_entries where school_id=old.id)
      or exists(select 1 from public.fee_payments where school_id=old.id)
      or exists(select 1 from public.student_fee_charges where school_id=old.id)
      or exists(select 1 from public.school_finance_expenses where school_id=old.id)
      or exists(select 1 from public.school_finance_income_records where school_id=old.id)
      or exists(select 1 from public.school_finance_budgets where school_id=old.id)
      or exists(select 1 from public.school_finance_reconciliations where school_id=old.id) then
      raise exception 'School accounting currency cannot be changed after finance activity exists; use an approved currency-conversion process';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists schools_guard_accounting_currency_change on public.schools;
create trigger schools_guard_accounting_currency_change
before update of currency_code on public.schools
for each row execute function private.guard_school_currency_change();

revoke all on function private.guard_school_currency_change() from public,anon,authenticated;

-- A non-fee income reversal also reverses the original cash/bank receipt.
-- Require an explicit acknowledgement that no funds were received or the
-- funds were returned; a reclassification must not reverse cash.
alter table public.school_finance_income_records
  add column if not exists reversal_cash_effect_confirmed boolean not null default false;

update public.school_finance_income_records
set reversal_cash_effect_confirmed=true
where reversal_journal_entry_id is not null;

alter table public.school_finance_income_records
  drop constraint if exists school_finance_income_reversal_state_check;
alter table public.school_finance_income_records
  add constraint school_finance_income_reversal_state_check check (
    (reversed_at is null and reversed_by is null and reversal_journal_entry_id is null
      and reversal_reason is null and reversal_cash_effect_confirmed=false)
    or
    (reversed_at is not null and reversed_by is not null and reversal_journal_entry_id is not null
      and reversal_reason is not null and char_length(btrim(reversal_reason)) between 3 and 400
      and reversal_cash_effect_confirmed=true)
  );

drop function if exists public.reverse_school_finance_income(uuid,uuid,date,text);
create function public.reverse_school_finance_income(
  p_school_id uuid,p_income_id uuid,p_reversal_date date,p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  income_row public.school_finance_income_records%rowtype;
  period_row public.school_financial_periods%rowtype;
  original_entry_date date;
  reversal_result jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to reverse income';
  end if;
  if p_reversal_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that no funds were received for this income or that the funds were returned before reversing it';
  end if;

  select * into income_row from public.school_finance_income_records
    where school_id=p_school_id and id=p_income_id for update;
  if not found then raise exception 'Income receipt not found'; end if;
  if income_row.reversal_journal_entry_id is not null then
    return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
      'status','reversed','reversalJournalEntryId',income_row.reversal_journal_entry_id,
      'cashEffectConfirmed',income_row.reversal_cash_effect_confirmed,'alreadyReversed',true);
  end if;

  select j.entry_date into original_entry_date
  from public.school_finance_journal_entries j
  where j.school_id=p_school_id and j.id=income_row.journal_entry_id and j.status='posted';
  if original_entry_date is null then raise exception 'The original income journal is missing or not posted'; end if;
  if p_reversal_date<original_entry_date then
    raise exception 'The reversal date cannot precede the original income journal date';
  end if;

  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and status='open'
      and p_reversal_date between period_start and period_end
    order by period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the reversal date is required'; end if;

  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,income_row.journal_entry_id,period_row.id,p_reversal_date,
    'Income '||income_row.income_number||': '||reason_text
  );

  update public.school_finance_income_records
    set reversed_at=now(),reversed_by=actor_user_id,
      reversal_journal_entry_id=(reversal_result->>'id')::uuid,
      reversal_reason=reason_text,reversal_cash_effect_confirmed=true
    where school_id=p_school_id and id=p_income_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.income.reversed','school_finance_income_record',p_income_id,
    jsonb_build_object('income_number',income_row.income_number,'reason',reason_text,
      'reversal_date',p_reversal_date,'cash_effect_confirmed',true,
      'reversal_journal_entry_id',reversal_result->>'id'));

  return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
    'status','reversed','reversalJournalEntryId',reversal_result->>'id',
    'cashEffectConfirmed',true,'alreadyReversed',false);
end;
$function$;

revoke all on function public.reverse_school_finance_income(uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_school_finance_income(uuid,uuid,date,text,boolean) to authenticated;


-- Manual journal reversals can affect cash, bank or mobile-money balances.
-- Require an explicit acknowledgement before posting the opposite journal.
drop function if exists public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text);
create or replace function public.reverse_manual_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,
  p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  original public.school_finance_journal_entries%rowtype;
  reversal_result jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_entry_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that the opposite journal and any cash, bank or mobile-money movement are correct';
  end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.source_type<>'manual' or original.status<>'posted' then
    raise exception 'Only posted manual journals can be reversed here';
  end if;
  if p_entry_date<original.entry_date then
    raise exception 'The reversal date cannot precede the original journal date';
  end if;
  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,p_journal_id,p_period_id,p_entry_date,reason_text
  );
  if not exists(select 1 from public.audit_events e
    where e.school_id=p_school_id and e.action='finance.manual_journal.reversed'
      and e.entity_type='school_finance_journal_entry' and e.entity_id=p_journal_id
      and e.metadata->>'reversal_journal_entry_id'=reversal_result->>'id') then
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.manual_journal.reversed','school_finance_journal_entry',p_journal_id,
      jsonb_build_object('reversal_journal_entry_id',reversal_result->>'id',
        'reversal_date',p_entry_date,'reason',reason_text,'cash_effect_confirmed',true));
  end if;
  return reversal_result||jsonb_build_object('cashEffectConfirmed',true);
end;
$function$;

revoke all on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) to authenticated;

 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;

  select s.currency_code into school_currency_code
  from public.schools s where s.id=p_school_id;
  if school_currency_code is null or btrim(p_currency_code) is distinct from btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres
    where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,
    nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

drop function if exists public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Income is recorded in the school's base accounting currency; accepting
-- another currency without an FX rate would misstate the posted ledger.
create or replace function public.record_school_finance_income(
  p_school_id uuid,p_income_source text,p_description text,p_income_date date,p_amount numeric,
  p_currency_code text,p_income_account_id uuid,p_deposit_account_id uuid,p_payment_method text,
  p_reference text default null,p_notes text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  income_id uuid;
  income_number text;
  period_row public.school_financial_periods%rowtype;
  income_account public.school_chart_of_accounts%rowtype;
  deposit_account public.school_chart_of_accounts%rowtype;
  journal_result jsonb;
  school_currency_code text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record income';
  end if;
  if p_income_source is null or p_income_source not in ('grant','donation','rental','investment','other')
    or char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_income_date is null or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  school_currency_code text;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3} from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid income source, description, date, amount, currency and payment method';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Income currency must match the school accounting currency';
  end if;

  select * into income_account from public.school_chart_of_accounts a
    where a.id=p_income_account_id and a.school_id=p_school_id and a.account_type='income'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active income account'; end if;
  select * into deposit_account from public.school_chart_of_accounts a
    where a.id=p_deposit_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and deposit_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and deposit_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and deposit_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_income_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the income date'; end if;

  income_id:=gen_random_uuid();
  income_number:='INC-'||to_char(p_income_date,'YYYYMMDD')||'-'||upper(substr(replace(income_id::text,'-',''),1,8));
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_income_date,'Income received: '||income_number,
    'other',null,'income-record-'||income_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',deposit_account.id,'description',btrim(p_description),'debit',p_amount,'credit',0),
      jsonb_build_object('accountId',income_account.id,'description',btrim(p_description),'debit',0,'credit',p_amount)
    )
  );
  insert into public.school_finance_income_records(
    id,school_id,income_number,income_source,description,income_date,amount,currency_code,
    income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by
  ) values (
    income_id,p_school_id,income_number,p_income_source,btrim(p_description),p_income_date,p_amount,p_currency_code,
    p_income_account_id,p_deposit_account_id,p_payment_method,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    (journal_result->>'id')::uuid,actor_user_id
  );
  return jsonb_build_object('id',income_id,'incomeNumber',income_number,'status','posted',
    'journalEntryId',journal_result->>'id');
end;
$function$;

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Reconciliation currency must match the school accounting currency';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

    or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid income source, description, date, amount, currency and payment method';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Income currency must match the school accounting currency';
  end if;

  select * into income_account from public.school_chart_of_accounts a
    where a.id=p_income_account_id and a.school_id=p_school_id and a.account_type='income'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active income account'; end if;
  select * into deposit_account from public.school_chart_of_accounts a
    where a.id=p_deposit_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and deposit_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and deposit_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and deposit_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_income_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the income date'; end if;

  income_id:=gen_random_uuid();
  income_number:='INC-'||to_char(p_income_date,'YYYYMMDD')||'-'||upper(substr(replace(income_id::text,'-',''),1,8));
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_income_date,'Income received: '||income_number,
    'other',null,'income-record-'||income_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',deposit_account.id,'description',btrim(p_description),'debit',p_amount,'credit',0),
      jsonb_build_object('accountId',income_account.id,'description',btrim(p_description),'debit',0,'credit',p_amount)
    )
  );
  insert into public.school_finance_income_records(
    id,school_id,income_number,income_source,description,income_date,amount,currency_code,
    income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by
  ) values (
    income_id,p_school_id,income_number,p_income_source,btrim(p_description),p_income_date,p_amount,p_currency_code,
    p_income_account_id,p_deposit_account_id,p_payment_method,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    (journal_result->>'id')::uuid,actor_user_id
  );
  return jsonb_build_object('id',income_id,'incomeNumber',income_number,'status','posted',
    'journalEntryId',journal_result->>'id');
end;
$function$;

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;
 then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select s.currency_code into school_currency_code from public.schools s where s.id=p_school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if p_currency_code<>btrim(school_currency_code) then
    raise exception 'Expense currency must match the school accounting currency';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the expense date before recording it';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;

  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

-- Serialize receipt creation with period closure. The receipt can only be
-- recorded against an open period covering its Malawi-local paid date.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,p_student_id uuid,p_academic_year_id uuid,p_amount numeric,
  p_payment_method text,p_reference text default '',p_payer_name text default '',
  p_paid_at timestamptz default now(),p_notes text default ''
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
  paid_at_value timestamptz:=coalesce(p_paid_at,now());
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and (paid_at_value at time zone 'Africa/Blantyre')::date between p.period_start and p.period_end
    order by p.period_start desc limit 1 for share;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording it';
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

-- Reconciliation creation must serialize with closure and must not open a
-- session against a closed financial period.
create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,p_account_id uuid,p_financial_period_id uuid,
  p_statement_start date,p_statement_end date,p_opening_balance numeric,p_closing_balance numeric,
  p_currency_code text default 'MWK',p_source_type text default 'manual',p_source_name text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  reconciliation_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage reconciliations';
  end if;
  if p_statement_start is null or p_statement_end is null or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or round(p_opening_balance,2)<>p_opening_balance or round(p_closing_balance,2)<>p_closing_balance
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
      and p.status='open'
    for share;
  if not found then raise exception 'The statement date range must fit inside an open financial period'; end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then raise exception 'Choose an active cash, bank or mobile-money ledger account'; end if;
  if exists(select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values(p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id)
  returning id into reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values(p_school_id,reconciliation_id,actor_user_id,'created',
    jsonb_build_object('accountId',p_account_id,'statementStart',p_statement_start,'statementEnd',p_statement_end));

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

-- Enforce a single school base currency across fee charges and receipts.
create or replace function private.guard_school_base_currency()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
declare
  school_currency_code text;
begin
  select s.currency_code into school_currency_code
  from public.schools s where s.id=new.school_id;
  if school_currency_code is null then raise exception 'School not found'; end if;
  if new.currency_code is null or btrim(new.currency_code)<>btrim(school_currency_code) then
    raise exception 'Currency must match the school accounting currency';
  end if;
  return new;
end;
$function$;

drop trigger if exists fee_payments_school_base_currency on public.fee_payments;
create trigger fee_payments_school_base_currency
before insert or update of school_id,currency_code on public.fee_payments
for each row execute function private.guard_school_base_currency();

drop trigger if exists student_fee_charges_school_base_currency on public.student_fee_charges;
create trigger student_fee_charges_school_base_currency
before insert or update of school_id,currency_code on public.student_fee_charges
for each row execute function private.guard_school_base_currency();

revoke all on function private.guard_school_base_currency() from public,anon,authenticated;

-- Once accounting activity exists, changing the school's base currency would
-- reinterpret historical ledger balances without an FX conversion.
create or replace function private.guard_school_currency_change()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
begin
  if old.currency_code is distinct from new.currency_code then
    if exists(select 1 from public.school_finance_journal_entries where school_id=old.id)
      or exists(select 1 from public.fee_payments where school_id=old.id)
      or exists(select 1 from public.student_fee_charges where school_id=old.id)
      or exists(select 1 from public.school_finance_expenses where school_id=old.id)
      or exists(select 1 from public.school_finance_income_records where school_id=old.id)
      or exists(select 1 from public.school_finance_budgets where school_id=old.id)
      or exists(select 1 from public.school_finance_reconciliations where school_id=old.id) then
      raise exception 'School accounting currency cannot be changed after finance activity exists; use an approved currency-conversion process';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists schools_guard_accounting_currency_change on public.schools;
create trigger schools_guard_accounting_currency_change
before update of currency_code on public.schools
for each row execute function private.guard_school_currency_change();

revoke all on function private.guard_school_currency_change() from public,anon,authenticated;

-- A non-fee income reversal also reverses the original cash/bank receipt.
-- Require an explicit acknowledgement that no funds were received or the
-- funds were returned; a reclassification must not reverse cash.
alter table public.school_finance_income_records
  add column if not exists reversal_cash_effect_confirmed boolean not null default false;

update public.school_finance_income_records
set reversal_cash_effect_confirmed=true
where reversal_journal_entry_id is not null;

alter table public.school_finance_income_records
  drop constraint if exists school_finance_income_reversal_state_check;
alter table public.school_finance_income_records
  add constraint school_finance_income_reversal_state_check check (
    (reversed_at is null and reversed_by is null and reversal_journal_entry_id is null
      and reversal_reason is null and reversal_cash_effect_confirmed=false)
    or
    (reversed_at is not null and reversed_by is not null and reversal_journal_entry_id is not null
      and reversal_reason is not null and char_length(btrim(reversal_reason)) between 3 and 400
      and reversal_cash_effect_confirmed=true)
  );

drop function if exists public.reverse_school_finance_income(uuid,uuid,date,text);
create function public.reverse_school_finance_income(
  p_school_id uuid,p_income_id uuid,p_reversal_date date,p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  income_row public.school_finance_income_records%rowtype;
  period_row public.school_financial_periods%rowtype;
  original_entry_date date;
  reversal_result jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to reverse income';
  end if;
  if p_reversal_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that no funds were received for this income or that the funds were returned before reversing it';
  end if;

  select * into income_row from public.school_finance_income_records
    where school_id=p_school_id and id=p_income_id for update;
  if not found then raise exception 'Income receipt not found'; end if;
  if income_row.reversal_journal_entry_id is not null then
    return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
      'status','reversed','reversalJournalEntryId',income_row.reversal_journal_entry_id,
      'cashEffectConfirmed',income_row.reversal_cash_effect_confirmed,'alreadyReversed',true);
  end if;

  select j.entry_date into original_entry_date
  from public.school_finance_journal_entries j
  where j.school_id=p_school_id and j.id=income_row.journal_entry_id and j.status='posted';
  if original_entry_date is null then raise exception 'The original income journal is missing or not posted'; end if;
  if p_reversal_date<original_entry_date then
    raise exception 'The reversal date cannot precede the original income journal date';
  end if;

  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and status='open'
      and p_reversal_date between period_start and period_end
    order by period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the reversal date is required'; end if;

  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,income_row.journal_entry_id,period_row.id,p_reversal_date,
    'Income '||income_row.income_number||': '||reason_text
  );

  update public.school_finance_income_records
    set reversed_at=now(),reversed_by=actor_user_id,
      reversal_journal_entry_id=(reversal_result->>'id')::uuid,
      reversal_reason=reason_text,reversal_cash_effect_confirmed=true
    where school_id=p_school_id and id=p_income_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.income.reversed','school_finance_income_record',p_income_id,
    jsonb_build_object('income_number',income_row.income_number,'reason',reason_text,
      'reversal_date',p_reversal_date,'cash_effect_confirmed',true,
      'reversal_journal_entry_id',reversal_result->>'id'));

  return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
    'status','reversed','reversalJournalEntryId',reversal_result->>'id',
    'cashEffectConfirmed',true,'alreadyReversed',false);
end;
$function$;

revoke all on function public.reverse_school_finance_income(uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_school_finance_income(uuid,uuid,date,text,boolean) to authenticated;


-- Manual journal reversals can affect cash, bank or mobile-money balances.
-- Require an explicit acknowledgement before posting the opposite journal.
drop function if exists public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text);
create or replace function public.reverse_manual_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,
  p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  original public.school_finance_journal_entries%rowtype;
  reversal_result jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_entry_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that the opposite journal and any cash, bank or mobile-money movement are correct';
  end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.source_type<>'manual' or original.status<>'posted' then
    raise exception 'Only posted manual journals can be reversed here';
  end if;
  if p_entry_date<original.entry_date then
    raise exception 'The reversal date cannot precede the original journal date';
  end if;
  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,p_journal_id,p_period_id,p_entry_date,reason_text
  );
  if not exists(select 1 from public.audit_events e
    where e.school_id=p_school_id and e.action='finance.manual_journal.reversed'
      and e.entity_type='school_finance_journal_entry' and e.entity_id=p_journal_id
      and e.metadata->>'reversal_journal_entry_id'=reversal_result->>'id') then
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.manual_journal.reversed','school_finance_journal_entry',p_journal_id,
      jsonb_build_object('reversal_journal_entry_id',reversal_result->>'id',
        'reversal_date',p_entry_date,'reason',reason_text,'cash_effect_confirmed',true));
  end if;
  return reversal_result||jsonb_build_object('cashEffectConfirmed',true);
end;
$function$;

revoke all on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) to authenticated;

