-- Bank and mobile-money reconciliation foundation.
-- Reconciliation links external statement lines to existing posted ledger lines.
-- It never edits posted journal entries or creates balancing entries automatically.

create table public.school_finance_reconciliations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  account_id uuid not null,
  financial_period_id uuid not null,
  statement_start date not null,
  statement_end date not null,
  currency_code text not null default 'MWK'
    check (currency_code ~ '^[A-Z]{3}$'),
  opening_balance numeric(16,2) not null,
  closing_balance numeric(16,2) not null,
  source_type text not null default 'manual'
    check (source_type in ('manual','csv_import')),
  source_name text,
  status text not null default 'in_progress'
    check (status in ('in_progress','completed','cancelled')),
  created_by uuid not null references public.users(id) on delete restrict,
  completed_by uuid references public.users(id) on delete restrict,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_finance_reconciliation_dates
    check (statement_end >= statement_start),
  constraint school_finance_reconciliation_completion
    check ((status='completed' and completed_by is not null and completed_at is not null)
      or (status<>'completed' and completed_by is null and completed_at is null)),
  constraint school_finance_reconciliation_school_id_unique unique (school_id,id),
  constraint school_finance_reconciliation_account_fk
    foreign key (school_id,account_id)
    references public.school_chart_of_accounts(school_id,id) on delete restrict,
  constraint school_finance_reconciliation_period_fk
    foreign key (school_id,financial_period_id)
    references public.school_financial_periods(school_id,id) on delete restrict
);

create index school_finance_reconciliations_lookup_idx
  on public.school_finance_reconciliations(school_id,account_id,statement_end desc);

create unique index school_finance_reconciliations_active_range_unique
  on public.school_finance_reconciliations(school_id,account_id,statement_start,statement_end)
  where status='in_progress';

create table public.school_finance_reconciliation_lines (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  reconciliation_id uuid not null,
  line_number integer not null check (line_number > 0),
  transaction_date date not null,
  description text not null check (length(btrim(description)) between 1 and 500),
  external_reference text,
  signed_amount numeric(16,2) not null check (signed_amount <> 0),
  fingerprint text not null,
  matched_journal_line_id uuid,
  matched_at timestamptz,
  matched_by uuid references public.users(id) on delete restrict,
  ignored_at timestamptz,
  ignored_by uuid references public.users(id) on delete restrict,
  ignored_reason text,
  created_at timestamptz not null default now(),
  constraint school_finance_reconciliation_line_school_id_unique unique (school_id,id),
  constraint school_finance_reconciliation_line_number_unique unique (reconciliation_id,line_number),
  constraint school_finance_reconciliation_line_fingerprint_unique unique (reconciliation_id,fingerprint),
  constraint school_finance_reconciliation_line_parent_fk
    foreign key (school_id,reconciliation_id)
    references public.school_finance_reconciliations(school_id,id) on delete restrict,
  constraint school_finance_reconciliation_line_match_fk
    foreign key (school_id,matched_journal_line_id)
    references public.school_finance_journal_lines(school_id,id) on delete restrict,
  constraint school_finance_reconciliation_line_resolution
    check (
      (matched_journal_line_id is null and matched_at is null and matched_by is null)
      or (matched_journal_line_id is not null and matched_at is not null and matched_by is not null)
    ),
  constraint school_finance_reconciliation_line_ignore
    check (
      (ignored_at is null and ignored_by is null and ignored_reason is null)
      or (ignored_at is not null and ignored_by is not null
        and length(btrim(coalesce(ignored_reason,''))) between 3 and 400
        and matched_journal_line_id is null)
    )
);

create unique index school_finance_reconciliation_one_statement_match
  on public.school_finance_reconciliation_lines(matched_journal_line_id)
  where matched_journal_line_id is not null;

create index school_finance_reconciliation_lines_session_idx
  on public.school_finance_reconciliation_lines(school_id,reconciliation_id,transaction_date,line_number);

alter table public.school_finance_reconciliations enable row level security;
alter table public.school_finance_reconciliation_lines enable row level security;

create policy school_finance_reconciliations_read
  on public.school_finance_reconciliations for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
create policy school_finance_reconciliation_lines_read
  on public.school_finance_reconciliation_lines for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));

revoke all on public.school_finance_reconciliations,public.school_finance_reconciliation_lines
  from public,anon,authenticated,service_role;
grant select on public.school_finance_reconciliations,public.school_finance_reconciliation_lines
  to authenticated;

create or replace function public.create_school_finance_reconciliation(
  p_school_id uuid,
  p_account_id uuid,
  p_financial_period_id uuid,
  p_statement_start date,
  p_statement_end date,
  p_opening_balance numeric,
  p_closing_balance numeric,
  p_currency_code text default 'MWK',
  p_source_type text default 'manual',
  p_source_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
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
  if p_statement_start is null or p_statement_end is null
    or p_statement_end<p_statement_start
    or p_opening_balance is null or p_closing_balance is null
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then
    raise exception 'Choose an active cash, bank or mobile-money ledger account';
  end if;
  if exists (
    select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start
  ) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
    for share;
  if not found then
    raise exception 'The statement date range must fit inside the selected financial period';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values (
    p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id
  ) returning id into reconciliation_id;

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

create or replace function public.add_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_transaction_date date,
  p_description text,
  p_signed_amount numeric,
  p_external_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  next_line_number integer;
  line_fingerprint text;
  line_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to add statement lines';
  end if;
  if p_transaction_date is null
    or length(btrim(coalesce(p_description,''))) not between 1 and 500
    or p_signed_amount is null or p_signed_amount=0
    or abs(p_signed_amount)>=100000000000000 then
    raise exception 'Enter a valid transaction date, description and non-zero amount';
  end if;
  if length(btrim(coalesce(p_external_reference,'')))>160 then
    raise exception 'The external reference is too long';
  end if;

  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for statement lines';
  end if;
  if p_transaction_date<reconciliation_row.statement_start
    or p_transaction_date>reconciliation_row.statement_end then
    raise exception 'The transaction date is outside the statement range';
  end if;

  line_fingerprint := md5(jsonb_build_object(
    'date',p_transaction_date,
    'description',btrim(p_description),
    'amount',round(p_signed_amount,2),
    'reference',nullif(btrim(coalesce(p_external_reference,'')),''),
    'lineNumber',case when nullif(btrim(coalesce(p_external_reference,'')),'') is null
      then next_line_number else null end
  )::text);
  select coalesce(max(l.line_number),0)+1 into next_line_number
    from public.school_finance_reconciliation_lines l
    where l.reconciliation_id=p_reconciliation_id;
  insert into public.school_finance_reconciliation_lines(
    school_id,reconciliation_id,line_number,transaction_date,description,
    external_reference,signed_amount,fingerprint
  ) values (
    p_school_id,p_reconciliation_id,next_line_number,p_transaction_date,btrim(p_description),
    nullif(btrim(coalesce(p_external_reference,'')),''),round(p_signed_amount,2),line_fingerprint
  ) returning id into line_id;

  return jsonb_build_object('id',line_id,'lineNumber',next_line_number);
end;
$function$;

create or replace function public.match_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_journal_line_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  statement_row public.school_finance_reconciliation_lines%rowtype;
  ledger_row record;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to match statement lines';
  end if;

  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for matching';
  end if;
  select * into statement_row from public.school_finance_reconciliation_lines l
    where l.id=p_line_id and l.school_id=p_school_id
      and l.reconciliation_id=p_reconciliation_id
    for update;
  if not found then raise exception 'The statement line was not found'; end if;
  if statement_row.matched_journal_line_id is not null or statement_row.ignored_at is not null then
    raise exception 'The statement line is already resolved';
  end if;

  select jl.id,jl.account_id,jl.debit,jl.credit,j.entry_date,j.status
    into ledger_row
    from public.school_finance_journal_lines jl
    join public.school_finance_journal_entries j
      on j.id=jl.journal_entry_id and j.school_id=jl.school_id
    where jl.id=p_journal_line_id and jl.school_id=p_school_id
      and jl.account_id=reconciliation_row.account_id
      and j.status='posted'
      and j.entry_date between reconciliation_row.statement_start and reconciliation_row.statement_end
    for update of jl,j;
  if not found then
    raise exception 'Choose a posted ledger line for this account within the statement dates';
  end if;
  if round(ledger_row.debit-ledger_row.credit,2)<>statement_row.signed_amount then
    raise exception 'The statement amount does not equal the selected ledger movement';
  end if;

  update public.school_finance_reconciliation_lines
    set matched_journal_line_id=p_journal_line_id,matched_at=now(),matched_by=actor_user_id
    where id=p_line_id and school_id=p_school_id;

  return jsonb_build_object('lineId',p_line_id,'journalLineId',p_journal_line_id,'matched',true);
end;
$function$;

create table public.school_finance_reconciliation_events (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  reconciliation_id uuid not null,
  line_id uuid,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  event_type text not null check (event_type in ('unmatched','ignored','unignored','completed','cancelled')),
  reason text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint school_finance_reconciliation_event_parent_fk
    foreign key (school_id,reconciliation_id)
    references public.school_finance_reconciliations(school_id,id) on delete restrict,
  constraint school_finance_reconciliation_event_line_fk
    foreign key (school_id,line_id)
    references public.school_finance_reconciliation_lines(school_id,id) on delete restrict
);

alter table public.school_finance_reconciliation_events enable row level security;
create policy school_finance_reconciliation_events_read
  on public.school_finance_reconciliation_events for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_finance_reconciliation_events from public,anon,authenticated,service_role;
grant select on public.school_finance_reconciliation_events to authenticated;

create or replace function public.unmatch_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  previous_journal_line_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to change reconciliation matches';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A reason of 3 to 400 characters is required';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for changes';
  end if;
  select matched_journal_line_id into previous_journal_line_id
    from public.school_finance_reconciliation_lines
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id
    for update;
  if not found or previous_journal_line_id is null then
    raise exception 'The statement line has no active match';
  end if;
  update public.school_finance_reconciliation_lines
    set matched_journal_line_id=null,matched_at=null,matched_by=null
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id;
  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,line_id,actor_user_id,event_type,reason,details
  ) values (p_school_id,p_reconciliation_id,p_line_id,actor_user_id,'unmatched',
    btrim(p_reason),jsonb_build_object('previousJournalLineId',previous_journal_line_id));
  return true;
end;
$function$;


create or replace function public.ignore_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to resolve statement lines';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A reason of 3 to 400 characters is required';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for changes';
  end if;
  update public.school_finance_reconciliation_lines
    set ignored_at=now(),ignored_by=actor_user_id,ignored_reason=btrim(p_reason)
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id
      and matched_journal_line_id is null and ignored_at is null;
  if not found then raise exception 'The statement line is already resolved or was not found'; end if;
  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,line_id,actor_user_id,event_type,reason
  ) values (p_school_id,p_reconciliation_id,p_line_id,actor_user_id,'ignored',btrim(p_reason));
  return true;
end;
$function$;

create or replace function public.complete_school_finance_reconciliation(
  p_school_id uuid,
  p_reconciliation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  line_count integer;
  unresolved_count integer;
  calculated_closing numeric(16,2);
  ledger_balance numeric(16,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to complete reconciliations';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id for update;
  if not found then raise exception 'The reconciliation was not found'; end if;
  if reconciliation_row.status='completed' then
    return jsonb_build_object('id',p_reconciliation_id,'status','completed','alreadyCompleted',true);
  end if;
  if reconciliation_row.status<>'in_progress' then
    raise exception 'Only an open reconciliation can be completed';
  end if;

  select count(*),count(*) filter (
    where l.matched_journal_line_id is null and l.ignored_at is null
  ),coalesce(sum(l.signed_amount),0)
  into line_count,unresolved_count,calculated_closing
  from public.school_finance_reconciliation_lines l
  where l.school_id=p_school_id and l.reconciliation_id=p_reconciliation_id;

  if unresolved_count>0 then
    raise exception 'Resolve every statement line by matching it or recording a reason to ignore it';
  end if;
  calculated_closing := reconciliation_row.opening_balance + calculated_closing;
  if round(calculated_closing,2)<>round(reconciliation_row.closing_balance,2) then
    raise exception 'Statement lines do not reconcile to the supplied closing balance';
  end if;

  select coalesce(sum(jl.debit-jl.credit),0) into ledger_balance
  from public.school_finance_journal_lines jl
  join public.school_finance_journal_entries j
    on j.id=jl.journal_entry_id and j.school_id=jl.school_id
  where jl.school_id=p_school_id
    and jl.account_id=reconciliation_row.account_id
    and j.status='posted' and j.entry_date<=reconciliation_row.statement_end;

  update public.school_finance_reconciliations
    set status='completed',completed_by=actor_user_id,completed_at=now(),updated_at=now()
    where id=p_reconciliation_id and school_id=p_school_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values (p_school_id,p_reconciliation_id,actor_user_id,'completed',
    jsonb_build_object('statementLineCount',line_count,
      'statementClosingBalance',reconciliation_row.closing_balance,
      'ledgerClosingBalance',ledger_balance,
      'ledgerMinusStatement',round(ledger_balance-reconciliation_row.closing_balance,2)));

  return jsonb_build_object('id',p_reconciliation_id,'status','completed',
    'statementClosingBalance',reconciliation_row.closing_balance,
    'ledgerClosingBalance',ledger_balance,
    'ledgerMinusStatement',round(ledger_balance-reconciliation_row.closing_balance,2),
    'unresolvedStatementLines',unresolved_count);
end;
$function$;

revoke all on function public.create_school_finance_reconciliation(uuid,uuid,uuid,date,date,numeric,numeric,text,text,text) from public,anon;
revoke all on function public.add_school_finance_reconciliation_line(uuid,uuid,date,text,numeric,text) from public,anon;
revoke all on function public.match_school_finance_reconciliation_line(uuid,uuid,uuid,uuid) from public,anon;
revoke all on function public.unmatch_school_finance_reconciliation_line(uuid,uuid,uuid,text) from public,anon;
revoke all on function public.ignore_school_finance_reconciliation_line(uuid,uuid,uuid,text) from public,anon;
revoke all on function public.complete_school_finance_reconciliation(uuid,uuid) from public,anon;
grant execute on function public.create_school_finance_reconciliation(uuid,uuid,uuid,date,date,numeric,numeric,text,text,text) to authenticated;
grant execute on function public.add_school_finance_reconciliation_line(uuid,uuid,date,text,numeric,text) to authenticated;
grant execute on function public.match_school_finance_reconciliation_line(uuid,uuid,uuid,uuid) to authenticated;
grant execute on function public.unmatch_school_finance_reconciliation_line(uuid,uuid,uuid,text) to authenticated;
grant execute on function public.ignore_school_finance_reconciliation_line(uuid,uuid,uuid,text) to authenticated;
grant execute on function public.complete_school_finance_reconciliation(uuid,uuid) to authenticated;

    or coalesce(p_source_type,'') not in ('manual','csv_import')
    or length(btrim(coalesce(p_source_name,'')))>160 then
    raise exception 'Enter valid statement dates, balances, currency and source details';
  end if;

  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_account_id and a.school_id=p_school_id
      and a.account_type='asset' and a.is_active and a.allow_posting
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
    for update;
  if not found then
    raise exception 'Choose an active cash, bank or mobile-money ledger account';
  end if;
  if exists (
    select 1 from public.school_finance_reconciliations r
    where r.school_id=p_school_id and r.account_id=p_account_id
      and r.status='in_progress'
      and r.statement_start<=p_statement_end and r.statement_end>=p_statement_start
  ) then
    raise exception 'An open reconciliation already overlaps this account and statement date range';
  end if;

  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id
      and p.period_start<=p_statement_start and p.period_end>=p_statement_end
    for share;
  if not found then
    raise exception 'The statement date range must fit inside the selected financial period';
  end if;

  insert into public.school_finance_reconciliations(
    school_id,account_id,financial_period_id,statement_start,statement_end,
    opening_balance,closing_balance,currency_code,source_type,source_name,created_by
  ) values (
    p_school_id,p_account_id,p_financial_period_id,p_statement_start,p_statement_end,
    p_opening_balance,p_closing_balance,p_currency_code,p_source_type,
    nullif(btrim(coalesce(p_source_name,'')),''),actor_user_id
  ) returning id into reconciliation_id;

  return jsonb_build_object('id',reconciliation_id,'status','in_progress');
end;
$function$;

create or replace function public.add_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_transaction_date date,
  p_description text,
  p_signed_amount numeric,
  p_external_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  next_line_number integer;
  line_fingerprint text;
  line_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to add statement lines';
  end if;
  if p_transaction_date is null
    or length(btrim(coalesce(p_description,''))) not between 1 and 500
    or p_signed_amount is null or p_signed_amount=0
    or abs(p_signed_amount)>=100000000000000 then
    raise exception 'Enter a valid transaction date, description and non-zero amount';
  end if;
  if length(btrim(coalesce(p_external_reference,'')))>160 then
    raise exception 'The external reference is too long';
  end if;

  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for statement lines';
  end if;
  if p_transaction_date<reconciliation_row.statement_start
    or p_transaction_date>reconciliation_row.statement_end then
    raise exception 'The transaction date is outside the statement range';
  end if;

  line_fingerprint := md5(jsonb_build_object(
    'date',p_transaction_date,
    'description',btrim(p_description),
    'amount',round(p_signed_amount,2),
    'reference',nullif(btrim(coalesce(p_external_reference,'')),''),
    'lineNumber',case when nullif(btrim(coalesce(p_external_reference,'')),'') is null
      then next_line_number else null end
  )::text);
  select coalesce(max(l.line_number),0)+1 into next_line_number
    from public.school_finance_reconciliation_lines l
    where l.reconciliation_id=p_reconciliation_id;
  insert into public.school_finance_reconciliation_lines(
    school_id,reconciliation_id,line_number,transaction_date,description,
    external_reference,signed_amount,fingerprint
  ) values (
    p_school_id,p_reconciliation_id,next_line_number,p_transaction_date,btrim(p_description),
    nullif(btrim(coalesce(p_external_reference,'')),''),round(p_signed_amount,2),line_fingerprint
  ) returning id into line_id;

  return jsonb_build_object('id',line_id,'lineNumber',next_line_number);
end;
$function$;

create or replace function public.match_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_journal_line_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  statement_row public.school_finance_reconciliation_lines%rowtype;
  ledger_row record;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to match statement lines';
  end if;

  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for matching';
  end if;
  select * into statement_row from public.school_finance_reconciliation_lines l
    where l.id=p_line_id and l.school_id=p_school_id
      and l.reconciliation_id=p_reconciliation_id
    for update;
  if not found then raise exception 'The statement line was not found'; end if;
  if statement_row.matched_journal_line_id is not null or statement_row.ignored_at is not null then
    raise exception 'The statement line is already resolved';
  end if;

  select jl.id,jl.account_id,jl.debit,jl.credit,j.entry_date,j.status
    into ledger_row
    from public.school_finance_journal_lines jl
    join public.school_finance_journal_entries j
      on j.id=jl.journal_entry_id and j.school_id=jl.school_id
    where jl.id=p_journal_line_id and jl.school_id=p_school_id
      and jl.account_id=reconciliation_row.account_id
      and j.status='posted'
      and j.entry_date between reconciliation_row.statement_start and reconciliation_row.statement_end
    for update of jl,j;
  if not found then
    raise exception 'Choose a posted ledger line for this account within the statement dates';
  end if;
  if round(ledger_row.debit-ledger_row.credit,2)<>statement_row.signed_amount then
    raise exception 'The statement amount does not equal the selected ledger movement';
  end if;

  update public.school_finance_reconciliation_lines
    set matched_journal_line_id=p_journal_line_id,matched_at=now(),matched_by=actor_user_id
    where id=p_line_id and school_id=p_school_id;

  return jsonb_build_object('lineId',p_line_id,'journalLineId',p_journal_line_id,'matched',true);
end;
$function$;

create table public.school_finance_reconciliation_events (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  reconciliation_id uuid not null,
  line_id uuid,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  event_type text not null check (event_type in ('unmatched','ignored','unignored','completed','cancelled')),
  reason text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint school_finance_reconciliation_event_parent_fk
    foreign key (school_id,reconciliation_id)
    references public.school_finance_reconciliations(school_id,id) on delete restrict,
  constraint school_finance_reconciliation_event_line_fk
    foreign key (school_id,line_id)
    references public.school_finance_reconciliation_lines(school_id,id) on delete restrict
);

alter table public.school_finance_reconciliation_events enable row level security;
create policy school_finance_reconciliation_events_read
  on public.school_finance_reconciliation_events for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_finance_reconciliation_events from public,anon,authenticated,service_role;
grant select on public.school_finance_reconciliation_events to authenticated;

create or replace function public.unmatch_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  previous_journal_line_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to change reconciliation matches';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A reason of 3 to 400 characters is required';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for changes';
  end if;
  select matched_journal_line_id into previous_journal_line_id
    from public.school_finance_reconciliation_lines
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id
    for update;
  if not found or previous_journal_line_id is null then
    raise exception 'The statement line has no active match';
  end if;
  update public.school_finance_reconciliation_lines
    set matched_journal_line_id=null,matched_at=null,matched_by=null
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id;
  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,line_id,actor_user_id,event_type,reason,details
  ) values (p_school_id,p_reconciliation_id,p_line_id,actor_user_id,'unmatched',
    btrim(p_reason),jsonb_build_object('previousJournalLineId',previous_journal_line_id));
  return true;
end;
$function$;


create or replace function public.ignore_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to resolve statement lines';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A reason of 3 to 400 characters is required';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for changes';
  end if;
  update public.school_finance_reconciliation_lines
    set ignored_at=now(),ignored_by=actor_user_id,ignored_reason=btrim(p_reason)
    where id=p_line_id and school_id=p_school_id
      and reconciliation_id=p_reconciliation_id
      and matched_journal_line_id is null and ignored_at is null;
  if not found then raise exception 'The statement line is already resolved or was not found'; end if;
  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,line_id,actor_user_id,event_type,reason
  ) values (p_school_id,p_reconciliation_id,p_line_id,actor_user_id,'ignored',btrim(p_reason));
  return true;
end;
$function$;

create or replace function public.complete_school_finance_reconciliation(
  p_school_id uuid,
  p_reconciliation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  line_count integer;
  unresolved_count integer;
  calculated_closing numeric(16,2);
  ledger_balance numeric(16,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to complete reconciliations';
  end if;
  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id for update;
  if not found then raise exception 'The reconciliation was not found'; end if;
  if reconciliation_row.status='completed' then
    return jsonb_build_object('id',p_reconciliation_id,'status','completed','alreadyCompleted',true);
  end if;
  if reconciliation_row.status<>'in_progress' then
    raise exception 'Only an open reconciliation can be completed';
  end if;

  select count(*),count(*) filter (
    where l.matched_journal_line_id is null and l.ignored_at is null
  ),coalesce(sum(l.signed_amount),0)
  into line_count,unresolved_count,calculated_closing
  from public.school_finance_reconciliation_lines l
  where l.school_id=p_school_id and l.reconciliation_id=p_reconciliation_id;

  if unresolved_count>0 then
    raise exception 'Resolve every statement line by matching it or recording a reason to ignore it';
  end if;
  calculated_closing := reconciliation_row.opening_balance + calculated_closing;
  if round(calculated_closing,2)<>round(reconciliation_row.closing_balance,2) then
    raise exception 'Statement lines do not reconcile to the supplied closing balance';
  end if;

  select coalesce(sum(jl.debit-jl.credit),0) into ledger_balance
  from public.school_finance_journal_lines jl
  join public.school_finance_journal_entries j
    on j.id=jl.journal_entry_id and j.school_id=jl.school_id
  where jl.school_id=p_school_id
    and jl.account_id=reconciliation_row.account_id
    and j.status='posted' and j.entry_date<=reconciliation_row.statement_end;

  update public.school_finance_reconciliations
    set status='completed',completed_by=actor_user_id,completed_at=now(),updated_at=now()
    where id=p_reconciliation_id and school_id=p_school_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,details
  ) values (p_school_id,p_reconciliation_id,actor_user_id,'completed',
    jsonb_build_object('statementLineCount',line_count,
      'statementClosingBalance',reconciliation_row.closing_balance,
      'ledgerClosingBalance',ledger_balance,
      'ledgerMinusStatement',round(ledger_balance-reconciliation_row.closing_balance,2)));

  return jsonb_build_object('id',p_reconciliation_id,'status','completed',
    'statementClosingBalance',reconciliation_row.closing_balance,
    'ledgerClosingBalance',ledger_balance,
    'ledgerMinusStatement',round(ledger_balance-reconciliation_row.closing_balance,2),
    'unresolvedStatementLines',unresolved_count);
end;
$function$;

revoke all on function public.create_school_finance_reconciliation(uuid,uuid,uuid,date,date,numeric,numeric,text,text,text) from public,anon;
revoke all on function public.add_school_finance_reconciliation_line(uuid,uuid,date,text,numeric,text) from public,anon;
revoke all on function public.match_school_finance_reconciliation_line(uuid,uuid,uuid,uuid) from public,anon;
revoke all on function public.unmatch_school_finance_reconciliation_line(uuid,uuid,uuid,text) from public,anon;
revoke all on function public.ignore_school_finance_reconciliation_line(uuid,uuid,uuid,text) from public,anon;
revoke all on function public.complete_school_finance_reconciliation(uuid,uuid) from public,anon;
grant execute on function public.create_school_finance_reconciliation(uuid,uuid,uuid,date,date,numeric,numeric,text,text,text) to authenticated;
grant execute on function public.add_school_finance_reconciliation_line(uuid,uuid,date,text,numeric,text) to authenticated;
grant execute on function public.match_school_finance_reconciliation_line(uuid,uuid,uuid,uuid) to authenticated;
grant execute on function public.unmatch_school_finance_reconciliation_line(uuid,uuid,uuid,text) to authenticated;
grant execute on function public.ignore_school_finance_reconciliation_line(uuid,uuid,uuid,text) to authenticated;
grant execute on function public.complete_school_finance_reconciliation(uuid,uuid) to authenticated;
