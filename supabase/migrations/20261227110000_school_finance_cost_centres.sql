-- Cost centres connect budgets to the source transactions that consume them.
create table public.school_finance_cost_centres (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  cost_centre_code text not null check (cost_centre_code ~ '^[A-Z0-9_-]{2,24}$'),
  cost_centre_name text not null check (length(btrim(cost_centre_name)) between 2 and 120),
  description text not null default '' check (length(description)<=500),
  is_active boolean not null default true,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(school_id,id), unique(school_id,cost_centre_code), unique(school_id,cost_centre_name)
);
alter table public.school_finance_journal_lines add column cost_centre_id uuid;
alter table public.school_finance_expenses add column cost_centre_id uuid;
alter table public.school_finance_budget_lines add column cost_centre_id uuid;
alter table public.school_finance_journal_lines add constraint school_finance_journal_line_cost_centre_fk
  foreign key(school_id,cost_centre_id) references public.school_finance_cost_centres(school_id,id) on delete restrict;
alter table public.school_finance_expenses add constraint school_finance_expense_cost_centre_fk
  foreign key(school_id,cost_centre_id) references public.school_finance_cost_centres(school_id,id) on delete restrict;
alter table public.school_finance_budget_lines add constraint school_finance_budget_line_cost_centre_fk
  foreign key(school_id,cost_centre_id) references public.school_finance_cost_centres(school_id,id) on delete restrict;
create index school_finance_journal_lines_cost_centre_idx on public.school_finance_journal_lines(school_id,cost_centre_id,account_id);
create index school_finance_expenses_cost_centre_idx on public.school_finance_expenses(school_id,cost_centre_id,expense_date desc);
drop index if exists public.school_finance_budget_one_line_per_account_idx;
create unique index school_finance_budget_line_account_cost_centre_unique on public.school_finance_budget_lines(school_id,budget_id,account_id,cost_centre_id);
create index school_finance_budget_lines_cost_centre_idx on public.school_finance_budget_lines(school_id,cost_centre_id,account_id);

alter table public.school_finance_cost_centres enable row level security;
create policy school_finance_cost_centres_read on public.school_finance_cost_centres
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_finance_cost_centres from public,anon,authenticated;
grant select on public.school_finance_cost_centres to authenticated;

-- Keep pre-existing expenses visible without inventing a department assignment.
insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,created_by)
select distinct on (e.school_id) e.school_id,'LEGACY-GEN','Unassigned (legacy)',
  coalesce(e.requested_by,e.reviewed_by,e.paid_by)
from public.school_finance_expenses e
where e.cost_centre_id is null and coalesce(e.requested_by,e.reviewed_by,e.paid_by) is not null
order by e.school_id,e.created_at
on conflict do nothing;
update public.school_finance_expenses e set cost_centre_id=cc.id
from public.school_finance_cost_centres cc
where cc.school_id=e.school_id and cc.cost_centre_code='LEGACY-GEN' and e.cost_centre_id is null;
update public.school_finance_journal_lines jl set cost_centre_id=e.cost_centre_id
from public.school_finance_expenses e
where jl.school_id=e.school_id and jl.journal_entry_id=e.journal_entry_id
  and jl.account_id=e.expense_account_id and jl.debit=e.amount and jl.credit=0
  and e.cost_centre_id is not null and jl.cost_centre_id is null;

-- Preserve existing budget department labels as named cost centres.
insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,created_by)
select distinct bl.school_id,'LEGACY-'||upper(substr(md5(bl.department),1,8)),bl.department,
  (select b.created_by from public.school_finance_budgets b
    join public.school_finance_budget_lines x on x.school_id=b.school_id and x.budget_id=b.id
    where x.school_id=bl.school_id and x.department=bl.department limit 1)
from public.school_finance_budget_lines bl
where not exists(select 1 from public.school_finance_cost_centres cc where cc.school_id=bl.school_id and cc.cost_centre_name=bl.department)
on conflict do nothing;
update public.school_finance_budget_lines bl set cost_centre_id=cc.id
from public.school_finance_cost_centres cc
where cc.school_id=bl.school_id and cc.cost_centre_name=bl.department and bl.cost_centre_id is null;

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
  line_cost_centre_id uuid;
  cost_centre_row public.school_finance_cost_centres%rowtype;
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
      or coalesce(line_item->>'accountId','') !~* '^[0-9a-f-]{36}
 p_school_id uuid,p_cost_centre_code text,p_cost_centre_name text,p_description text default ''
) returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor uuid:=auth.uid(); created public.school_finance_cost_centres%rowtype;
begin
 if actor is null or not private.has_school_permission(p_school_id,'finance:write') then raise exception 'Finance write permission required'; end if;
 if coalesce(p_cost_centre_code,'') !~ '^[A-Za-z0-9_-]{2,24}$'
   or length(btrim(coalesce(p_cost_centre_name,''))) not between 2 and 120
   or length(coalesce(p_description,''))>500 then raise exception 'Provide a valid cost centre code and name'; end if;
 insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,description,created_by)
 values(p_school_id,upper(btrim(p_cost_centre_code)),btrim(p_cost_centre_name),btrim(coalesce(p_description,'')),
   (select u.id from public.users u where u.auth_user_id=actor and u.status='active'))
 returning * into created;
 return jsonb_build_object('id',created.id,'code',created.cost_centre_code,'name',created.cost_centre_name,'active',created.is_active);
end;
$function$;
revoke all on function public.create_school_finance_cost_centre(uuid,text,text,text) from public,anon;
grant execute on function public.create_school_finance_cost_centre(uuid,text,text,text) to authenticated;

drop function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);
create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,p_notes text default null,p_cost_centre_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  supplier_row public.school_finance_suppliers%rowtype; expense_id uuid; expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$' then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;
  perform 1 from public.schools s where s.id=p_school_id for update;
  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;
revoke all on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) from public,anon;
grant execute on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) to authenticated;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'costCentreId',expense_row.cost_centre_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_journal_lines set cost_centre_id=expense_row.cost_centre_id
    where school_id=p_school_id and journal_entry_id=(journal_result->>'id')::uuid
      and account_id=expense_row.expense_account_id and debit=expense_row.amount and credit=0;
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;
revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;

create or replace function public.create_school_finance_budget(
  p_school_id uuid,p_financial_period_id uuid,p_budget_name text,p_lines jsonb
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor uuid;
  period_row public.school_financial_periods%rowtype;
  budget_id uuid;
  line jsonb;
  account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  line_count integer:=0;
  total_budget numeric(16,2):=0;
begin
  select u.id into actor from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_budget_name,''))) not between 2 and 120
    or jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Provide a budget name and 1 to 100 budget lines';
  end if;
  select * into period_row from public.school_financial_periods
   where school_id=p_school_id and id=p_financial_period_id;
  if not found then raise exception 'Financial period not found'; end if;
  if period_row.status<>'open' then raise exception 'Budgets can only be created for open financial periods'; end if;
  insert into public.school_finance_budgets(school_id,financial_period_id,budget_name,created_by)
  values(p_school_id,p_financial_period_id,btrim(p_budget_name),actor)
  returning id into budget_id;
  for line in select value from jsonb_array_elements(p_lines) loop
    if not (line ? 'accountId') or not (line ? 'amount') or not (line ? 'costCentreId')
      or nullif(line->>'department','') is null
      or length(line->>'department')>100
      or (line->>'amount') !~ '^[0-9]+(\.[0-9]{1,2})?$'
      or (line->>'amount')::numeric<=0 then
      raise exception 'Each budget line needs an account, department and positive amount';
    end if;
    select * into account_row from public.school_chart_of_accounts
      where school_id=p_school_id and id=(line->>'accountId')::uuid
        and account_type='expense' and is_active and allow_posting;
    if not found then raise exception 'Budget lines must use active posting expense accounts'; end if;
    select * into cost_centre_row from public.school_finance_cost_centres
      where school_id=p_school_id and id=(line->>'costCentreId')::uuid and is_active;
    if not found then raise exception 'Choose an active cost centre for every budget allocation'; end if;
    insert into public.school_finance_budget_lines(school_id,budget_id,account_id,cost_centre_id,department,budgeted_amount,notes)
    values(p_school_id,budget_id,account_row.id,cost_centre_row.id,cost_centre_row.cost_centre_name,(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;

create or replace function public.get_school_finance_budget_workspace(p_school_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select jsonb_build_object(
    'budgets',coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'name',b.budget_name,'periodId',b.financial_period_id,
      'periodName',p.name,'periodStart',p.period_start,'periodEnd',p.period_end,
      'status',b.status,'createdAt',b.created_at,
      'lines',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',bl.id,'accountId',a.id,'accountCode',a.account_code,'accountName',a.account_name,
          'costCentreId',cc.id,'costCentreCode',cc.cost_centre_code,'costCentreName',cc.cost_centre_name,'department',bl.department,'budgeted',bl.budgeted_amount,'actual',coalesce(actual.amount,0),
          'variance',bl.budgeted_amount-coalesce(actual.amount,0),
          'utilizationPercent',case when bl.budgeted_amount=0 then 0
            else round(coalesce(actual.amount,0)/bl.budgeted_amount*100,2) end,'notes',bl.notes
        ) order by bl.department,a.account_code)
        from public.school_finance_budget_lines bl
        join public.school_chart_of_accounts a on a.school_id=bl.school_id and a.id=bl.account_id
        join public.school_finance_cost_centres cc on cc.school_id=bl.school_id and cc.id=bl.cost_centre_id
        left join lateral (
          select round(sum(jl.debit-jl.credit),2) amount
          from public.school_finance_journal_lines jl
          join public.school_finance_journal_entries je
            on je.school_id=jl.school_id and je.id=jl.journal_entry_id
          where jl.school_id=bl.school_id and jl.account_id=bl.account_id and jl.cost_centre_id=bl.cost_centre_id
            and je.status='posted' and je.entry_date between p.period_start and p.period_end
        ) actual on true
        where bl.school_id=b.school_id and bl.budget_id=b.id
      ),'[]'::jsonb)
    ) order by p.period_start desc,b.created_at desc),'[]'::jsonb)
  ) into result
  from public.school_finance_budgets b
  join public.school_financial_periods p on p.school_id=b.school_id and p.id=b.financial_period_id
  where b.school_id=p_school_id;
  return coalesce(result,jsonb_build_object('budgets','[]'::jsonb));
end;
$function$;
revoke all on function public.get_school_finance_budget_workspace(uuid) from public,anon;
grant execute on function public.get_school_finance_budget_workspace(uuid) to authenticated;

      or coalesce(line_item->>'debit','') !~ '^([0-9]+)([.][0-9]{1,2})?
 p_school_id uuid,p_cost_centre_code text,p_cost_centre_name text,p_description text default ''
) returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor uuid:=auth.uid(); created public.school_finance_cost_centres%rowtype;
begin
 if actor is null or not private.has_school_permission(p_school_id,'finance:write') then raise exception 'Finance write permission required'; end if;
 if coalesce(p_cost_centre_code,'') !~ '^[A-Za-z0-9_-]{2,24}$'
   or length(btrim(coalesce(p_cost_centre_name,''))) not between 2 and 120
   or length(coalesce(p_description,''))>500 then raise exception 'Provide a valid cost centre code and name'; end if;
 insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,description,created_by)
 values(p_school_id,upper(btrim(p_cost_centre_code)),btrim(p_cost_centre_name),btrim(coalesce(p_description,'')),
   (select u.id from public.users u where u.auth_user_id=actor and u.status='active'))
 returning * into created;
 return jsonb_build_object('id',created.id,'code',created.cost_centre_code,'name',created.cost_centre_name,'active',created.is_active);
end;
$function$;
revoke all on function public.create_school_finance_cost_centre(uuid,text,text,text) from public,anon;
grant execute on function public.create_school_finance_cost_centre(uuid,text,text,text) to authenticated;

drop function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);
create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,p_notes text default null,p_cost_centre_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  supplier_row public.school_finance_suppliers%rowtype; expense_id uuid; expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$' then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;
  perform 1 from public.schools s where s.id=p_school_id for update;
  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;
revoke all on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) from public,anon;
grant execute on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) to authenticated;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_journal_lines set cost_centre_id=expense_row.cost_centre_id
    where school_id=p_school_id and journal_entry_id=(journal_result->>'id')::uuid
      and account_id=expense_row.expense_account_id and debit=expense_row.amount and credit=0;
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;
revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;

create or replace function public.create_school_finance_budget(
  p_school_id uuid,p_financial_period_id uuid,p_budget_name text,p_lines jsonb
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor uuid:=auth.uid();
  period_row public.school_financial_periods%rowtype;
  budget_id uuid;
  line jsonb;
  account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  line_count integer:=0;
  total_budget numeric(16,2):=0;
begin
  if actor is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_budget_name,''))) not between 2 and 120
    or jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Provide a budget name and 1 to 100 budget lines';
  end if;
  select * into period_row from public.school_financial_periods
   where school_id=p_school_id and id=p_financial_period_id;
  if not found then raise exception 'Financial period not found'; end if;
  if period_row.status<>'open' then raise exception 'Budgets can only be created for open financial periods'; end if;
  insert into public.school_finance_budgets(school_id,financial_period_id,budget_name,created_by)
  values(p_school_id,p_financial_period_id,btrim(p_budget_name),actor)
  returning id into budget_id;
  for line in select value from jsonb_array_elements(p_lines) loop
    if not (line ? 'accountId') or not (line ? 'amount') or not (line ? 'costCentreId')
      or nullif(line->>'department','') is null
      or length(line->>'department')>100
      or (line->>'amount') !~ '^[0-9]+(\.[0-9]{1,2})?$'
      or (line->>'amount')::numeric<=0 then
      raise exception 'Each budget line needs an account, department and positive amount';
    end if;
    select * into account_row from public.school_chart_of_accounts
      where school_id=p_school_id and id=(line->>'accountId')::uuid
        and account_type='expense' and is_active and allow_posting;
    if not found then raise exception 'Budget lines must use active posting expense accounts'; end if;
    select * into cost_centre_row from public.school_finance_cost_centres
      where school_id=p_school_id and id=(line->>'costCentreId')::uuid and is_active;
    if not found then raise exception 'Choose an active cost centre for every budget allocation'; end if;
    insert into public.school_finance_budget_lines(school_id,budget_id,account_id,cost_centre_id,department,budgeted_amount,notes)
    values(p_school_id,budget_id,account_row.id,cost_centre_row.id,cost_centre_row.cost_centre_name,(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;

create or replace function public.get_school_finance_budget_workspace(p_school_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select jsonb_build_object(
    'budgets',coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'name',b.budget_name,'periodId',b.financial_period_id,
      'periodName',p.name,'periodStart',p.period_start,'periodEnd',p.period_end,
      'status',b.status,'createdAt',b.created_at,
      'lines',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',bl.id,'accountId',a.id,'accountCode',a.account_code,'accountName',a.account_name,
          'costCentreId',cc.id,'costCentreCode',cc.cost_centre_code,'costCentreName',cc.cost_centre_name,'department',bl.department,'budgeted',bl.budgeted_amount,'actual',coalesce(actual.amount,0),
          'variance',bl.budgeted_amount-coalesce(actual.amount,0),
          'utilizationPercent',case when bl.budgeted_amount=0 then 0
            else round(coalesce(actual.amount,0)/bl.budgeted_amount*100,2) end,'notes',bl.notes
        ) order by bl.department,a.account_code)
        from public.school_finance_budget_lines bl
        join public.school_chart_of_accounts a on a.school_id=bl.school_id and a.id=bl.account_id
        join public.school_finance_cost_centres cc on cc.school_id=bl.school_id and cc.id=bl.cost_centre_id
        left join lateral (
          select round(sum(jl.debit-jl.credit),2) amount
          from public.school_finance_journal_lines jl
          join public.school_finance_journal_entries je
            on je.school_id=jl.school_id and je.id=jl.journal_entry_id
          where jl.school_id=bl.school_id and jl.account_id=bl.account_id and jl.cost_centre_id=bl.cost_centre_id
            and je.status='posted' and je.entry_date between p.period_start and p.period_end
        ) actual on true
        where bl.school_id=b.school_id and bl.budget_id=b.id
      ),'[]'::jsonb)
    ) order by p.period_start desc,b.created_at desc),'[]'::jsonb)
  ) into result
  from public.school_finance_budgets b
  join public.school_financial_periods p on p.school_id=b.school_id and p.id=b.financial_period_id
  where b.school_id=p_school_id;
  return coalesce(result,jsonb_build_object('budgets','[]'::jsonb));
end;
$function$;
revoke all on function public.get_school_finance_budget_workspace(uuid) from public,anon;
grant execute on function public.get_school_finance_budget_workspace(uuid) to authenticated;

      or coalesce(line_item->>'credit','') !~ '^([0-9]+)([.][0-9]{1,2})?
 p_school_id uuid,p_cost_centre_code text,p_cost_centre_name text,p_description text default ''
) returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor uuid:=auth.uid(); created public.school_finance_cost_centres%rowtype;
begin
 if actor is null or not private.has_school_permission(p_school_id,'finance:write') then raise exception 'Finance write permission required'; end if;
 if coalesce(p_cost_centre_code,'') !~ '^[A-Za-z0-9_-]{2,24}$'
   or length(btrim(coalesce(p_cost_centre_name,''))) not between 2 and 120
   or length(coalesce(p_description,''))>500 then raise exception 'Provide a valid cost centre code and name'; end if;
 insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,description,created_by)
 values(p_school_id,upper(btrim(p_cost_centre_code)),btrim(p_cost_centre_name),btrim(coalesce(p_description,'')),
   (select u.id from public.users u where u.auth_user_id=actor and u.status='active'))
 returning * into created;
 return jsonb_build_object('id',created.id,'code',created.cost_centre_code,'name',created.cost_centre_name,'active',created.is_active);
end;
$function$;
revoke all on function public.create_school_finance_cost_centre(uuid,text,text,text) from public,anon;
grant execute on function public.create_school_finance_cost_centre(uuid,text,text,text) to authenticated;

drop function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);
create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,p_notes text default null,p_cost_centre_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  supplier_row public.school_finance_suppliers%rowtype; expense_id uuid; expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$' then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;
  perform 1 from public.schools s where s.id=p_school_id for update;
  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;
revoke all on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) from public,anon;
grant execute on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) to authenticated;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_journal_lines set cost_centre_id=expense_row.cost_centre_id
    where school_id=p_school_id and journal_entry_id=(journal_result->>'id')::uuid
      and account_id=expense_row.expense_account_id and debit=expense_row.amount and credit=0;
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;
revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;

create or replace function public.create_school_finance_budget(
  p_school_id uuid,p_financial_period_id uuid,p_budget_name text,p_lines jsonb
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor uuid:=auth.uid();
  period_row public.school_financial_periods%rowtype;
  budget_id uuid;
  line jsonb;
  account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  line_count integer:=0;
  total_budget numeric(16,2):=0;
begin
  if actor is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_budget_name,''))) not between 2 and 120
    or jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Provide a budget name and 1 to 100 budget lines';
  end if;
  select * into period_row from public.school_financial_periods
   where school_id=p_school_id and id=p_financial_period_id;
  if not found then raise exception 'Financial period not found'; end if;
  if period_row.status<>'open' then raise exception 'Budgets can only be created for open financial periods'; end if;
  insert into public.school_finance_budgets(school_id,financial_period_id,budget_name,created_by)
  values(p_school_id,p_financial_period_id,btrim(p_budget_name),actor)
  returning id into budget_id;
  for line in select value from jsonb_array_elements(p_lines) loop
    if not (line ? 'accountId') or not (line ? 'amount') or not (line ? 'costCentreId')
      or nullif(line->>'department','') is null
      or length(line->>'department')>100
      or (line->>'amount') !~ '^[0-9]+(\.[0-9]{1,2})?$'
      or (line->>'amount')::numeric<=0 then
      raise exception 'Each budget line needs an account, department and positive amount';
    end if;
    select * into account_row from public.school_chart_of_accounts
      where school_id=p_school_id and id=(line->>'accountId')::uuid
        and account_type='expense' and is_active and allow_posting;
    if not found then raise exception 'Budget lines must use active posting expense accounts'; end if;
    select * into cost_centre_row from public.school_finance_cost_centres
      where school_id=p_school_id and id=(line->>'costCentreId')::uuid and is_active;
    if not found then raise exception 'Choose an active cost centre for every budget allocation'; end if;
    insert into public.school_finance_budget_lines(school_id,budget_id,account_id,cost_centre_id,department,budgeted_amount,notes)
    values(p_school_id,budget_id,account_row.id,cost_centre_row.id,cost_centre_row.cost_centre_name,(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;

create or replace function public.get_school_finance_budget_workspace(p_school_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select jsonb_build_object(
    'budgets',coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'name',b.budget_name,'periodId',b.financial_period_id,
      'periodName',p.name,'periodStart',p.period_start,'periodEnd',p.period_end,
      'status',b.status,'createdAt',b.created_at,
      'lines',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',bl.id,'accountId',a.id,'accountCode',a.account_code,'accountName',a.account_name,
          'costCentreId',cc.id,'costCentreCode',cc.cost_centre_code,'costCentreName',cc.cost_centre_name,'department',bl.department,'budgeted',bl.budgeted_amount,'actual',coalesce(actual.amount,0),
          'variance',bl.budgeted_amount-coalesce(actual.amount,0),
          'utilizationPercent',case when bl.budgeted_amount=0 then 0
            else round(coalesce(actual.amount,0)/bl.budgeted_amount*100,2) end,'notes',bl.notes
        ) order by bl.department,a.account_code)
        from public.school_finance_budget_lines bl
        join public.school_chart_of_accounts a on a.school_id=bl.school_id and a.id=bl.account_id
        join public.school_finance_cost_centres cc on cc.school_id=bl.school_id and cc.id=bl.cost_centre_id
        left join lateral (
          select round(sum(jl.debit-jl.credit),2) amount
          from public.school_finance_journal_lines jl
          join public.school_finance_journal_entries je
            on je.school_id=jl.school_id and je.id=jl.journal_entry_id
          where jl.school_id=bl.school_id and jl.account_id=bl.account_id and jl.cost_centre_id=bl.cost_centre_id
            and je.status='posted' and je.entry_date between p.period_start and p.period_end
        ) actual on true
        where bl.school_id=b.school_id and bl.budget_id=b.id
      ),'[]'::jsonb)
    ) order by p.period_start desc,b.created_at desc),'[]'::jsonb)
  ) into result
  from public.school_finance_budgets b
  join public.school_financial_periods p on p.school_id=b.school_id and p.id=b.financial_period_id
  where b.school_id=p_school_id;
  return coalesce(result,jsonb_build_object('budgets','[]'::jsonb));
end;
$function$;
revoke all on function public.get_school_finance_budget_workspace(uuid) from public,anon;
grant execute on function public.get_school_finance_budget_workspace(uuid) to authenticated;
 then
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
    if nullif(line_item->>'costCentreId','') is not null then
      line_cost_centre_id := (line_item->>'costCentreId')::uuid;
      select * into cost_centre_row from public.school_finance_cost_centres
        where id=line_cost_centre_id and school_id=p_school_id and is_active;
      if not found then raise exception 'A journal line references an inactive or unavailable cost centre'; end if;
    else
      line_cost_centre_id := null;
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
      school_id,journal_entry_id,line_number,account_id,cost_centre_id,description,debit,credit
    ) values (
      p_school_id,entry_id,line_count,(line_item->>'accountId')::uuid,nullif(line_item->>'costCentreId','')::uuid,
      left(btrim(coalesce(line_item->>'description','')),200),
      (line_item->>'debit')::numeric(16,2),(line_item->>'credit')::numeric(16,2)
    );
  end loop;

  return jsonb_build_object('id',entry_id,'entryNumber',entry_number,'status','posted',
    'totalDebit',debit_total,'totalCredit',credit_total,'alreadyPosted',false);
end;
$function$;
revoke all on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb) from public,anon;
grant execute on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb) to authenticated;

create or replace function private.reverse_school_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare original public.school_finance_journal_entries%rowtype; lines jsonb; result jsonb; reversal_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then raise exception 'A reversal reason is required'; end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.status<>'posted' or original.source_type='reversal' or original.reversal_of_id is not null then
    raise exception 'A posted original journal is required';
  end if;
  if exists(select 1 from public.school_finance_journal_entries where school_id=p_school_id and reversal_of_id=p_journal_id) then
    raise exception 'This journal has already been reversed';
  end if;
  select jsonb_agg(jsonb_build_object('accountId',l.account_id,'costCentreId',l.cost_centre_id,
    'debit',l.credit,'credit',l.debit,'description','Reversal') order by l.line_number)
    into lines from public.school_finance_journal_lines l
    where l.school_id=p_school_id and l.journal_entry_id=p_journal_id;
  result:=public.post_school_finance_journal(p_school_id,p_period_id,p_entry_date,
    'Reversal: '||btrim(p_reason),'reversal',p_journal_id,'journal-reversal:'||p_journal_id::text,lines);
  reversal_id:=(result->>'id')::uuid;
  update public.school_finance_journal_entries set reversal_of_id=p_journal_id
    where school_id=p_school_id and id=reversal_id;
  return result;
end;
$function$;
revoke all on function private.reverse_school_finance_journal(uuid,uuid,uuid,date,text) from public,anon,authenticated;

create or replace function public.create_school_finance_cost_centre(
 p_school_id uuid,p_cost_centre_code text,p_cost_centre_name text,p_description text default ''
) returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor uuid:=auth.uid(); created public.school_finance_cost_centres%rowtype;
begin
 if actor is null or not private.has_school_permission(p_school_id,'finance:write') then raise exception 'Finance write permission required'; end if;
 if coalesce(p_cost_centre_code,'') !~ '^[A-Za-z0-9_-]{2,24}$'
   or length(btrim(coalesce(p_cost_centre_name,''))) not between 2 and 120
   or length(coalesce(p_description,''))>500 then raise exception 'Provide a valid cost centre code and name'; end if;
 insert into public.school_finance_cost_centres(school_id,cost_centre_code,cost_centre_name,description,created_by)
 values(p_school_id,upper(btrim(p_cost_centre_code)),btrim(p_cost_centre_name),btrim(coalesce(p_description,'')),
   (select u.id from public.users u where u.auth_user_id=actor and u.status='active'))
 returning * into created;
 return jsonb_build_object('id',created.id,'code',created.cost_centre_code,'name',created.cost_centre_name,'active',created.is_active);
end;
$function$;
revoke all on function public.create_school_finance_cost_centre(uuid,text,text,text) from public,anon;
grant execute on function public.create_school_finance_cost_centre(uuid,text,text,text) to authenticated;

drop function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text);
create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,p_notes text default null,p_cost_centre_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  supplier_row public.school_finance_suppliers%rowtype; expense_id uuid; expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$' then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  select * into cost_centre_row from public.school_finance_cost_centres where school_id=p_school_id and id=p_cost_centre_id and is_active;
  if not found then raise exception 'Choose an active cost centre'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;
  perform 1 from public.schools s where s.id=p_school_id for update;
  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,cost_centre_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,p_cost_centre_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;
revoke all on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) from public,anon;
grant execute on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text,uuid) to authenticated;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_journal_lines set cost_centre_id=expense_row.cost_centre_id
    where school_id=p_school_id and journal_entry_id=(journal_result->>'id')::uuid
      and account_id=expense_row.expense_account_id and debit=expense_row.amount and credit=0;
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;
revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;

create or replace function public.create_school_finance_budget(
  p_school_id uuid,p_financial_period_id uuid,p_budget_name text,p_lines jsonb
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor uuid:=auth.uid();
  period_row public.school_financial_periods%rowtype;
  budget_id uuid;
  line jsonb;
  account_row public.school_chart_of_accounts%rowtype; cost_centre_row public.school_finance_cost_centres%rowtype;
  line_count integer:=0;
  total_budget numeric(16,2):=0;
begin
  if actor is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_budget_name,''))) not between 2 and 120
    or jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Provide a budget name and 1 to 100 budget lines';
  end if;
  select * into period_row from public.school_financial_periods
   where school_id=p_school_id and id=p_financial_period_id;
  if not found then raise exception 'Financial period not found'; end if;
  if period_row.status<>'open' then raise exception 'Budgets can only be created for open financial periods'; end if;
  insert into public.school_finance_budgets(school_id,financial_period_id,budget_name,created_by)
  values(p_school_id,p_financial_period_id,btrim(p_budget_name),actor)
  returning id into budget_id;
  for line in select value from jsonb_array_elements(p_lines) loop
    if not (line ? 'accountId') or not (line ? 'amount') or not (line ? 'costCentreId')
      or nullif(line->>'department','') is null
      or length(line->>'department')>100
      or (line->>'amount') !~ '^[0-9]+(\.[0-9]{1,2})?$'
      or (line->>'amount')::numeric<=0 then
      raise exception 'Each budget line needs an account, department and positive amount';
    end if;
    select * into account_row from public.school_chart_of_accounts
      where school_id=p_school_id and id=(line->>'accountId')::uuid
        and account_type='expense' and is_active and allow_posting;
    if not found then raise exception 'Budget lines must use active posting expense accounts'; end if;
    select * into cost_centre_row from public.school_finance_cost_centres
      where school_id=p_school_id and id=(line->>'costCentreId')::uuid and is_active;
    if not found then raise exception 'Choose an active cost centre for every budget allocation'; end if;
    insert into public.school_finance_budget_lines(school_id,budget_id,account_id,cost_centre_id,department,budgeted_amount,notes)
    values(p_school_id,budget_id,account_row.id,cost_centre_row.id,cost_centre_row.cost_centre_name,(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;

create or replace function public.get_school_finance_budget_workspace(p_school_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select jsonb_build_object(
    'budgets',coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'name',b.budget_name,'periodId',b.financial_period_id,
      'periodName',p.name,'periodStart',p.period_start,'periodEnd',p.period_end,
      'status',b.status,'createdAt',b.created_at,
      'lines',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',bl.id,'accountId',a.id,'accountCode',a.account_code,'accountName',a.account_name,
          'costCentreId',cc.id,'costCentreCode',cc.cost_centre_code,'costCentreName',cc.cost_centre_name,'department',bl.department,'budgeted',bl.budgeted_amount,'actual',coalesce(actual.amount,0),
          'variance',bl.budgeted_amount-coalesce(actual.amount,0),
          'utilizationPercent',case when bl.budgeted_amount=0 then 0
            else round(coalesce(actual.amount,0)/bl.budgeted_amount*100,2) end,'notes',bl.notes
        ) order by bl.department,a.account_code)
        from public.school_finance_budget_lines bl
        join public.school_chart_of_accounts a on a.school_id=bl.school_id and a.id=bl.account_id
        join public.school_finance_cost_centres cc on cc.school_id=bl.school_id and cc.id=bl.cost_centre_id
        left join lateral (
          select round(sum(jl.debit-jl.credit),2) amount
          from public.school_finance_journal_lines jl
          join public.school_finance_journal_entries je
            on je.school_id=jl.school_id and je.id=jl.journal_entry_id
          where jl.school_id=bl.school_id and jl.account_id=bl.account_id and jl.cost_centre_id=bl.cost_centre_id
            and je.status='posted' and je.entry_date between p.period_start and p.period_end
        ) actual on true
        where bl.school_id=b.school_id and bl.budget_id=b.id
      ),'[]'::jsonb)
    ) order by p.period_start desc,b.created_at desc),'[]'::jsonb)
  ) into result
  from public.school_finance_budgets b
  join public.school_financial_periods p on p.school_id=b.school_id and p.id=b.financial_period_id
  where b.school_id=p_school_id;
  return coalesce(result,jsonb_build_object('budgets','[]'::jsonb));
end;
$function$;
revoke all on function public.get_school_finance_budget_workspace(uuid) from public,anon;
grant execute on function public.get_school_finance_budget_workspace(uuid) to authenticated;
