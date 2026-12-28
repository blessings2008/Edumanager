-- Audited settlement workflow for payroll deductions and employer contributions.
-- These liabilities are school-defined amounts; this does not calculate statutory tax.

create table if not exists public.school_payroll_liability_payments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  liability_type text not null check (liability_type in ('employee_deductions','employer_contributions')),
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null,
  payment_reference text not null check (char_length(btrim(payment_reference)) between 3 and 120),
  payment_account_id uuid not null,
  journal_entry_id uuid,
  recorded_by uuid not null references public.users(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  constraint school_payroll_liability_payment_account_fk
    foreign key (school_id,payment_account_id)
    references public.school_chart_of_accounts(school_id,id) on delete restrict,
  constraint school_payroll_liability_payment_journal_fk
    foreign key (school_id,journal_entry_id)
    references public.school_finance_journal_entries(school_id,id) on delete restrict
);

create unique index if not exists school_payroll_liability_payment_journal_unique
  on public.school_payroll_liability_payments(school_id,journal_entry_id)
  where journal_entry_id is not null;
create unique index if not exists school_payroll_liability_payment_reference_unique
  on public.school_payroll_liability_payments(school_id,payment_reference);
create index if not exists school_payroll_liability_payment_history_idx
  on public.school_payroll_liability_payments(school_id,liability_type,payment_date desc,recorded_at desc);

alter table public.school_payroll_liability_payments enable row level security;
revoke all on public.school_payroll_liability_payments from public,anon,authenticated;

create or replace function public.get_school_payroll_liability_workspace(p_school_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  employee_balance numeric(14,2);
  employer_balance numeric(14,2);
  payment_accounts jsonb;
  payment_history jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read')
    or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Payroll read and finance read permissions are required';
  end if;

  select coalesce(round(sum(l.credit-l.debit),2),0) into employee_balance
  from public.school_chart_of_accounts a
  join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where a.school_id=p_school_id and a.system_key='employee_deductions_clearing' and j.status='posted';

  select coalesce(round(sum(l.credit-l.debit),2),0) into employer_balance
  from public.school_chart_of_accounts a
  join public.school_finance_journal_lines l on l.school_id=a.school_id and l.account_id=a.id
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where a.school_id=p_school_id and a.system_key='employer_contributions_payable' and j.status='posted';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'accountCode',a.account_code,'accountName',a.account_name,'systemKey',a.system_key
  ) order by a.account_code),'[]'::jsonb) into payment_accounts
  from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.is_active and a.allow_posting
    and a.account_type='asset'
    and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing');

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'liabilityType',p.liability_type,'amount',p.amount,
    'paymentDate',p.payment_date,'paymentReference',p.payment_reference,
    'journalEntryId',p.journal_entry_id,'recordedAt',p.recorded_at
  ) order by p.payment_date desc,p.recorded_at desc),'[]'::jsonb)
  into payment_history
  from (
    select * from public.school_payroll_liability_payments
    where school_id=p_school_id order by payment_date desc,recorded_at desc limit 100
  ) p;

  return jsonb_build_object(
    'employeeDeductionsOutstanding',greatest(employee_balance,0),
    'employerContributionsOutstanding',greatest(employer_balance,0),
    'paymentAccounts',payment_accounts,'payments',payment_history
  );
end;
$function$;
revoke all on function public.get_school_payroll_liability_workspace(uuid) from public,anon;
grant execute on function public.get_school_payroll_liability_workspace(uuid) to authenticated;

create or replace function public.record_school_payroll_liability_payment(
  p_school_id uuid,p_liability_type text,p_amount numeric,p_payment_account_id uuid,
  p_payment_date date,p_payment_reference text,p_payment_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_id uuid;
  liability_key text;
  liability_account_id uuid;
  payment_account public.school_chart_of_accounts%rowtype;
  period_row public.school_financial_periods%rowtype;
  outstanding numeric(14,2);
  payment_id uuid;
  journal_result jsonb;
  reference_text text:=nullif(btrim(coalesce(p_payment_reference,'')),'');
begin
  if auth.uid() is null
    or not private.has_school_permission(p_school_id,'staff:payroll:manage')
    or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Payroll management and finance write permissions are required';
  end if;
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_liability_type not in ('employee_deductions','employer_contributions') then
    raise exception 'Select a supported payroll liability';
  end if;
  if p_payment_confirmed is distinct from true then
    raise exception 'Confirm that the liability payment has already been made before recording settlement';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or p_payment_date is null or reference_text is null or length(reference_text) not between 3 and 120
    or p_payment_account_id is null then
    raise exception 'Enter a positive amount, payment date, payment account and reference';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':payroll-liability:'||p_liability_type,0));

  liability_key:=case p_liability_type
    when 'employee_deductions' then 'employee_deductions_clearing'
    else 'employer_contributions_payable' end;

  select a.id into liability_account_id from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.system_key=liability_key
    and a.is_active and a.allow_posting and a.account_type='liability';
  if liability_account_id is null then raise exception 'The selected payroll liability account is missing or inactive'; end if;

  select * into payment_account from public.school_chart_of_accounts a
  where a.school_id=p_school_id and a.id=p_payment_account_id
    and a.is_active and a.allow_posting and a.account_type='asset'
    and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing');
  if not found then raise exception 'Select an active school cash, bank or mobile-money account'; end if;

  select * into period_row from public.school_financial_periods p
  where p.school_id=p_school_id and p.status='open'
    and p_payment_date between p.period_start and p.period_end
  order by p.period_start desc limit 1 for update;
  if not found then raise exception 'An open financial period covering the liability payment date is required'; end if;

  select coalesce(round(sum(l.credit-l.debit),2),0) into outstanding
  from public.school_finance_journal_lines l
  join public.school_finance_journal_entries j on j.school_id=l.school_id and j.id=l.journal_entry_id
  where l.school_id=p_school_id and l.account_id=liability_account_id and j.status='posted';
  if p_amount>outstanding then
    raise exception 'The payment exceeds the outstanding payroll liability balance of %',outstanding;
  end if;

  insert into public.school_payroll_liability_payments(
    school_id,liability_type,amount,payment_date,payment_reference,payment_account_id,recorded_by
  ) values(p_school_id,p_liability_type,p_amount,p_payment_date,reference_text,p_payment_account_id,actor_id)
  returning id into payment_id;

  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_payment_date,
    case p_liability_type
      when 'employee_deductions' then 'Settlement of employee deductions'
      else 'Settlement of employer contributions' end,
    'payroll',payment_id,'payroll-liability-payment:'||payment_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',liability_account_id,'debit',p_amount,'credit',0,
        'description',case p_liability_type when 'employee_deductions' then 'Settle employee deductions liability' else 'Settle employer contributions payable' end),
      jsonb_build_object('accountId',p_payment_account_id,'debit',0,'credit',p_amount,'description','Confirmed payroll liability payment')
    )
  );

  update public.school_payroll_liability_payments
  set journal_entry_id=(journal_result->>'id')::uuid
  where school_id=p_school_id and id=payment_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.liability_payment.recorded',
    'school_payroll_liability_payment',payment_id,
    jsonb_build_object('liability_type',p_liability_type,'amount',p_amount,
      'payment_date',p_payment_date,'payment_reference',reference_text,
      'payment_account_id',p_payment_account_id,'journal_entry_id',journal_result->>'id',
      'payment_confirmed',true));

  return jsonb_build_object('id',payment_id,'liabilityType',p_liability_type,
    'amount',p_amount,'paymentDate',p_payment_date,'journalEntryId',journal_result->>'id');
end;
$function$;
revoke all on function public.record_school_payroll_liability_payment(uuid,text,numeric,uuid,date,text,boolean) from public,anon;
grant execute on function public.record_school_payroll_liability_payment(uuid,text,numeric,uuid,date,text,boolean) to authenticated;
