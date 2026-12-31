-- Reconstructed source for the payroll-period readiness hardening already
-- recorded in the connected Supabase migration ledger as 20261230141813.
CREATE OR REPLACE FUNCTION public.get_school_financial_period_close_readiness(p_school_id uuid, p_financial_period_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare actor_user_id uuid; period_row public.school_financial_periods%rowtype; open_reconciliations integer; pending_expenses integer; unposted_expenses integer; unposted_fee_receipts integer; unposted_income integer; pending_payroll_runs integer;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:read') then raise exception 'Finance read permission required'; end if;
  select * into period_row from public.school_financial_periods p where p.school_id=p_school_id and p.id=p_financial_period_id; if not found then raise exception 'Financial period not found'; end if;
  select count(*) into open_reconciliations from public.school_finance_reconciliations r where r.school_id=p_school_id and r.financial_period_id=p_financial_period_id and r.status='in_progress';
  select count(*) into pending_expenses from public.school_finance_expenses e where e.school_id=p_school_id and e.status='pending_approval' and e.expense_date between period_row.period_start and period_row.period_end;
  select count(*) into unposted_expenses from public.school_finance_expenses e where e.school_id=p_school_id and ((e.status in ('approved','paid') and e.expense_date between period_row.period_start and period_row.period_end and not exists(select 1 from public.school_finance_journal_entries j where j.school_id=e.school_id and j.id=e.journal_entry_id and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end)) or (e.status='paid' and (e.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end and not exists(select 1 from public.school_finance_journal_entries j where j.school_id=e.school_id and j.id=e.payment_journal_entry_id and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end)));
  select count(*) into unposted_fee_receipts from public.fee_payments p where p.school_id=p_school_id and p.status='confirmed' and p.account_student_id is not null and (p.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end and not exists(select 1 from public.school_finance_journal_entries j where j.school_id=p.school_id and j.source_type='fee_payment' and j.source_id=p.id and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end);
  select count(*) into unposted_income from public.school_finance_income_records i where i.school_id=p_school_id and i.income_date between period_row.period_start and period_row.period_end and not exists(select 1 from public.school_finance_journal_entries j where j.school_id=i.school_id and j.id=i.journal_entry_id and j.status='posted' and j.entry_date between period_row.period_start and period_row.period_end);
  select count(*) into pending_payroll_runs from public.school_payroll_runs r where r.school_id=p_school_id and ((r.period_end between period_row.period_start and period_row.period_end and (r.status='draft' or (r.status in ('approved','paid') and r.journal_entry_id is null))) or (r.status='paid' and (r.paid_at at time zone 'Africa/Blantyre')::date between period_row.period_start and period_row.period_end and r.payment_journal_entry_id is null));
  return jsonb_build_object('periodId',p_financial_period_id,'periodStatus',period_row.status,'openReconciliations',open_reconciliations,'pendingExpenses',pending_expenses,'unpostedExpenses',unposted_expenses,'unpostedFeeReceipts',unposted_fee_receipts,'unpostedIncome',unposted_income,'pendingPayrollRuns',pending_payroll_runs,'ready',period_row.status='open' and open_reconciliations=0 and pending_expenses=0 and unposted_expenses=0 and unposted_fee_receipts=0 and unposted_income=0 and pending_payroll_runs=0);
end;
$function$;

revoke all on function public.get_school_financial_period_close_readiness(uuid,uuid) from public,anon;
grant execute on function public.get_school_financial_period_close_readiness(uuid,uuid) to authenticated,service_role;

CREATE OR REPLACE FUNCTION private.guard_school_financial_period_payroll_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare unresolved_runs integer;
begin
  if old.status='open' and new.status in ('closed','locked') then
    select count(*) into unresolved_runs from public.school_payroll_runs r where r.school_id=new.school_id and ((r.period_end between new.period_start and new.period_end and (r.status='draft' or (r.status in ('approved','paid') and r.journal_entry_id is null))) or (r.status='paid' and (r.paid_at at time zone 'Africa/Blantyre')::date between new.period_start and new.period_end and r.payment_journal_entry_id is null));
    if unresolved_runs>0 then raise exception 'Resolve % payroll run(s): approve drafts and ensure payroll accrual and payment journals are recorded before closing this period',unresolved_runs; end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists school_financial_period_payroll_close_guard on public.school_financial_periods;
create trigger school_financial_period_payroll_close_guard
before update of status on public.school_financial_periods
for each row execute function private.guard_school_financial_period_payroll_close();

revoke all on function private.guard_school_financial_period_payroll_close() from public,anon,authenticated;
