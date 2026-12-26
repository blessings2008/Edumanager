-- Protect reconciliation work from financial-period closure.
-- Open sessions must be completed before a period can be closed. Reconciliation
-- lines cannot be changed when their session or its financial period is closed.

create or replace function private.guard_school_finance_reconciliation_period()
returns trigger
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  reconciliation_row public.school_finance_reconciliations%rowtype;
  period_status text;
begin
  if tg_table_name = 'school_finance_reconciliations' then
    if new.status = 'in_progress' then
      select p.status into period_status
      from public.school_financial_periods p
      where p.id = new.financial_period_id and p.school_id = new.school_id;
      if period_status is distinct from 'open' then
        raise exception 'The financial period must be open to create or keep an active reconciliation';
      end if;
    end if;
    return new;
  end if;

  select r.* into reconciliation_row
  from public.school_finance_reconciliations r
  where r.id = new.reconciliation_id and r.school_id = new.school_id;
  if not found or reconciliation_row.status <> 'in_progress' then
    raise exception 'Statement lines can only be changed in an open reconciliation';
  end if;

  select p.status into period_status
  from public.school_financial_periods p
  where p.id = reconciliation_row.financial_period_id
    and p.school_id = reconciliation_row.school_id;
  if period_status is distinct from 'open' then
    raise exception 'The financial period is closed; reconciliation changes are blocked';
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_school_finance_reconciliation_period() from public,anon,authenticated;

create trigger school_finance_reconciliation_period_guard
before insert or update of status, financial_period_id on public.school_finance_reconciliations
for each row execute function private.guard_school_finance_reconciliation_period();

create trigger school_finance_reconciliation_line_period_guard
before insert or update on public.school_finance_reconciliation_lines
for each row execute function private.guard_school_finance_reconciliation_period();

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
  open_reconciliation_count integer;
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

  select count(*) into open_reconciliation_count
  from public.school_finance_reconciliations r
  where r.school_id=p_school_id
    and r.financial_period_id=p_financial_period_id
    and r.status='in_progress';
  if open_reconciliation_count > 0 then
    raise exception 'Complete or cancel all open bank and mobile-money reconciliations before closing this financial period';
  end if;

  update public.school_financial_periods
    set status='closed',closed_by=actor_user_id,closed_at=now(),updated_at=now()
    where id=p_financial_period_id and school_id=p_school_id;
  return true;
end;
$function$;

revoke all on function public.close_school_financial_period(uuid,uuid) from public,anon;
grant execute on function public.close_school_financial_period(uuid,uuid) to authenticated;
