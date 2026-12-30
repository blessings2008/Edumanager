-- Connect payroll approval and payment to the school accounting ledger.
-- Approval accrues gross pay and employer contributions; payment clears net payroll.

alter table public.school_payroll_runs
  add column if not exists journal_entry_id uuid,
  add column if not exists payment_journal_entry_id uuid,
  add column if not exists payment_account_id uuid;

do $migration$
begin
  if not exists (select 1 from pg_constraint where conname='school_payroll_runs_journal_entry_fk' and conrelid='public.school_payroll_runs'::regclass) then
    alter table public.school_payroll_runs
      add constraint school_payroll_runs_journal_entry_fk
      foreign key (school_id,journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='school_payroll_runs_payment_journal_entry_fk' and conrelid='public.school_payroll_runs'::regclass) then
    alter table public.school_payroll_runs
      add constraint school_payroll_runs_payment_journal_entry_fk
      foreign key (school_id,payment_journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='school_payroll_runs_payment_account_fk' and conrelid='public.school_payroll_runs'::regclass) then
    alter table public.school_payroll_runs
      add constraint school_payroll_runs_payment_account_fk
      foreign key (school_id,payment_account_id)
      references public.school_chart_of_accounts(school_id,id) on delete restrict;
  end if;
end;
$migration$;

create unique index if not exists school_payroll_runs_journal_entry_unique
  on public.school_payroll_runs(journal_entry_id) where journal_entry_id is not null;
create unique index if not exists school_payroll_runs_payment_journal_entry_unique
  on public.school_payroll_runs(payment_journal_entry_id) where payment_journal_entry_id is not null;

create or replace function public.seed_school_payroll_finance_accounts(p_school_id uuid)
returns integer
language plpgsql
security definer
set search_path=public,pg_temp
as $function$
declare
  expense_code text;
  liability_code text;
  employee_deduction_code text;
  inserted_count integer:=0;
begin
  if p_school_id is null or not exists(select 1 from public.schools s where s.id=p_school_id) then
    raise exception 'A valid school is required';
  end if;

  if not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.system_key='employer_contributions') then
    select codes.code into expense_code
    from (values ('5700'),('5710'),('5720'),('5730'),('5740'),('5750')) as codes(code)
    where not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.account_code=codes.code)
    order by codes.code limit 1;
    if expense_code is null then raise exception 'No free account code is available for employer contributions expense'; end if;
    insert into public.school_chart_of_accounts(school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting)
    values(p_school_id,expense_code,'Employer Contributions','expense','debit','employer_contributions',true);
    inserted_count:=inserted_count+1;
  end if;

  if not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.system_key='employer_contributions_payable') then
    select codes.code into liability_code
    from (values ('2400'),('2410'),('2420'),('2430'),('2440'),('2450')) as codes(code)
    where not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.account_code=codes.code)
    order by codes.code limit 1;
    if liability_code is null then raise exception 'No free account code is available for employer contributions payable'; end if;
    insert into public.school_chart_of_accounts(school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting)
    values(p_school_id,liability_code,'Employer Contributions Payable','liability','credit','employer_contributions_payable',true);
    inserted_count:=inserted_count+1;
  end if;

  if not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.system_key='employee_deductions_payable') then
    select codes.code into employee_deduction_code
    from (values ('2500'),('2510'),('2520'),('2530'),('2540'),('2550')) as codes(code)
    where not exists(select 1 from public.school_chart_of_accounts a where a.school_id=p_school_id and a.account_code=codes.code)
    order by codes.code limit 1;
    if employee_deduction_code is null then raise exception 'No free account code is available for employee deductions payable'; end if;
    insert into public.school_chart_of_accounts(school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting)
    values(p_school_id,employee_deduction_code,'Employee Deductions Payable','liability','credit','employee_deductions_payable',true);
    inserted_count:=inserted_count+1;
  end if;
  return inserted_count;
end;
$function$;
revoke all on function public.seed_school_payroll_finance_accounts(uuid) from public,anon,authenticated;
grant execute on function public.seed_school_payroll_finance_accounts(uuid) to service_role;

create or replace function public.seed_school_payroll_finance_accounts_after_school_insert()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $function$
begin
  perform public.seed_school_payroll_finance_accounts(new.id);
  return new;
end;
$function$;
revoke all on function public.seed_school_payroll_finance_accounts_after_school_insert() from public,anon,authenticated,service_role;
drop trigger if exists schools_seed_payroll_finance_accounts on public.schools;
create trigger schools_seed_payroll_finance_accounts
after insert on public.schools
for each row execute function public.seed_school_payroll_finance_accounts_after_school_insert();

do $migration$
declare school_row record;
begin
  for school_row in select id from public.schools loop
    perform public.seed_school_payroll_finance_accounts(school_row.id);
  end loop;
end;
$migration$;

create or replace function public.get_school_payroll_payment_accounts(p_school_id uuid)
returns table(id uuid,account_code text,account_name text,system_key text)
language plpgsql
stable
security definer
set search_path=public,private,pg_temp
as $function$
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:manage')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll management and finance write permissions are required';
  end if;
  return query
  select a.id,a.account_code,a.account_name,a.system_key
  from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.account_type='asset'
    and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    and a.is_active and a.allow_posting
  order by case a.system_key when 'bank_accounts' then 1 when 'cash_on_hand' then 2 else 3 end,a.account_code;
end;
$function$;
revoke all on function public.get_school_payroll_payment_accounts(uuid) from public,anon;
grant execute on function public.get_school_payroll_payment_accounts(uuid) to authenticated;

create or replace function public.approve_school_payroll_run(p_school_id uuid,p_run_id uuid)
returns void
language plpgsql
security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  run_row public.school_payroll_runs%rowtype;
  period_id uuid;
  salary_account_id uuid;
  contribution_expense_account_id uuid;
  net_pay_account_id uuid;
  deductions_account_id uuid;
  employee_deductions_account_id uuid;
  contribution_payable_account_id uuid;
  journal_lines jsonb;
  journal_result jsonb;
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:approve')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll approval and finance write permissions are required';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  select * into run_row from public.school_payroll_runs r
    where r.id=p_run_id and r.school_id=p_school_id and r.status='draft'
    for update;
  if not found then raise exception 'Draft payroll run was not found'; end if;
  if run_row.created_by=actor_id then
    raise exception 'Payroll must be approved by a different authorised user than the person who prepared it';
  end if;
  if run_row.journal_entry_id is not null then
    raise exception 'This payroll run already has an accrual journal';
  end if;
  if run_row.total_gross<=0 or run_row.total_net<=0
    or run_row.total_gross<>run_row.total_net+run_row.total_paye+run_row.total_employee_deductions then
    raise exception 'Payroll totals do not balance. Review the payslips before approval.';
  end if;

  select p.id into period_id from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and run_row.period_end between p.period_start and p.period_end
  order by p.period_start desc limit 1;
  if period_id is null then
    raise exception 'Create an open financial period covering the payroll month end before approving payroll';
  end if;

  select a.id into salary_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='staff_salaries' and a.account_type='expense' and a.is_active and a.allow_posting;
  select a.id into contribution_expense_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='employer_contributions' and a.account_type='expense' and a.is_active and a.allow_posting;
  select a.id into net_pay_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accrued_payroll' and a.account_type='liability' and a.is_active and a.allow_posting;
  select a.id into deductions_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='statutory_deductions_payable' and a.account_type='liability' and a.is_active and a.allow_posting;
  select a.id into employee_deductions_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='employee_deductions_payable' and a.account_type='liability' and a.is_active and a.allow_posting;
  select a.id into contribution_payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='employer_contributions_payable' and a.account_type='liability' and a.is_active and a.allow_posting;
  if salary_account_id is null or net_pay_account_id is null
    or (run_row.total_employer_contributions>0 and (contribution_expense_account_id is null or contribution_payable_account_id is null))
    or (run_row.total_paye>0 and deductions_account_id is null)
    or (run_row.total_employee_deductions>0 and employee_deductions_account_id is null) then
    raise exception 'Required payroll ledger accounts are missing or inactive. Check the chart of accounts.';
  end if;

  journal_lines:=jsonb_build_array(
    jsonb_build_object('accountId',salary_account_id,'description','Gross salaries for payroll '||to_char(run_row.period_start,'YYYY-MM'),'debit',run_row.total_gross,'credit',0),
    jsonb_build_object('accountId',net_pay_account_id,'description','Net salaries payable for payroll '||to_char(run_row.period_start,'YYYY-MM'),'debit',0,'credit',run_row.total_net)
  );
  if run_row.total_paye>0 then
    journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object(
      'accountId',deductions_account_id,'description','PAYE payable for payroll '||to_char(run_row.period_start,'YYYY-MM'),
      'debit',0,'credit',run_row.total_paye));
  end if;
  if run_row.total_employee_deductions>0 then
    journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object(
      'accountId',employee_deductions_account_id,'description','Employee deductions payable for payroll '||to_char(run_row.period_start,'YYYY-MM'),
      'debit',0,'credit',run_row.total_employee_deductions));
  end if;
  if run_row.total_employer_contributions>0 then
    journal_lines:=journal_lines||jsonb_build_array(
      jsonb_build_object('accountId',contribution_expense_account_id,'description','Employer contributions for payroll '||to_char(run_row.period_start,'YYYY-MM'),'debit',run_row.total_employer_contributions,'credit',0),
      jsonb_build_object('accountId',contribution_payable_account_id,'description','Employer contributions payable for payroll '||to_char(run_row.period_start,'YYYY-MM'),'debit',0,'credit',run_row.total_employer_contributions)
    );
  end if;

  journal_result:=public.post_school_finance_journal(
    p_school_id,period_id,run_row.period_end,'Payroll accrual '||to_char(run_row.period_start,'YYYY-MM'),
    'payroll',p_run_id,'payroll-accrual-'||p_run_id::text,journal_lines
  );

  update public.school_payroll_runs
  set status='approved',approved_by=actor_id,approved_at=now(),journal_entry_id=(journal_result->>'id')::uuid
  where id=p_run_id and school_id=p_school_id and status='draft';
  if not found then raise exception 'Payroll status changed before approval could be completed'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.approved','school_payroll_run',p_run_id,
    jsonb_build_object('journal_entry_id',journal_result->>'id','financial_period_id',period_id,
      'gross',run_row.total_gross,'net',run_row.total_net,'employer_contributions',run_row.total_employer_contributions));
end;
$function$;

drop function if exists public.mark_school_payroll_run_paid(uuid,uuid,text);
create function public.mark_school_payroll_run_paid(
  p_school_id uuid,p_run_id uuid,p_payment_reference text,p_payment_account_id uuid
)
returns void
language plpgsql
security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  run_row public.school_payroll_runs%rowtype;
  payment_date date:=(now() at time zone 'Africa/Blantyre')::date;
  period_id uuid;
  net_pay_account_id uuid;
  payment_account public.school_chart_of_accounts%rowtype;
  journal_result jsonb;
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:manage')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll management and finance write permissions are required';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if nullif(btrim(coalesce(p_payment_reference,'')),'') is null
    or length(btrim(p_payment_reference))>120 then raise exception 'Enter a valid payment reference'; end if;

  select * into run_row from public.school_payroll_runs r
    where r.id=p_run_id and r.school_id=p_school_id and r.status='approved'
    for update;
  if not found then raise exception 'Only an approved payroll run can be marked as paid'; end if;
  if run_row.journal_entry_id is null then
    raise exception 'This payroll run has no accrual journal. It must be reviewed and accrued before payment.';
  end if;
  if run_row.payment_journal_entry_id is not null then
    raise exception 'A payment journal already exists for this payroll run';
  end if;
  if p_payment_account_id is null then raise exception 'Choose the bank, cash or mobile-money account used for payment'; end if;

  select a.id into net_pay_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accrued_payroll' and a.account_type='liability' and a.is_active and a.allow_posting;
  if net_pay_account_id is null then raise exception 'The accrued payroll liability account is missing or inactive'; end if;

  select * into payment_account from public.school_chart_of_accounts a
    where a.id=p_payment_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;

  select p.id into period_id from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and payment_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if period_id is null then
    raise exception 'Create an open financial period covering the payment date before recording payroll as paid';
  end if;

  journal_result:=public.post_school_finance_journal(
    p_school_id,period_id,payment_date,'Payroll payment '||to_char(run_row.period_start,'YYYY-MM'),
    'payroll',p_run_id,'payroll-payment-'||p_run_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',net_pay_account_id,
        'description','Clear net payroll payable for '||to_char(run_row.period_start,'YYYY-MM'),'debit',run_row.total_net,'credit',0),
      jsonb_build_object('accountId',payment_account.id,'description','Net payroll payment ('||btrim(p_payment_reference)||')','debit',0,'credit',run_row.total_net)
    )
  );

  update public.school_payroll_runs
  set status='paid',paid_by=actor_id,paid_at=now(),payment_reference=btrim(p_payment_reference),
    payment_account_id=payment_account.id,payment_journal_entry_id=(journal_result->>'id')::uuid
  where id=p_run_id and school_id=p_school_id and status='approved';
  if not found then raise exception 'Payroll status changed before payment could be recorded'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.paid','school_payroll_run',p_run_id,
    jsonb_build_object('payment_reference',btrim(p_payment_reference),'payment_account_id',payment_account.id,
      'payment_journal_entry_id',journal_result->>'id','financial_period_id',period_id));
end;
$function$;

revoke all on function public.approve_school_payroll_run(uuid,uuid) from public,anon;
grant execute on function public.approve_school_payroll_run(uuid,uuid) to authenticated;
revoke all on function public.mark_school_payroll_run_paid(uuid,uuid,text,uuid) from public,anon;
grant execute on function public.mark_school_payroll_run_paid(uuid,uuid,text,uuid) to authenticated;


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
  pending_payroll_runs integer;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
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

  select count(*) into pending_payroll_runs
  from public.school_payroll_runs r
  where r.school_id=p_school_id
    and (
    (r.period_end between period_row.period_start and period_row.period_end
      and (r.status='draft' or (r.status in ('approved','paid') and r.journal_entry_id is null)))
    or (r.status='paid'
      and (r.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
      and r.payment_journal_entry_id is null)
  );

  return jsonb_build_object(
    'periodId',p_financial_period_id,'periodStatus',period_row.status,
    'openReconciliations',open_reconciliations,
    'pendingExpenses',pending_expenses,'unpostedExpenses',unposted_expenses,
    'unpostedFeeReceipts',unposted_fee_receipts,'unpostedIncome',unposted_income,
    'pendingPayrollRuns',pending_payroll_runs,
    'ready',period_row.status='open' and open_reconciliations=0 and pending_expenses=0
      and unposted_expenses=0 and unposted_fee_receipts=0 and unposted_income=0
      and pending_payroll_runs=0
  );
end;
$function$;

-- Do not close a period while a payroll run for that period is still a draft
-- or is missing either required ledger posting.
create or replace function private.guard_school_financial_period_payroll_close()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $function$
declare unresolved_runs integer;
begin
  if old.status='open' and new.status in ('closed','locked') then
    select count(*) into unresolved_runs
    from public.school_payroll_runs r
    where r.school_id=new.school_id
      and (
      (r.period_end between new.period_start and new.period_end
        and (r.status='draft' or (r.status in ('approved','paid') and r.journal_entry_id is null)))
      or (r.status='paid'
        and (r.paid_at at time zone 'Africa/Blantyre')::date between new.period_start and new.period_end
        and r.payment_journal_entry_id is null)
    );
    if unresolved_runs>0 then
      raise exception 'Resolve % payroll run(s): approve drafts and ensure payroll accrual and payment journals are recorded before closing this period',unresolved_runs;
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_school_financial_period_payroll_close() from public,anon,authenticated;
drop trigger if exists school_financial_period_payroll_close_guard on public.school_financial_periods;
create trigger school_financial_period_payroll_close_guard
before update of status on public.school_financial_periods
for each row execute function private.guard_school_financial_period_payroll_close();
