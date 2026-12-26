-- Record financial-period closure as an immutable, school-scoped audit event.
-- Serialize reconciliation writes with period closure to avoid race conditions.

create table public.school_financial_period_events (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  financial_period_id uuid not null,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  event_type text not null check (event_type in ('closed')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint school_financial_period_event_period_fk
    foreign key (school_id,financial_period_id)
    references public.school_financial_periods(school_id,id) on delete restrict,
  constraint school_financial_period_event_school_id_unique unique (school_id,id)
);
create index school_financial_period_events_history_idx
  on public.school_financial_period_events(school_id,financial_period_id,created_at desc);

alter table public.school_financial_period_events enable row level security;
create policy school_financial_period_events_read
  on public.school_financial_period_events for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_financial_period_events from anon,authenticated;
grant select on public.school_financial_period_events to authenticated;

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
    select p.status into period_status
    from public.school_financial_periods p
    where p.id = new.financial_period_id and p.school_id = new.school_id
    for update;
    if not found then raise exception 'The linked financial period was not found'; end if;
    if new.status = 'in_progress' and period_status is distinct from 'open' then
      raise exception 'The financial period must be open to create or keep an active reconciliation';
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
    and p.school_id = reconciliation_row.school_id
  for update;
  if period_status is distinct from 'open' then
    raise exception 'The financial period is closed; reconciliation changes are blocked';
  end if;
  return new;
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
    raise exception 'Complete all open bank and mobile-money reconciliations before closing this financial period';
  end if;

  update public.school_financial_periods
    set status='closed',closed_by=actor_user_id,closed_at=now(),updated_at=now()
    where id=p_financial_period_id and school_id=p_school_id;

  insert into public.school_financial_period_events(
    school_id,financial_period_id,actor_user_id,event_type,details
  ) values (
    p_school_id,p_financial_period_id,actor_user_id,'closed',
    jsonb_build_object(
      'periodName',period_row.name,
      'periodStart',period_row.period_start,
      'periodEnd',period_row.period_end,
      'previousStatus',period_row.status,
      'newStatus','closed',
      'openReconciliationCount',open_reconciliation_count
    )
  );
  return true;
end;
$function$;

revoke all on function private.guard_school_finance_reconciliation_period() from public,anon,authenticated;
revoke all on function public.close_school_financial_period(uuid,uuid) from public,anon;
grant execute on function public.close_school_financial_period(uuid,uuid) to authenticated;
