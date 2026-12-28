-- Complete the budget lifecycle with explicit activation and archival.
-- Only one budget may be active for a school and financial period at a time.

create unique index school_finance_one_active_budget_per_period
  on public.school_finance_budgets(school_id,financial_period_id)
  where status='active';

create or replace function public.transition_school_finance_budget(
  p_school_id uuid,p_budget_id uuid,p_target_status text,p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  budget_row public.school_finance_budgets%rowtype;
  period_row public.school_financial_periods%rowtype;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_target_status is null or p_target_status not in ('active','archived') then
    raise exception 'Choose active or archived as the target budget status';
  end if;
  if reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'Provide a budget status-change reason between 3 and 400 characters';
  end if;

  select * into budget_row from public.school_finance_budgets
    where school_id=p_school_id and id=p_budget_id for update;
  if not found then raise exception 'Budget not found in this school'; end if;
  if budget_row.status=p_target_status then
    return jsonb_build_object('budgetId',budget_row.id,'status',budget_row.status,'alreadyChanged',true);
  end if;

  -- Serialize activation and archival against other transitions and period closure.
  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and id=budget_row.financial_period_id for update;
  if not found then raise exception 'Budget financial period not found'; end if;

  if p_target_status='active' then
    if budget_row.status<>'draft' then
      raise exception 'Only draft budgets can be activated';
    end if;
    if period_row.status<>'open' then
      raise exception 'A budget can only be activated while its financial period is open';
    end if;
    if exists(select 1 from public.school_finance_budgets b
      where b.school_id=p_school_id and b.financial_period_id=budget_row.financial_period_id
        and b.status='active' and b.id<>budget_row.id) then
      raise exception 'An active budget already exists for this financial period; archive it before activating another';
    end if;
    update public.school_finance_budgets
      set status='active',updated_at=now()
      where school_id=p_school_id and id=p_budget_id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.budget.activated','school_finance_budget',p_budget_id,
      jsonb_build_object('budget_name',budget_row.budget_name,
        'financial_period_id',budget_row.financial_period_id,'reason',reason_text));
  else
    if budget_row.status not in ('draft','active') then
      raise exception 'Only draft or active budgets can be archived';
    end if;
    update public.school_finance_budgets
      set status='archived',updated_at=now()
      where school_id=p_school_id and id=p_budget_id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.budget.archived','school_finance_budget',p_budget_id,
      jsonb_build_object('budget_name',budget_row.budget_name,
        'financial_period_id',budget_row.financial_period_id,'previous_status',budget_row.status,
        'reason',reason_text));
  end if;

  return jsonb_build_object('budgetId',p_budget_id,'status',p_target_status,'alreadyChanged',false);
end;
$function$;

revoke all on function public.transition_school_finance_budget(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.transition_school_finance_budget(uuid,uuid,text,text) to authenticated;


-- Budget creation shares the period-row lock used by period closure. This prevents
-- a draft budget from being inserted after the period has been closed.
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
   where school_id=p_school_id and id=p_financial_period_id for update;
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
    values(p_school_id,budget_id,account_row.id,cost_centre_row.id,btrim(line->>'department'),(line->>'amount')::numeric,
      left(coalesce(line->>'notes',''),500));
    line_count:=line_count+1;
    total_budget:=total_budget+(line->>'amount')::numeric;
  end loop;
  return jsonb_build_object('budgetId',budget_id,'lineCount',line_count,'totalBudget',total_budget,'status','draft');
end;
$function$;
revoke all on function public.create_school_finance_budget(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.create_school_finance_budget(uuid,uuid,text,jsonb) to authenticated;


-- Retire the old journal reversal RPC that did not require cash-effect confirmation.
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
