-- School budgets: period-scoped account and department allocations with ledger actuals.
create table public.school_finance_budgets (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  financial_period_id uuid not null,
  budget_name text not null check (length(btrim(budget_name)) between 2 and 120),
  status text not null default 'draft' check (status in ('draft','active','archived')),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_finance_budgets_school_id_unique unique (school_id,id),
  constraint school_finance_budgets_period_fk foreign key (school_id,financial_period_id)
    references public.school_financial_periods(school_id,id) on delete restrict,
  constraint school_finance_budgets_name_unique unique (school_id,financial_period_id,budget_name)
);
create table public.school_finance_budget_lines (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  budget_id uuid not null,
  account_id uuid not null,
  department text not null default 'General' check (length(btrim(department)) between 1 and 100),
  budgeted_amount numeric(16,2) not null check (budgeted_amount > 0),
  notes text not null default '' check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  constraint school_finance_budget_lines_school_id_unique unique (school_id,id),
  constraint school_finance_budget_lines_budget_fk foreign key (school_id,budget_id)
    references public.school_finance_budgets(school_id,id) on delete restrict,
  constraint school_finance_budget_lines_account_fk foreign key (school_id,account_id)
    references public.school_chart_of_accounts(school_id,id) on delete restrict
);
create unique index school_finance_budget_one_line_per_account_idx\n  on public.school_finance_budget_lines(school_id,budget_id,account_id);\ncreate index school_finance_budget_lines_budget_idx
  on public.school_finance_budget_lines(school_id,budget_id,department);
alter table public.school_finance_budgets enable row level security;
alter table public.school_finance_budget_lines enable row level security;
create policy school_finance_budgets_read on public.school_finance_budgets
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy school_finance_budget_lines_read on public.school_finance_budget_lines
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
revoke insert,update,delete on public.school_finance_budgets,public.school_finance_budget_lines from anon,authenticated;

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
  account_row public.school_chart_of_accounts%rowtype;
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
    if not (line ? 'accountId') or not (line ? 'amount')
      or nullif(line->>'department','') is null
      or length(line->>'department')>100
      or (line->>'amount') !~ '^[0-9]+(\\.[0-9]{1,2})?$'
      or (line->>'amount')::numeric<=0 then
      raise exception 'Each budget line needs an account, department and positive amount';
    end if;
    select * into account_row from public.school_chart_of_accounts
      where school_id=p_school_id and id=(line->>'accountId')::uuid
        and account_type='expense' and is_active and allow_posting;
    if not found then raise exception 'Budget lines must use active posting expense accounts'; end if;
    insert into public.school_finance_budget_lines(school_id,budget_id,account_id,department,budgeted_amount,notes)
    values(p_school_id,budget_id,account_row.id,btrim(line->>'department'),(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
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
          'department',bl.department,'budgeted',bl.budgeted_amount,'actual',coalesce(actual.amount,0),
          'variance',bl.budgeted_amount-coalesce(actual.amount,0),
          'utilizationPercent',case when bl.budgeted_amount=0 then 0
            else round(coalesce(actual.amount,0)/bl.budgeted_amount*100,2) end,'notes',bl.notes
        ) order by bl.department,a.account_code)
        from public.school_finance_budget_lines bl
        join public.school_chart_of_accounts a on a.school_id=bl.school_id and a.id=bl.account_id
        left join lateral (
          select round(sum(jl.debit-jl.credit),2) amount
          from public.school_finance_journal_lines jl
          join public.school_finance_journal_entries je
            on je.school_id=jl.school_id and je.id=jl.journal_entry_id
          where jl.school_id=bl.school_id and jl.account_id=bl.account_id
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
