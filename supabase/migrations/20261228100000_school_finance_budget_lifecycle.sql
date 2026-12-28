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

  if p_target_status='active' then
    if budget_row.status<>'draft' then
      raise exception 'Only draft budgets can be activated';
    end if;
    select * into period_row from public.school_financial_periods
      where school_id=p_school_id and id=budget_row.financial_period_id for update;
    if not found or period_row.status<>'open' then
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
