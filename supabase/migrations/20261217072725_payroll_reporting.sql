-- Aggregated school payroll report. No employee-level data is exposed.
-- PAYE is intentionally omitted: EduManager does not currently calculate statutory tax.

create or replace function public.get_school_payroll_report(
  p_school_id uuid,
  p_from_date date,
  p_to_date date
)
returns table (
  period_start date,
  period_end date,
  run_status text,
  currency text,
  employee_count integer,
  total_gross numeric,
  total_employee_deductions numeric,
  total_employer_contributions numeric,
  total_net numeric,
  paid_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll reports';
  end if;
  if p_from_date is null or p_to_date is null or p_from_date > p_to_date then
    raise exception 'Select a valid payroll report date range';
  end if;
  if p_to_date - p_from_date > 365 then
    raise exception 'Payroll reports are limited to a maximum range of 366 days';
  end if;

  return query
  select r.period_start,r.period_end,r.status,r.currency,r.employee_count,
    r.total_gross,r.total_employee_deductions,r.total_employer_contributions,r.total_net,r.paid_at
  from public.school_payroll_runs r
  where r.school_id=p_school_id
    and r.period_start between p_from_date and p_to_date
  order by r.period_start desc;
end;
$function$;

revoke all on function public.get_school_payroll_report(uuid,date,date) from public,anon;
grant execute on function public.get_school_payroll_report(uuid,date,date) to authenticated;

comment on function public.get_school_payroll_report(uuid,date,date) is
  'Returns aggregated payroll run totals for authorised school payroll readers. It excludes employee-level details and PAYE because EduManager does not calculate statutory tax.';
