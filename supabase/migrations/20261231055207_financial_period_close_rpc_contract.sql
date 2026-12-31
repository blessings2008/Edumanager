-- Align the API's four-argument close request with the database RPC.
-- Preserve the existing period lock and payroll trigger, and repeat all
-- readiness checks inside the close transaction as defence in depth.
drop function if exists public.close_school_financial_period(uuid,uuid);

create or replace function public.close_school_financial_period(
  p_school_id uuid,
  p_financial_period_id uuid,
  p_reports_reviewed boolean,
  p_exceptions_reviewed boolean
) returns boolean
language plpgsql
security definer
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
  where r.school_id=p_school_id and (
    (r.period_end between period_row.period_start and period_row.period_end
      and (r.status='draft' or (r.status in ('approved','paid') and r.journal_entry_id is null)))
    or (r.status='paid'
      and (r.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end
      and r.payment_journal_entry_id is null)
  );
  if pending_payroll_runs>0 then
    raise exception 'Resolve % payroll run(s): approve drafts and ensure payroll accrual and payment journals are recorded before closing this period',pending_payroll_runs;
  end if;

  update public.school_financial_periods
    set status='closed',closed_by=actor_user_id,closed_at=now(),updated_at=now()
    where id=p_financial_period_id and school_id=p_school_id;

  insert into public.school_financial_period_events(
    school_id,financial_period_id,actor_user_id,event_type,details
  ) values (
    p_school_id,p_financial_period_id,actor_user_id,'closed',
    jsonb_build_object(
      'periodName',period_row.name,'periodStart',period_row.period_start,
      'periodEnd',period_row.period_end,'previousStatus',period_row.status,
      'newStatus','closed','openReconciliationCount',open_reconciliations,
      'pendingExpenses',pending_expenses,'unpostedExpenses',unposted_expenses,
      'unpostedFeeReceipts',unposted_fee_receipts,'unpostedIncome',unposted_income,
      'pendingPayrollRuns',pending_payroll_runs,
      'reportsReviewed',p_reports_reviewed,'exceptionsReviewed',p_exceptions_reviewed
    )
  );

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.period.closed','school_financial_period',p_financial_period_id,
    jsonb_build_object('periodName',period_row.name,'periodStart',period_row.period_start,
      'periodEnd',period_row.period_end,'reportsReviewed',p_reports_reviewed,
      'exceptionsReviewed',p_exceptions_reviewed,'pendingPayrollRuns',pending_payroll_runs));

  return true;
end;
$function$;

revoke all on function public.close_school_financial_period(uuid,uuid,boolean,boolean) from public,anon,service_role;
grant execute on function public.close_school_financial_period(uuid,uuid,boolean,boolean) to authenticated;
