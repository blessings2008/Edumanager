-- Payroll approval and full payment now post auditable double-entry journals.
-- No statutory tax calculation is reintroduced.


create or replace function private.seed_school_payroll_chart_accounts(p_school_id uuid)
returns void language plpgsql security definer
set search_path=pg_catalog,public,pg_temp
as $function$
begin
  insert into public.school_chart_of_accounts(
    school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting
  ) values
    (p_school_id,'2110','Net Salaries Payable','liability','credit','net_payroll_payable',true),
    (p_school_id,'2310','Employee Deductions Clearing','liability','credit','employee_deductions_clearing',true),
    (p_school_id,'2320','Employer Contributions Payable','liability','credit','employer_contributions_payable',true),
    (p_school_id,'5700','Employer Contributions Expense','expense','debit','employer_contributions_expense',true)
  on conflict (school_id,system_key) do nothing;
end;
$function$;
revoke all on function private.seed_school_payroll_chart_accounts(uuid) from public,anon,authenticated,service_role;

create or replace function private.seed_school_payroll_chart_accounts_after_school_insert()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private,pg_temp
as $function$
begin
  perform private.seed_school_payroll_chart_accounts(new.id);
  return new;
end;
$function$;
revoke all on function private.seed_school_payroll_chart_accounts_after_school_insert() from public,anon,authenticated,service_role;

drop trigger if exists schools_seed_payroll_chart_accounts on public.schools;
create trigger schools_seed_payroll_chart_accounts after insert on public.schools
for each row execute function private.seed_school_payroll_chart_accounts_after_school_insert();

do $seed$
declare school_row record;
begin
  for school_row in select id from public.schools loop
    perform private.seed_school_payroll_chart_accounts(school_row.id);
  end loop;
end;
$seed$;

alter table public.school_payroll_runs
  add column if not exists accrual_journal_entry_id uuid,
  add column if not exists payment_journal_entry_id uuid,
  add column if not exists payment_account_id uuid,
  add column if not exists payment_entry_date date,
  add column if not exists payment_confirmed boolean not null default false,
  add column if not exists reversed_at timestamptz,
  add column if not exists reversed_by uuid references public.users(id) on delete restrict,
  add column if not exists reversal_reason text,
  add column if not exists reversal_entry_date date,
  add column if not exists reversal_cash_effect_confirmed boolean not null default false,
  add column if not exists accrual_reversal_journal_entry_id uuid,
  add column if not exists payment_reversal_journal_entry_id uuid;

alter table public.school_payroll_runs
  drop constraint if exists school_payroll_runs_status_check;
alter table public.school_payroll_runs
  add constraint school_payroll_runs_status_check
  check (status in ('draft','approved','paid','void','reversed'));

alter table public.school_payroll_runs
  drop constraint if exists school_payroll_runs_approval_state;
alter table public.school_payroll_runs
  add constraint school_payroll_runs_approval_state check (
    (status in ('draft','void') and approved_by is null and approved_at is null
      and paid_by is null and paid_at is null and reversed_by is null and reversed_at is null)
    or (status='approved' and approved_by is not null and approved_at is not null
      and paid_by is null and paid_at is null and reversed_by is null and reversed_at is null)
    or (status='paid' and approved_by is not null and approved_at is not null
      and paid_by is not null and paid_at is not null and reversed_by is null and reversed_at is null)
    or (status='reversed' and approved_by is not null and approved_at is not null
      and reversed_by is not null and reversed_at is not null
      and ((payment_journal_entry_id is null and paid_by is null and paid_at is null)
        or (payment_journal_entry_id is not null and paid_by is not null and paid_at is not null)))
  );

alter table public.school_payroll_runs
  drop constraint if exists school_payroll_runs_reversal_metadata_check;
alter table public.school_payroll_runs
  add constraint school_payroll_runs_reversal_metadata_check check (
    (reversed_at is null and reversed_by is null and reversal_reason is null
      and reversal_entry_date is null and reversal_cash_effect_confirmed=false
      and accrual_reversal_journal_entry_id is null and payment_reversal_journal_entry_id is null)
    or (reversed_at is not null and reversed_by is not null
      and reversal_reason is not null and char_length(btrim(reversal_reason)) between 3 and 400
      and reversal_entry_date is not null and accrual_reversal_journal_entry_id is not null
      and ((payment_journal_entry_id is null and payment_reversal_journal_entry_id is null
          and reversal_cash_effect_confirmed=false)
        or (payment_journal_entry_id is not null and payment_reversal_journal_entry_id is not null
          and reversal_cash_effect_confirmed=true)))
  );

alter table public.school_payroll_runs
  drop constraint if exists school_payroll_runs_accounting_state_check;
alter table public.school_payroll_runs
  add constraint school_payroll_runs_accounting_state_check check (
    (status in ('draft','void') and accrual_journal_entry_id is null
      and payment_journal_entry_id is null and payment_account_id is null and payment_entry_date is null and payment_confirmed=false
      and accrual_reversal_journal_entry_id is null and payment_reversal_journal_entry_id is null)
    or (status='approved' and accrual_journal_entry_id is not null
      and payment_journal_entry_id is null and payment_account_id is null and payment_entry_date is null and payment_confirmed=false
      and accrual_reversal_journal_entry_id is null and payment_reversal_journal_entry_id is null)
    or (status='paid' and accrual_journal_entry_id is not null
      and payment_journal_entry_id is not null and payment_account_id is not null and payment_entry_date is not null and payment_confirmed=true
      and accrual_reversal_journal_entry_id is null and payment_reversal_journal_entry_id is null)
    or (status='reversed' and accrual_journal_entry_id is not null
      and accrual_reversal_journal_entry_id is not null
      and ((payment_journal_entry_id is null and payment_reversal_journal_entry_id is null
          and payment_account_id is null and payment_entry_date is null and payment_confirmed=false)
        or (payment_journal_entry_id is not null and payment_reversal_journal_entry_id is not null
          and payment_account_id is not null and payment_entry_date is not null and payment_confirmed=true)))
  ) not valid;

do $constraints$
begin
  if not exists(select 1 from pg_constraint where conname='school_payroll_runs_accrual_journal_fk') then
    alter table public.school_payroll_runs add constraint school_payroll_runs_accrual_journal_fk
      foreign key (school_id,accrual_journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
  if not exists(select 1 from pg_constraint where conname='school_payroll_runs_payment_journal_fk') then
    alter table public.school_payroll_runs add constraint school_payroll_runs_payment_journal_fk
      foreign key (school_id,payment_journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
  if not exists(select 1 from pg_constraint where conname='school_payroll_runs_payment_account_fk') then
    alter table public.school_payroll_runs add constraint school_payroll_runs_payment_account_fk
      foreign key (school_id,payment_account_id)
      references public.school_chart_of_accounts(school_id,id) on delete restrict;
  end if;
  if not exists(select 1 from pg_constraint where conname='school_payroll_runs_accrual_reversal_journal_fk') then
    alter table public.school_payroll_runs add constraint school_payroll_runs_accrual_reversal_journal_fk
      foreign key (school_id,accrual_reversal_journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
  if not exists(select 1 from pg_constraint where conname='school_payroll_runs_payment_reversal_journal_fk') then
    alter table public.school_payroll_runs add constraint school_payroll_runs_payment_reversal_journal_fk
      foreign key (school_id,payment_reversal_journal_entry_id)
      references public.school_finance_journal_entries(school_id,id) on delete restrict;
  end if;
end;
$constraints$;

create unique index if not exists school_payroll_runs_accrual_journal_unique
  on public.school_payroll_runs(school_id,accrual_journal_entry_id)
  where accrual_journal_entry_id is not null;
create unique index if not exists school_payroll_runs_payment_journal_unique
  on public.school_payroll_runs(school_id,payment_journal_entry_id)
  where payment_journal_entry_id is not null;
create unique index if not exists school_payroll_runs_accrual_reversal_journal_unique
  on public.school_payroll_runs(school_id,accrual_reversal_journal_entry_id)
  where accrual_reversal_journal_entry_id is not null;
create unique index if not exists school_payroll_runs_payment_reversal_journal_unique
  on public.school_payroll_runs(school_id,payment_reversal_journal_entry_id)
  where payment_reversal_journal_entry_id is not null;

create or replace function public.create_school_payroll_run(p_school_id uuid,p_period_start date)
returns uuid
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid; run_id uuid; period_end date; missing_count integer; period_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to create payroll runs';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_period_start is null or p_period_start<>date_trunc('month',p_period_start)::date then
    raise exception 'Payroll periods must start on the first day of a calendar month';
  end if;
  period_end:=(p_period_start+interval '1 month - 1 day')::date;
  select p.id into period_id from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and p_period_start>=p.period_start and period_end<=p.period_end
  order by p.period_start desc limit 1 for update;
  if period_id is null then
    raise exception 'An open financial period covering the entire payroll month is required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_period_start::text||':payroll',0));
  if exists(select 1 from public.school_payroll_runs r where r.school_id=p_school_id and r.period_start=p_period_start and r.status<>'void') then
    raise exception 'A payroll run already exists for this month';
  end if;
  select count(*) into missing_count
  from (
    select p.membership_id,
      (least(period_end,coalesce(p.end_date,period_end))
        - greatest(p_period_start,coalesce(p.start_date,p_period_start)) + 1) as employment_days,
      coalesce(sum(greatest(0,
        least(period_end,coalesce(c.effective_to,period_end),coalesce(p.end_date,period_end))
        - greatest(p_period_start,c.effective_from,coalesce(p.start_date,p_period_start)) + 1
      )),0) as covered_days
    from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id
    left join public.school_staff_compensation c
      on c.school_id=p_school_id and c.membership_id=p.membership_id and c.is_active
      and c.effective_from<=period_end and (c.effective_to is null or c.effective_to>=p_period_start)
    where p.school_id=p_school_id and p.employment_status in ('active','on_leave','ended')
      and (p.start_date is null or p.start_date<=period_end)
      and (p.end_date is null or p.end_date>=p_period_start)
    group by p.membership_id,p.start_date,p.end_date
  ) coverage
  where coverage.covered_days < coverage.employment_days;
  if missing_count>0 then
    raise exception 'Payroll cannot be created: % active staff member(s) do not have compensation configured for this month',missing_count;
  end if;
  insert into public.school_payroll_runs(school_id,period_start,period_end,created_by)
  values(p_school_id,p_period_start,period_end,actor_id) returning id into run_id;

  insert into public.school_payroll_run_lines(
    school_id,payroll_run_id,membership_id,staff_name_snapshot,employee_number_snapshot,job_title_snapshot,
    basic_salary,allowances,taxable_pay,paye,employee_deductions,employer_contributions,gross_pay,net_pay,calculation_details
  )
  with staff_rows as (
    select p.school_id,p.membership_id,p.employee_number,p.job_title,p.start_date,p.end_date,
      u.full_name,
      greatest(p_period_start,coalesce(p.start_date,p_period_start)) as active_from,
      least(period_end,coalesce(p.end_date,period_end)) as active_to,
      coalesce(comp.basic_amount,0)::numeric(14,2) as basic_amount,
      coalesce(comp.compensation_segments,'[]'::jsonb) as compensation_segments
    from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id
    join public.users u on u.id=m.user_id
    join lateral (
      select
        coalesce(round(sum(sc.monthly_basic_salary *
          greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
            - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1)::numeric
          / extract(day from period_end)::numeric),2),0) as basic_amount,
        coalesce(jsonb_agg(jsonb_build_object(
          'monthly_basic_salary',sc.monthly_basic_salary,
          'effective_from',sc.effective_from,
          'effective_to',sc.effective_to,
          'days_paid',greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
            - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1),
          'amount',round(sc.monthly_basic_salary *
            greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
              - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1)::numeric
            / extract(day from period_end)::numeric,2)
        ) order by sc.effective_from) filter(where sc.id is not null),'[]'::jsonb) as compensation_segments
      from public.school_staff_compensation sc
      where sc.school_id=p_school_id and sc.membership_id=p.membership_id and sc.is_active
        and sc.effective_from<=period_end and (sc.effective_to is null or sc.effective_to>=p_period_start)
    ) comp on true
    where p.school_id=p_school_id and p.employment_status in ('active','on_leave','ended')
      and (p.start_date is null or p.start_date<=period_end)
      and (p.end_date is null or p.end_date>=p_period_start)
  ), calculations as (
    select s.*,
      coalesce(items.allowances,0)::numeric(14,2) as allowances,
      coalesce(items.employee_deductions,0)::numeric(14,2) as employee_deductions,
      coalesce(items.employer_contributions,0)::numeric(14,2) as employer_contributions,
      coalesce(items.details,'[]'::jsonb) as item_details
    from staff_rows s
    left join lateral (
      select
        round(sum(case when i.item_type='allowance' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as allowances,
        round(sum(case when i.item_type='employee_deduction' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employee_deductions,
        round(sum(case when i.item_type='employer_contribution' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employer_contributions,
        jsonb_agg(jsonb_build_object('name',i.item_name,'type',i.item_type,'amount',
          round(i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric,2),
          'effective',true)) filter(where i.id is not null) as details
      from public.school_staff_pay_items i
      where i.school_id=p_school_id and i.membership_id=s.membership_id and i.is_active
        and i.effective_from<=period_end and (i.effective_to is null or i.effective_to>=p_period_start)
    ) items on true
  )
  select p_school_id,run_id,c.membership_id,c.full_name,c.employee_number,c.job_title,
    c.basic_amount,c.allowances,
    0,
    0,
    c.employee_deductions,c.employer_contributions,
    round(c.basic_amount+c.allowances,2),
    round(c.basic_amount+c.allowances-c.employee_deductions,2),
    jsonb_build_object('currency','MWK','period_start',p_period_start,'period_end',period_end,
      'compensation_segments',c.compensation_segments,'pay_items',c.item_details)
  from calculations c;

  if not exists(select 1 from public.school_payroll_run_lines l where l.school_id=p_school_id and l.payroll_run_id=run_id) then
    raise exception 'No eligible staff members with configured compensation were found for this payroll month';
  end if;
  if exists(select 1 from public.school_payroll_run_lines l
    where l.school_id=p_school_id and l.payroll_run_id=run_id and l.net_pay<=0) then
    raise exception 'Employee deductions must be lower than gross pay so every employee has a positive net salary';
  end if;

  update public.school_payroll_runs r set
    employee_count=(select count(*) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),
    total_gross=coalesce((select sum(l.gross_pay) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_paye=coalesce((select sum(l.paye) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_employee_deductions=coalesce((select sum(l.employee_deductions) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_net=coalesce((select sum(l.net_pay) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_employer_contributions=coalesce((select sum(l.employer_contributions) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0)
  where r.id=run_id and r.school_id=p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.created','school_payroll_run',run_id,
    jsonb_build_object('period_start',p_period_start,'period_end',period_end));
  return run_id;
exception when unique_violation then
  raise exception 'A payroll run already exists for this month';
end;
$function$;


create or replace function public.approve_school_payroll_run(p_school_id uuid,p_run_id uuid)
returns void language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  run_row public.school_payroll_runs%rowtype;
  period_row public.school_financial_periods%rowtype;
  salaries_account uuid;
  employer_expense_account uuid;
  net_payable_account uuid;
  deductions_clearing_account uuid;
  employer_payable_account uuid;
  journal_lines jsonb;
  journal_result jsonb;
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:approve')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You need payroll approval and finance write permission to approve payroll';
  end if;
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  select * into run_row from public.school_payroll_runs r
  where r.school_id=p_school_id and r.id=p_run_id and r.status='draft' for update;
  if not found then raise exception 'Draft payroll run was not found'; end if;
  if run_row.created_by=actor_id then
    raise exception 'Payroll must be approved by a different authorised user than the person who prepared it';
  end if;
  if run_row.total_gross<=0 or run_row.total_net<=0
    or run_row.total_employee_deductions<0 or run_row.total_employer_contributions<0
    or round(run_row.total_gross-run_row.total_employee_deductions,2)<>run_row.total_net then
    raise exception 'Payroll totals are inconsistent; review the payroll run before approval';
  end if;
  select * into period_row from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and run_row.period_start>=p.period_start and run_row.period_end<=p.period_end
  order by p.period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the entire payroll month is required'; end if;

  select id into salaries_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='staff_salaries' and is_active and allow_posting;
  select id into employer_expense_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employer_contributions_expense' and is_active and allow_posting;
  select id into net_payable_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='net_payroll_payable' and is_active and allow_posting;
  select id into deductions_clearing_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employee_deductions_clearing' and is_active and allow_posting;
  select id into employer_payable_account from public.school_chart_of_accounts
    where school_id=p_school_id and system_key='employer_contributions_payable' and is_active and allow_posting;
  if salaries_account is null or employer_expense_account is null or net_payable_account is null
    or deductions_clearing_account is null or employer_payable_account is null then
    raise exception 'Required payroll ledger accounts are missing or inactive; restore the payroll system accounts before approving';
  end if;

  select jsonb_agg(jsonb_build_object(
    'accountId',account_id,'debit',debit_amount,'credit',credit_amount,'description',line_description
  ) order by line_order) into journal_lines
  from (values
    (1,salaries_account,run_row.total_gross,0::numeric,'Gross salaries and allowances'),
    (2,employer_expense_account,run_row.total_employer_contributions,0::numeric,'Employer contributions expense'),
    (3,net_payable_account,0::numeric,run_row.total_net,'Net salaries payable'),
    (4,deductions_clearing_account,0::numeric,run_row.total_employee_deductions,'Employee deductions clearing'),
    (5,employer_payable_account,0::numeric,run_row.total_employer_contributions,'Employer contributions payable')
  ) as lines(line_order,account_id,debit_amount,credit_amount,line_description)
  where debit_amount>0 or credit_amount>0;

  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,run_row.period_end,
    'Payroll accrual for '||to_char(run_row.period_start,'YYYY-MM'),
    'payroll',run_row.id,'payroll-accrual:'||run_row.id::text,journal_lines
  );
  update public.school_payroll_runs
  set status='approved',approved_by=actor_id,approved_at=now(),
      accrual_journal_entry_id=(journal_result->>'id')::uuid
  where school_id=p_school_id and id=p_run_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.approved','school_payroll_run',p_run_id,
    jsonb_build_object('accrual_journal_entry_id',journal_result->>'id',
      'financial_period_id',period_row.id,'gross_pay',run_row.total_gross,
      'employee_deductions',run_row.total_employee_deductions,
      'employer_contributions',run_row.total_employer_contributions,'net_pay',run_row.total_net));
end;
$function$;
revoke all on function public.approve_school_payroll_run(uuid,uuid) from public,anon;
grant execute on function public.approve_school_payroll_run(uuid,uuid) to authenticated;



create or replace function public.get_school_payroll_payment_accounts(p_school_id uuid)
returns table(id uuid,account_code text,account_name text,system_key text)
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:manage')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll management and finance write permission are required to record payroll payments';
  end if;
  return query select a.id,a.account_code,a.account_name,a.system_key
  from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.is_active and a.allow_posting
    and a.account_type='asset'
    and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
  order by a.account_code;
end;
$function$;
revoke all on function public.get_school_payroll_payment_accounts(uuid) from public,anon;
grant execute on function public.get_school_payroll_payment_accounts(uuid) to authenticated;

drop function if exists public.mark_school_payroll_run_paid(uuid,uuid,text);

create or replace function public.mark_school_payroll_run_paid(
  p_school_id uuid,p_run_id uuid,p_payment_reference text,p_payment_account_id uuid,p_payment_date date,
  p_payment_confirmed boolean
)
returns void language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  run_row public.school_payroll_runs%rowtype;
  period_row public.school_financial_periods%rowtype;
  account_row public.school_chart_of_accounts%rowtype;
  payable_account_id uuid;
  journal_result jsonb;
  clean_reference text:=nullif(btrim(coalesce(p_payment_reference,'')),'');
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:manage')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll management and finance write permission are required to record payroll payment';
  end if;
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_payment_confirmed is distinct from true then
    raise exception 'Confirm that the full net payroll amount has already been transferred to employees before recording payment';
  end if;
  if clean_reference is null or length(clean_reference) not between 3 and 120
    or p_payment_account_id is null or p_payment_date is null then
    raise exception 'Enter a payment reference, payment account and payment date';
  end if;
  select * into run_row from public.school_payroll_runs r
  where r.school_id=p_school_id and r.id=p_run_id and r.status='approved' for update;
  if not found then raise exception 'Only an approved payroll run can be marked as paid'; end if;
  if run_row.accrual_journal_entry_id is null or not exists(
    select 1 from public.school_finance_journal_entries j
    where j.school_id=p_school_id and j.id=run_row.accrual_journal_entry_id and j.status='posted'
  ) then raise exception 'Payroll accrual journal must be posted before recording payment'; end if;
  if run_row.total_net<=0 then raise exception 'This payroll run has no positive net salary balance to pay'; end if;
  if p_payment_date<run_row.period_end then raise exception 'The payroll payment date cannot precede the end of the payroll month'; end if;
  select * into account_row from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.id=p_payment_account_id
    and a.is_active and a.allow_posting and a.account_type='asset'
    and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing');
  if not found then raise exception 'Select an active school cash, bank or mobile-money ledger account'; end if;
  select * into period_row from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and p_payment_date between p.period_start and p.period_end
  order by p.period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the payroll payment date is required'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.system_key='net_payroll_payable'
    and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The net salaries payable account is missing or inactive'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_payment_date,
    'Net payroll payment for '||to_char(run_row.period_start,'YYYY-MM'),
    'payroll',run_row.id,'payroll-payment:'||run_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',payable_account_id,'debit',run_row.total_net,'credit',0,'description','Settle net salaries payable'),
      jsonb_build_object('accountId',p_payment_account_id,'debit',0,'credit',run_row.total_net,'description','Payroll disbursement')
    )
  );
  update public.school_payroll_runs
  set status='paid',paid_by=actor_id,paid_at=now(),payment_reference=clean_reference,
      payment_journal_entry_id=(journal_result->>'id')::uuid,
      payment_account_id=p_payment_account_id,payment_entry_date=p_payment_date,payment_confirmed=true
  where school_id=p_school_id and id=p_run_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.paid','school_payroll_run',p_run_id,
    jsonb_build_object('payment_reference',clean_reference,'payment_date',p_payment_date,
      'payment_account_id',p_payment_account_id,'payment_journal_entry_id',journal_result->>'id','payment_confirmed',true));
end;
$function$;
revoke all on function public.mark_school_payroll_run_paid(uuid,uuid,text,uuid,date,boolean) from public,anon;
grant execute on function public.mark_school_payroll_run_paid(uuid,uuid,text,uuid,date,boolean) to authenticated;


create or replace function public.reverse_school_payroll_run(
  p_school_id uuid,p_run_id uuid,p_reversal_date date,p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  run_row public.school_payroll_runs%rowtype;
  period_row public.school_financial_periods%rowtype;
  accrual_entry public.school_finance_journal_entries%rowtype;
  payment_entry public.school_finance_journal_entries%rowtype;
  accrual_reversal jsonb;
  payment_reversal jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:approve')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll approval and finance write permission are required to reverse payroll';
  end if;
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_reversal_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;

  select * into run_row from public.school_payroll_runs r
  where r.school_id=p_school_id and r.id=p_run_id for update;
  if not found then raise exception 'Payroll run was not found'; end if;
  if run_row.status='reversed' then
    if run_row.reversal_entry_date is distinct from p_reversal_date
      or run_row.reversal_reason is distinct from reason_text
      or run_row.reversal_cash_effect_confirmed is distinct from p_cash_effect_confirmed then
      raise exception 'This payroll run has already been reversed with different reversal details';
    end if;
    return jsonb_build_object('id',run_row.id,'status','reversed','alreadyReversed',true,
      'reversalEntryDate',run_row.reversal_entry_date,'reversalReason',run_row.reversal_reason,
      'accrualReversalJournalEntryId',run_row.accrual_reversal_journal_entry_id,
      'paymentReversalJournalEntryId',run_row.payment_reversal_journal_entry_id,
      'cashEffectConfirmed',run_row.reversal_cash_effect_confirmed);
  end if;
  if run_row.status not in ('approved','paid') then
    raise exception 'Only approved or paid payroll runs can be reversed';
  end if;
  if run_row.created_by=actor_id then
    raise exception 'Payroll reversal must be performed by someone other than the person who prepared the run';
  end if;
  if run_row.status='paid' and p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that no salary payment was made or that the funds were returned before reversing paid payroll';
  end if;
  if run_row.status='approved' and p_cash_effect_confirmed is distinct from false then
    raise exception 'An unpaid payroll reversal must not claim a cash refund';
  end if;

  select * into accrual_entry from public.school_finance_journal_entries j
  where j.school_id=p_school_id and j.id=run_row.accrual_journal_entry_id
    and j.source_type='payroll' and j.source_id=p_run_id and j.status='posted';
  if not found then raise exception 'The original payroll accrual journal is missing or not posted'; end if;

  if run_row.status='paid' then
    select * into payment_entry from public.school_finance_journal_entries j
    where j.school_id=p_school_id and j.id=run_row.payment_journal_entry_id
      and j.source_type='payroll' and j.source_id=p_run_id and j.status='posted';
    if not found then raise exception 'The original payroll payment journal is missing or not posted'; end if;
    if p_reversal_date<payment_entry.entry_date then
      raise exception 'The reversal date cannot precede the original payroll payment date';
    end if;
  end if;
  if p_reversal_date<accrual_entry.entry_date then
    raise exception 'The reversal date cannot precede the original payroll accrual date';
  end if;

  select * into period_row from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and p_reversal_date between p.period_start and p.period_end
  order by p.period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the payroll reversal date is required'; end if;

  if run_row.status='paid' then
    payment_reversal:=private.reverse_school_finance_journal(
      p_school_id,run_row.payment_journal_entry_id,period_row.id,p_reversal_date,
      left('Payroll '||to_char(run_row.period_start,'YYYY-MM')||' payment reversal: '||reason_text,400)
    );
  end if;
  accrual_reversal:=private.reverse_school_finance_journal(
    p_school_id,run_row.accrual_journal_entry_id,period_row.id,p_reversal_date,
    left('Payroll '||to_char(run_row.period_start,'YYYY-MM')||' accrual reversal: '||reason_text,400)
  );

  update public.school_payroll_runs
  set status='reversed',reversed_at=now(),reversed_by=actor_id,
      reversal_reason=reason_text,reversal_entry_date=p_reversal_date,
      reversal_cash_effect_confirmed=(run_row.status='paid'),
      payment_reversal_journal_entry_id=case when run_row.status='paid' then (payment_reversal->>'id')::uuid else null end,
      accrual_reversal_journal_entry_id=(accrual_reversal->>'id')::uuid
  where school_id=p_school_id and id=p_run_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.reversed','school_payroll_run',p_run_id,
    jsonb_build_object('reversal_date',p_reversal_date,'reason',reason_text,
      'cash_effect_confirmed',(run_row.status='paid'),
      'accrual_journal_entry_id',run_row.accrual_journal_entry_id,
      'accrual_reversal_journal_entry_id',accrual_reversal->>'id',
      'payment_journal_entry_id',run_row.payment_journal_entry_id,
      'payment_reversal_journal_entry_id',payment_reversal->>'id'));

  return jsonb_build_object('id',p_run_id,'status','reversed','alreadyReversed',false,
    'reversalEntryDate',p_reversal_date,'reversalReason',reason_text,
    'accrualReversalJournalEntryId',accrual_reversal->>'id',
    'paymentReversalJournalEntryId',payment_reversal->>'id',
    'cashEffectConfirmed',(run_row.status='paid'));
end;
$function$;
revoke all on function public.reverse_school_payroll_run(uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_school_payroll_run(uuid,uuid,date,text,boolean) to authenticated;

drop function if exists public.get_school_payroll_runs(uuid);
create or replace function public.get_school_payroll_runs(p_school_id uuid)
returns table(id uuid,period_start date,period_end date,status text,employee_count integer,
  total_gross numeric,total_paye numeric,total_employee_deductions numeric,total_net numeric,
  total_employer_contributions numeric,created_at timestamptz,approved_at timestamptz,paid_at timestamptz,
  accrual_journal_entry_id uuid,payment_journal_entry_id uuid,payment_account_id uuid,payment_entry_date date,payment_confirmed boolean,
  reversed_at timestamptz,reversed_by uuid,reversal_reason text,reversal_entry_date date,
  reversal_cash_effect_confirmed boolean,accrual_reversal_journal_entry_id uuid,payment_reversal_journal_entry_id uuid)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  return query select r.id,r.period_start,r.period_end,r.status,r.employee_count,r.total_gross,r.total_paye,
    r.total_employee_deductions,r.total_net,r.total_employer_contributions,r.created_at,r.approved_at,r.paid_at,
    r.accrual_journal_entry_id,r.payment_journal_entry_id,r.payment_account_id,r.payment_entry_date,r.payment_confirmed,
    r.reversed_at,r.reversed_by,r.reversal_reason,r.reversal_entry_date,r.reversal_cash_effect_confirmed,
    r.accrual_reversal_journal_entry_id,r.payment_reversal_journal_entry_id
  from public.school_payroll_runs r where r.school_id=p_school_id order by r.period_start desc;
end;
$function$;
revoke all on function public.get_school_payroll_runs(uuid) from public,anon;
grant execute on function public.get_school_payroll_runs(uuid) to authenticated;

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
  unposted_payroll integer;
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


  select count(*) into pending_payroll_runs
  from public.school_payroll_runs r
  where r.school_id=p_school_id and r.status='draft'
    and r.period_end between period_row.period_start and period_row.period_end;

  select count(*) into unposted_payroll
  from public.school_payroll_runs r
  where r.school_id=p_school_id and (
    (r.status in ('approved','paid') and r.period_end between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=r.school_id and j.id=r.accrual_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (r.status='paid' and r.payment_entry_date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=r.school_id and j.id=r.payment_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (r.status='reversed' and r.reversal_entry_date between period_row.period_start and period_row.period_end
      and (
        not exists(select 1 from public.school_finance_journal_entries j
          where j.school_id=r.school_id and j.id=r.accrual_reversal_journal_entry_id
            and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end)
        or (r.payment_journal_entry_id is not null and not exists(select 1 from public.school_finance_journal_entries j
          where j.school_id=r.school_id and j.id=r.payment_reversal_journal_entry_id
            and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
      ))
  );

  return jsonb_build_object(
    'periodId',p_financial_period_id,'periodStatus',period_row.status,
    'openReconciliations',open_reconciliations,
    'pendingExpenses',pending_expenses,'unpostedExpenses',unposted_expenses,
    'unpostedFeeReceipts',unposted_fee_receipts,'unpostedIncome',unposted_income,
    'pendingPayrollRuns',pending_payroll_runs,'unpostedPayroll',unposted_payroll,
    'ready',period_row.status='open' and open_reconciliations=0 and pending_expenses=0
      and unposted_expenses=0 and unposted_fee_receipts=0 and unposted_income=0
      and pending_payroll_runs=0 and unposted_payroll=0
  );
end;
$function$;
revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated;

create or replace function public.close_school_financial_period(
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
  pending_payroll_runs integer;
  unposted_payroll integer;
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


  select count(*) into pending_payroll_runs
  from public.school_payroll_runs r
  where r.school_id=p_school_id and r.status='draft'
    and r.period_end between period_row.period_start and period_row.period_end;
  if pending_payroll_runs>0 then
    raise exception 'Approve or void all draft payroll runs dated in this period before closing it';
  end if;

  select count(*) into unposted_payroll
  from public.school_payroll_runs r
  where r.school_id=p_school_id and (
    (r.status in ('approved','paid') and r.period_end between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=r.school_id and j.id=r.accrual_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (r.status='paid' and r.payment_entry_date between period_row.period_start and period_row.period_end
      and not exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=r.school_id and j.id=r.payment_journal_entry_id
          and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
    or (r.status='reversed' and r.reversal_entry_date between period_row.period_start and period_row.period_end
      and (
        not exists(select 1 from public.school_finance_journal_entries j
          where j.school_id=r.school_id and j.id=r.accrual_reversal_journal_entry_id
            and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end)
        or (r.payment_journal_entry_id is not null and not exists(select 1 from public.school_finance_journal_entries j
          where j.school_id=r.school_id and j.id=r.payment_reversal_journal_entry_id
            and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end))
      ))
  );
  if unposted_payroll>0 then
    raise exception 'Resolve payroll runs with missing or out-of-period accounting journals before closing this period';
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

comment on function public.approve_school_payroll_run(uuid,uuid) is
  'Approves payroll and posts gross salary and employer contribution accruals, with net salaries, employee deductions in a clearing account pending classification and employer contributions as liabilities. No statutory tax is calculated.';
comment on function public.mark_school_payroll_run_paid(uuid,uuid,text,uuid,date,boolean) is
  'Records an already completed full net payroll payment and posts settlement against the selected school cash, bank or mobile-money account. It does not initiate a transfer.';


-- Classify payroll cash settlements as operating cash flows while excluding
-- non-cash payroll accrual journals from cash-flow movements.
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
      and (a.account_type in ('income','expense') or a.system_key in ('student_fee_receivables','prepaid_expenses','accounts_payable','accrued_payroll','fees_received_advance','statutory_deductions_payable','net_payroll_payable','employee_deductions_clearing','employer_contributions_payable'))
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
      and (a.account_type in ('liability','equity') and coalesce(a.system_key,'') not in ('accounts_payable','accrued_payroll','fees_received_advance','statutory_deductions_payable','net_payroll_payable','employee_deductions_clearing','employer_contributions_payable'))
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


-- PAYE calculation was explicitly removed from the payroll workflow. The new
-- payroll run function stores zero in the legacy compatibility columns and
-- does not call this obsolete statutory calculator.
drop function if exists private.calculate_malawi_monthly_paye(numeric,date);
