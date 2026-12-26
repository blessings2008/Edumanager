-- Advanced Finance Phase 1: school-scoped accounting foundation.
-- This migration is additive. It does not alter or delete historical fee, invoice,
-- payment, payroll, or subscription records. Posting is exposed only through a
-- permission-checking RPC; posted journal rows are immutable to client roles.

create table public.school_financial_periods (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  name text not null check (length(btrim(name)) between 2 and 100),
  period_start date not null,
  period_end date not null,
  status text not null default 'open' check (status in ('open','closed','locked')),
  created_by uuid references public.users(id) on delete restrict,
  closed_by uuid references public.users(id) on delete restrict,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_financial_period_dates check (period_end >= period_start),
  constraint school_financial_period_close_state check (
    (status = 'open' and closed_by is null and closed_at is null)
    or (status in ('closed','locked') and closed_by is not null and closed_at is not null)
  ),
  constraint school_financial_period_school_id_unique unique (school_id,id),
  constraint school_financial_period_name_unique unique (school_id,name),
  constraint school_financial_period_start_unique unique (school_id,period_start)
);
create index school_financial_period_lookup_idx
  on public.school_financial_periods(school_id,period_start desc);

create table public.school_chart_of_accounts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  parent_account_id uuid,
  account_code text not null check (length(btrim(account_code)) between 3 and 20),
  account_name text not null check (length(btrim(account_name)) between 2 and 120),
  account_type text not null check (account_type in ('asset','liability','equity','income','expense')),
  normal_balance text not null check (normal_balance in ('debit','credit')),
  system_key text,
  allow_posting boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_chart_accounts_school_id_unique unique (school_id,id),
  constraint school_chart_accounts_code_unique unique (school_id,account_code),
  constraint school_chart_accounts_system_key_unique unique (school_id,system_key),
  constraint school_chart_accounts_parent_fk foreign key (school_id,parent_account_id)
    references public.school_chart_of_accounts(school_id,id) on delete restrict,
  constraint school_chart_accounts_normal_type check (
    (account_type in ('asset','expense') and normal_balance='debit')
    or (account_type in ('liability','equity','income') and normal_balance='credit')
  ),
  constraint school_chart_accounts_no_self_parent check (parent_account_id is null or parent_account_id <> id)
);
create index school_chart_of_accounts_type_idx
  on public.school_chart_of_accounts(school_id,account_type,is_active,account_code);

create table public.school_finance_journal_entries (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  financial_period_id uuid not null,
  entry_number text not null,
  entry_date date not null,
  description text not null check (length(btrim(description)) between 3 and 500),
  source_type text not null default 'manual'
    check (source_type in ('manual','fee_payment','fee_adjustment','expense','payroll','bank_transfer','opening_balance','reversal','other')),
  source_id uuid,
  idempotency_key text,
  request_fingerprint text not null,
  status text not null default 'posted' check (status in ('posted','reversed')),
  total_debit numeric(16,2) not null check (total_debit > 0),
  total_credit numeric(16,2) not null check (total_credit > 0),
  created_by uuid not null references public.users(id) on delete restrict,
  posted_by uuid not null references public.users(id) on delete restrict,
  posted_at timestamptz not null default now(),
  reversal_of_id uuid,
  created_at timestamptz not null default now(),
  constraint school_finance_journal_balanced check (total_debit=total_credit),
  constraint school_finance_journal_school_id_unique unique (school_id,id),
  constraint school_finance_journal_number_unique unique (school_id,entry_number),
  constraint school_finance_journal_idempotency_unique unique (school_id,idempotency_key),
  constraint school_finance_journal_period_fk foreign key (school_id,financial_period_id)
    references public.school_financial_periods(school_id,id) on delete restrict,
  constraint school_finance_journal_reversal_fk foreign key (school_id,reversal_of_id)
    references public.school_finance_journal_entries(school_id,id) on delete restrict,
  constraint school_finance_journal_not_self_reversal check (reversal_of_id is null or reversal_of_id <> id)
);
create index school_finance_journal_date_idx
  on public.school_finance_journal_entries(school_id,entry_date desc,entry_number);
create index school_finance_journal_source_idx
  on public.school_finance_journal_entries(school_id,source_type,source_id)
  where source_id is not null;

create table public.school_finance_journal_lines (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  journal_entry_id uuid not null,
  line_number integer not null check (line_number > 0),
  account_id uuid not null,
  description text not null default '',
  debit numeric(16,2) not null default 0 check (debit >= 0),
  credit numeric(16,2) not null default 0 check (credit >= 0),
  created_at timestamptz not null default now(),
  constraint school_finance_journal_line_one_side check (
    (debit > 0 and credit = 0) or (credit > 0 and debit = 0)
  ),
  constraint school_finance_journal_line_school_id_unique unique (school_id,id),
  constraint school_finance_journal_line_number_unique unique (journal_entry_id,line_number),
  constraint school_finance_journal_line_entry_fk foreign key (school_id,journal_entry_id)
    references public.school_finance_journal_entries(school_id,id) on delete restrict,
  constraint school_finance_journal_line_account_fk foreign key (school_id,account_id)
    references public.school_chart_of_accounts(school_id,id) on delete restrict
);
create index school_finance_journal_lines_account_idx
  on public.school_finance_journal_lines(school_id,account_id,journal_entry_id);

alter table public.school_financial_periods enable row level security;
alter table public.school_chart_of_accounts enable row level security;
alter table public.school_finance_journal_entries enable row level security;
alter table public.school_finance_journal_lines enable row level security;

create policy school_financial_periods_read on public.school_financial_periods
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy school_chart_of_accounts_read on public.school_chart_of_accounts
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy school_finance_journal_entries_read on public.school_finance_journal_entries
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy school_finance_journal_lines_read on public.school_finance_journal_lines
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));

revoke all on public.school_financial_periods,public.school_chart_of_accounts,
  public.school_finance_journal_entries,public.school_finance_journal_lines
  from public,anon,authenticated,service_role;
grant select on public.school_financial_periods,public.school_chart_of_accounts,
  public.school_finance_journal_entries,public.school_finance_journal_lines to authenticated;

create or replace function public.seed_school_chart_of_accounts(p_school_id uuid)
returns integer
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
declare
  inserted_count integer;
begin
  if p_school_id is null or not exists(select 1 from public.schools s where s.id=p_school_id) then
    raise exception 'A valid school is required';
  end if;

  insert into public.school_chart_of_accounts(
    school_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting
  ) values
    (p_school_id,'1000','Cash on Hand','asset','debit','cash_on_hand',true),
    (p_school_id,'1010','Bank Accounts','asset','debit','bank_accounts',true),
    (p_school_id,'1020','Mobile Money Clearing','asset','debit','mobile_money_clearing',true),
    (p_school_id,'1100','Student Fee Receivables','asset','debit','student_fee_receivables',true),
    (p_school_id,'1200','Prepaid Expenses','asset','debit','prepaid_expenses',true),
    (p_school_id,'1500','Property and Equipment','asset','debit','property_equipment',true),
    (p_school_id,'2000','Accounts Payable','liability','credit','accounts_payable',true),
    (p_school_id,'2100','Accrued Payroll','liability','credit','accrued_payroll',true),
    (p_school_id,'2200','Fees Received in Advance','liability','credit','fees_received_advance',true),
    (p_school_id,'2300','Statutory Deductions Payable','liability','credit','statutory_deductions_payable',true),
    (p_school_id,'3000','Accumulated School Funds','equity','credit','accumulated_funds',true),
    (p_school_id,'4000','Tuition Fee Income','income','credit','tuition_fee_income',true),
    (p_school_id,'4100','Other Fee Income','income','credit','other_fee_income',true),
    (p_school_id,'4200','Grants and Donations','income','credit','grants_donations',true),
    (p_school_id,'4300','Other Income','income','credit','other_income',true),
    (p_school_id,'5000','Staff Salaries','expense','debit','staff_salaries',true),
    (p_school_id,'5100','Teaching and Learning Materials','expense','debit','teaching_materials',true),
    (p_school_id,'5200','Utilities','expense','debit','utilities',true),
    (p_school_id,'5300','Transport','expense','debit','transport_expense',true),
    (p_school_id,'5400','Repairs and Maintenance','expense','debit','repairs_maintenance',true),
    (p_school_id,'5500','Administration','expense','debit','administration',true),
    (p_school_id,'5600','Bank and Payment Charges','expense','debit','bank_payment_charges',true)
  on conflict (school_id,system_key) do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$function$;

revoke all on function public.seed_school_chart_of_accounts(uuid) from public,anon,authenticated;
grant execute on function public.seed_school_chart_of_accounts(uuid) to service_role;

create or replace function public.seed_school_chart_of_accounts_after_school_insert()
returns trigger
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
begin
  perform public.seed_school_chart_of_accounts(new.id);
  return new;
end;
$function$;

drop trigger if exists schools_seed_chart_of_accounts on public.schools;
create trigger schools_seed_chart_of_accounts
after insert on public.schools
for each row execute function public.seed_school_chart_of_accounts_after_school_insert();

do $migration$
declare
  school_row record;
begin
  for school_row in select id from public.schools loop
    perform public.seed_school_chart_of_accounts(school_row.id);
  end loop;
end;
$migration$;

create or replace function public.create_school_financial_period(
  p_school_id uuid,
  p_name text,
  p_period_start date,
  p_period_end date
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage financial periods';
  end if;
  if length(btrim(coalesce(p_name,''))) not between 2 and 100
    or p_period_start is null or p_period_end is null or p_period_end<p_period_start then
    raise exception 'Enter a valid period name and date range';
  end if;

  -- Serialize period creation for this school before checking for overlap.
  perform 1 from public.schools s where s.id=p_school_id for update;
  if not found then raise exception 'The school was not found'; end if;
  if exists(select 1 from public.school_financial_periods p
    where p.school_id=p_school_id
      and p.period_start<=p_period_end and p.period_end>=p_period_start) then
    raise exception 'Financial periods for a school cannot overlap';
  end if;

  insert into public.school_financial_periods(
    school_id,name,period_start,period_end,status,created_by
  ) values (
    p_school_id,btrim(p_name),p_period_start,p_period_end,'open',actor_user_id
  ) returning id into period_id;

  return jsonb_build_object('id',period_id,'name',btrim(p_name),
    'periodStart',p_period_start,'periodEnd',p_period_end,'status','open');
end;
$function$;

create or replace function public.close_school_financial_period(
  p_school_id uuid,
  p_financial_period_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to close financial periods';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id for update;
  if not found then raise exception 'The financial period was not found'; end if;
  if period_row.status<>'open' then return false; end if;

  update public.school_financial_periods
    set status='closed',closed_by=actor_user_id,closed_at=now(),updated_at=now()
    where id=p_financial_period_id and school_id=p_school_id;
  return true;
end;
$function$;

revoke all on function public.create_school_financial_period(uuid,text,date,date) from public,anon;
revoke all on function public.close_school_financial_period(uuid,uuid) from public,anon;
grant execute on function public.create_school_financial_period(uuid,text,date,date) to authenticated;
grant execute on function public.close_school_financial_period(uuid,uuid) to authenticated;

create or replace function public.post_school_finance_journal(
  p_school_id uuid,
  p_financial_period_id uuid,
  p_entry_date date,
  p_description text,
  p_source_type text,
  p_source_id uuid,
  p_idempotency_key text,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  line_item jsonb;
  line_account_id uuid;
  line_debit numeric(16,2);
  line_credit numeric(16,2);
  line_description text;
  line_count integer := 0;
  debit_total numeric(16,2) := 0;
  credit_total numeric(16,2) := 0;
  entry_id uuid;
  entry_number text;
  existing_entry public.school_finance_journal_entries%rowtype;
  request_fingerprint text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to post school journal entries';
  end if;
  if p_entry_date is null or length(btrim(coalesce(p_description,''))) not between 3 and 500 then
    raise exception 'A valid entry date and description are required';
  end if;
  if p_source_type not in ('manual','fee_payment','fee_adjustment','expense','payroll','bank_transfer','opening_balance','reversal','other') then
    raise exception 'Invalid journal source type';
  end if;
  if p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 8 and 160 then
    raise exception 'A valid idempotency key is required';
  end if;
  if p_lines is null or jsonb_typeof(p_lines)<>'array'
    or jsonb_array_length(p_lines)<2 or jsonb_array_length(p_lines)>100 then
    raise exception 'A journal entry must contain between 2 and 100 lines';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_idempotency_key,0));
  request_fingerprint := md5(jsonb_build_object(
    'periodId',p_financial_period_id,'entryDate',p_entry_date,'description',btrim(p_description),
    'sourceType',p_source_type,'sourceId',p_source_id,'lines',p_lines
  )::text);
  select * into existing_entry from public.school_finance_journal_entries j
    where j.school_id=p_school_id and j.idempotency_key=p_idempotency_key;
  if found then
    if existing_entry.request_fingerprint<>request_fingerprint then
      raise exception 'The idempotency key has already been used for a different journal entry';
    end if;
    return jsonb_build_object('id',existing_entry.id,'entryNumber',existing_entry.entry_number,
      'status',existing_entry.status,'alreadyPosted',true);
  end if;

  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id for update;
  if not found or period_row.status<>'open'
    or p_entry_date < period_row.period_start or p_entry_date > period_row.period_end then
    raise exception 'The entry date must fall within an open financial period';
  end if;

  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(line_item)<>'object'
      or coalesce(line_item->>'accountId','') !~* '^[0-9a-f-]{36}$'
      or coalesce(line_item->>'debit','') !~ '^([0-9]+)([.][0-9]{1,2})?$'
      or coalesce(line_item->>'credit','') !~ '^([0-9]+)([.][0-9]{1,2})?$' then
      raise exception 'A journal line contains invalid account or amount values';
    end if;
    line_account_id := (line_item->>'accountId')::uuid;
    line_debit := (line_item->>'debit')::numeric(16,2);
    line_credit := (line_item->>'credit')::numeric(16,2);
    line_description := left(btrim(coalesce(line_item->>'description','')),200);
    if (line_debit>0 and line_credit>0) or (line_debit=0 and line_credit=0)
      or line_debit<0 or line_credit<0 then
      raise exception 'Each journal line must contain either a debit or a credit';
    end if;
    if not exists(select 1 from public.school_chart_of_accounts a
      where a.id=line_account_id and a.school_id=p_school_id
        and a.is_active and a.allow_posting) then
      raise exception 'A journal line references an inactive or unavailable account';
    end if;
    debit_total := debit_total + line_debit;
    credit_total := credit_total + line_credit;
    line_count := line_count + 1;
  end loop;

  if line_count<2 or debit_total<=0 or debit_total<>credit_total then
    raise exception 'Journal entries must have equal, non-zero debit and credit totals';
  end if;

  entry_id := gen_random_uuid();
  entry_number := 'JRN-' || to_char(p_entry_date,'YYYYMMDD') || '-' || upper(substr(replace(entry_id::text,'-',''),1,8));
  insert into public.school_finance_journal_entries(
    id,school_id,financial_period_id,entry_number,entry_date,description,source_type,source_id,
    idempotency_key,request_fingerprint,status,total_debit,total_credit,created_by,posted_by,posted_at
  ) values (
    entry_id,p_school_id,p_financial_period_id,entry_number,p_entry_date,btrim(p_description),p_source_type,
    p_source_id,p_idempotency_key,request_fingerprint,'posted',debit_total,credit_total,actor_user_id,actor_user_id,now()
  );

  line_count := 0;
  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    line_count := line_count + 1;
    insert into public.school_finance_journal_lines(
      school_id,journal_entry_id,line_number,account_id,description,debit,credit
    ) values (
      p_school_id,entry_id,line_count,(line_item->>'accountId')::uuid,
      left(btrim(coalesce(line_item->>'description','')),200),
      (line_item->>'debit')::numeric(16,2),(line_item->>'credit')::numeric(16,2)
    );
  end loop;

  return jsonb_build_object('id',entry_id,'entryNumber',entry_number,'status','posted',
    'totalDebit',debit_total,'totalCredit',credit_total,'alreadyPosted',false);
end;
$function$;

revoke all on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  from public,anon;
grant execute on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  to authenticated;

create or replace view public.school_finance_trial_balance
with (security_invoker=true) as
select
  a.school_id,
  a.id as account_id,
  a.account_code,
  a.account_name,
  a.account_type,
  a.normal_balance,
  coalesce(sum(case when j.id is not null then l.debit else 0 end),0)::numeric(16,2) as debit_total,
  coalesce(sum(case when j.id is not null then l.credit else 0 end),0)::numeric(16,2) as credit_total,
  (coalesce(sum(case when j.id is not null then l.debit else 0 end),0)-coalesce(sum(case when j.id is not null then l.credit else 0 end),0))::numeric(16,2) as net_debit_balance,
  (coalesce(sum(case when j.id is not null then l.credit else 0 end),0)-coalesce(sum(case when j.id is not null then l.debit else 0 end),0))::numeric(16,2) as net_credit_balance
from public.school_chart_of_accounts a
left join public.school_finance_journal_lines l
  on l.school_id=a.school_id and l.account_id=a.id
left join public.school_finance_journal_entries j
  on j.school_id=l.school_id and j.id=l.journal_entry_id and j.status='posted'
where a.is_active
group by a.school_id,a.id,a.account_code,a.account_name,a.account_type,a.normal_balance;

grant select on public.school_finance_trial_balance to authenticated;
