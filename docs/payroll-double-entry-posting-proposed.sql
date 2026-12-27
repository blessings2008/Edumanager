-- PROPOSED ONLY — do not apply directly to production.
-- Requires a disposable PostgreSQL/Supabase database and full migration tests first.
-- Adds payroll accrual posting only. Cash disbursement/remittance journals are a separate phase.

begin;

-- Add dedicated control accounts without conflating school-defined deductions with statutory liabilities.
create or replace function public.seed_school_payroll_ledger_accounts(p_school_id uuid)
returns integer
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
declare inserted_count integer;
begin
  if p_school_id is null or not exists(select 1 from public.schools where id=p_school_id) then
    raise exception 'A valid school is required';
  end if;

  if exists(
    select 1 from public.school_chart_of_accounts a
    where a.school_id=p_school_id
      and a.account_code in ('2310','2320','5010')
      and a.system_key not in (
        'employee_deductions_payable',
        'employer_contributions_payable',
        'employer_contributions_expense'
      )
  ) then
    raise exception 'A payroll control account code is already in use; resolve the chart-of-accounts conflict before seeding';
  end if;

  insert into public.school_chart_of_accounts(
    school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting
  ) values
    (p_school_id,'2310','Employee Deductions Payable','liability','credit','employee_deductions_payable',true),
    (p_school_id,'2320','Employer Contributions Payable','liability','credit','employer_contributions_payable',true),
    (p_school_id,'5010','Employer Contributions Expense','expense','debit','employer_contributions_expense',true)
  on conflict (school_id,system_key) do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$function$;

revoke all on function public.seed_school_payroll_ledger_accounts(uuid) from public,anon,authenticated;
grant execute on function public.seed_school_payroll_ledger_accounts(uuid) to service_role;

-- Existing schools and future schools receive the payroll control accounts.
do $migration$
declare school_row record;
begin
  for school_row in select id from public.schools loop
    perform public.seed_school_payroll_ledger_accounts(school_row.id);
  end loop;
end;
$migration$;

create or replace function public.seed_school_chart_of_accounts_after_school_insert()
returns trigger
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
begin
  perform public.seed_school_chart_of_accounts(new.id);
  perform public.seed_school_payroll_ledger_accounts(new.id);
  return new;
end;
$function$;

alter table public.school_payroll_runs
  add column if not exists ledger_journal_entry_id uuid,
  add column if not exists ledger_posted_at timestamptz;

alter table public.school_payroll_runs
  add constraint school_payroll_runs_ledger_journal_fk
    foreign key (school_id,ledger_journal_entry_id)
    references public.school_finance_journal_entries(school_id,id)
    on delete restrict,
  add constraint school_payroll_runs_ledger_posting_state
    check ((ledger_journal_entry_id is null and ledger_posted_at is null)
        or (ledger_journal_entry_id is not null and ledger_posted_at is not null));

create unique index if not exists school_payroll_runs_ledger_journal_unique
  on public.school_payroll_runs(school_id,ledger_journal_entry_id)
  where ledger_journal_entry_id is not null;

create or replace function public.post_school_payroll_accrual(
  p_school_id uuid,
  p_payroll_run_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  payroll_row public.school_payroll_runs%rowtype;
  period_row public.school_financial_periods%rowtype;
  salary_account uuid;
  accrued_account uuid;
  employee_deductions_account uuid;
  employer_expense_account uuid;
  employer_payable_account uuid;
  line_totals record;
  journal_lines jsonb;
  journal_result jsonb;
  journal_id uuid;
  idempotency_key text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;

  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';

  if actor_user_id is null
    or not private.has_school_permission(p_school_id,'finance:write')
    or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You need finance posting and approval permissions to post payroll';
  end if;

  select * into payroll_row
  from public.school_payroll_runs r
  where r.id=p_payroll_run_id and r.school_id=p_school_id
  for update;

  if not found then raise exception 'Payroll run was not found'; end if;
  if payroll_row.status not in ('approved','paid') then
    raise exception 'Only an approved payroll run can be posted to the ledger';
  end if;

  if payroll_row.created_by=actor_user_id or payroll_row.approved_by=actor_user_id then
    raise exception 'The payroll preparer and approver cannot post this payroll to the ledger';
  end if;

  if payroll_row.ledger_journal_entry_id is not null then
    select jsonb_build_object(
      'id',j.id,'entryNumber',j.entry_number,'status',j.status,
      'totalDebit',j.total_debit,'totalCredit',j.total_credit,'alreadyPosted',true
    )
    into journal_result
    from public.school_finance_journal_entries j
    where j.school_id=p_school_id and j.id=payroll_row.ledger_journal_entry_id;
    if journal_result is null then
      raise exception 'The linked payroll journal could not be found';
    end if;
    return journal_result;
  end if;

  select * into period_row
  from public.school_financial_periods p
  where p.school_id=p_school_id
    and p.period_start<=payroll_row.period_end
    and p.period_end>=payroll_row.period_end
    and p.status='open'
  for update;

  if not found then
    raise exception 'Create or open a financial period covering the payroll period end before posting';
  end if;

  select
    coalesce(round(sum(l.gross_pay),2),0) as gross_pay,
    coalesce(round(sum(l.employee_deductions),2),0) as employee_deductions,
    coalesce(round(sum(l.employer_contributions),2),0) as employer_contributions,
    coalesce(round(sum(l.net_pay),2),0) as net_pay,
    count(*) as line_count
  into line_totals
  from public.school_payroll_run_lines l
  where l.school_id=p_school_id and l.payroll_run_id=p_payroll_run_id;

  if line_totals.line_count=0
    or line_totals.gross_pay<=0
    or line_totals.employee_deductions<0
    or line_totals.employer_contributions<0
    or line_totals.net_pay<0
    or line_totals.gross_pay<>line_totals.net_pay+line_totals.employee_deductions then
    raise exception 'Payroll line totals are missing or do not reconcile; ledger posting was stopped';
  end if;

  if line_totals.gross_pay<>payroll_row.total_gross
    or line_totals.employee_deductions<>payroll_row.total_employee_deductions
    or line_totals.employer_contributions<>payroll_row.total_employer_contributions
    or line_totals.net_pay<>payroll_row.total_net then
    raise exception 'Payroll header totals do not match the employee snapshots';
  end if;

  select id into salary_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='staff_salaries' and is_active and allow_posting;
  select id into accrued_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='accrued_payroll' and is_active and allow_posting;
  select id into employee_deductions_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employee_deductions_payable' and is_active and allow_posting;
  select id into employer_expense_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employer_contributions_expense' and is_active and allow_posting;
  select id into employer_payable_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employer_contributions_payable' and is_active and allow_posting;

  if salary_account is null or accrued_account is null or employee_deductions_account is null
    or employer_expense_account is null or employer_payable_account is null then
    raise exception 'Payroll ledger control accounts are missing or inactive';
  end if;

  select jsonb_agg(jsonb_build_object(
    'accountId',account_id,'description',description,
    'debit',debit_amount::text,'credit',credit_amount::text
  ) order by line_order)
  into journal_lines
  from (values
    (1,salary_account,'Gross staff salaries',line_totals.gross_pay,0::numeric),
    (2,employer_expense_account,'Employer contributions expense',line_totals.employer_contributions,0::numeric),
    (3,accrued_account,'Net payroll payable',0::numeric,line_totals.net_pay),
    (4,employee_deductions_account,'Employee deductions payable',0::numeric,line_totals.employee_deductions),
    (5,employer_payable_account,'Employer contributions payable',0::numeric,line_totals.employer_contributions)
  ) as posting_lines(line_order,account_id,description,debit_amount,credit_amount)
  where debit_amount>0 or credit_amount>0;

  idempotency_key:='payroll-accrual:'||p_payroll_run_id::text;

  journal_result:=public.post_school_finance_journal(
    p_school_id,
    period_row.id,
    payroll_row.period_end,
    'Payroll accrual for '||to_char(payroll_row.period_start,'YYYY-MM'),
    'payroll',
    p_payroll_run_id,
    idempotency_key,
    journal_lines
  );

  journal_id:=(journal_result->>'id')::uuid;

  update public.school_payroll_runs
  set ledger_journal_entry_id=journal_id,ledger_posted_at=now()
  where school_id=p_school_id and id=p_payroll_run_id
    and ledger_journal_entry_id is null;

  if not found then
    raise exception 'Payroll ledger link changed unexpectedly; transaction rolled back';
  end if;

  return journal_result || jsonb_build_object('alreadyPosted',false);
end;
$function$;

revoke all on function public.post_school_payroll_accrual(uuid,uuid) from public,anon;
grant execute on function public.post_school_payroll_accrual(uuid,uuid) to authenticated;

-- No data backfill or posting of historical payroll runs is performed.
-- No payment transfer, cash/bank journal, or deduction remittance is initiated.

rollback;
