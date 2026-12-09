-- Allow a voided draft payroll run to be replaced for the same calendar month.
-- Approved or paid runs remain unique and cannot be replaced.
alter table public.school_payroll_runs
  drop constraint if exists school_payroll_runs_period_unique;

create unique index if not exists school_payroll_runs_active_period_unique_idx
  on public.school_payroll_runs(school_id,period_start)
  where status <> 'void';
