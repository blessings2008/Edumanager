-- STATUS UPDATE (2026-12-27): This proposal is superseded by the already-applied
-- migration 20261209225814_disable_automatic_tax_withholding. Live DB inspection
-- confirms the PAYE calculator and payroll_statutory_rules table are absent, and
-- create_school_payroll_run stores zero in the legacy PAYE snapshot fields.
-- Do NOT apply this archived proposal as a new migration. Keep historical PAYE
-- columns/values for backward compatibility.
-- PROPOSED ONLY: not an applied migration. Generate a new Supabase migration
-- and test locally before applying. Retains legacy columns and historical run values.
-- Assumes remove_tax_metadata_from_payroll_items has already been applied.
-- Replace the payroll-run function first; only then retire the unused calculator and rules.
-- Correct monthly payroll calculations for mid-period salary changes and final pay.
-- Include all effective salary segments, prorated by calendar days, and ended
-- employees whose employment dates overlap the payroll period.
create or replace function public.create_school_payroll_run(p_school_id uuid,p_period_start date)
returns uuid
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid; run_id uuid; period_end date; missing_count integer;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to create payroll runs';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_period_start is null or p_period_start<>date_trunc('month',p_period_start)::date then
    raise exception 'Payroll periods must start on the first day of a calendar month';
  end if;
  period_end:=(p_period_start+interval '1 month - 1 day')::date;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_period_start::text||':payroll',0));
  if exists(select 1 from public.school_payroll_runs r where r.school_id=p_school_id and r.period_start=p_period_start and r.status<>'void') then
    raise exception 'A payroll run already exists for this month';
  end if;
  select count(*) into missing_count
  from (
    select p.membership_id,
      (least(period_end,coalesce(p.end_date,period_end))
        - greatest(p_period_start,coalesce(p.start_date,p_period_start)) + 1) as employment_days,
      coalesce(sum(greatest(0,
        least(period_end,coalesce(c.effective_to,period_end),coalesce(p.end_date,period_end))
        - greatest(p_period_start,c.effective_from,coalesce(p.start_date,p_period_start)) + 1
      )),0) as covered_days
    from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id
    left join public.school_staff_compensation c
      on c.school_id=p_school_id and c.membership_id=p.membership_id and c.is_active
      and c.effective_from<=period_end and (c.effective_to is null or c.effective_to>=p_period_start)
    where p.school_id=p_school_id and p.employment_status in ('active','on_leave','ended')
      and (p.start_date is null or p.start_date<=period_end)
      and (p.end_date is null or p.end_date>=p_period_start)
    group by p.membership_id,p.start_date,p.end_date
  ) coverage
  where coverage.covered_days < coverage.employment_days;
  if missing_count>0 then
    raise exception 'Payroll cannot be created: % active staff member(s) do not have compensation configured for this month',missing_count;
  end if;
  insert into public.school_payroll_runs(school_id,period_start,period_end,created_by)
  values(p_school_id,p_period_start,period_end,actor_id) returning id into run_id;

  insert into public.school_payroll_run_lines(
    school_id,payroll_run_id,membership_id,staff_name_snapshot,employee_number_snapshot,job_title_snapshot,
    basic_salary,allowances,taxable_pay,paye,employee_deductions,employer_contributions,gross_pay,net_pay,calculation_details
  )
  with staff_rows as (
    select p.school_id,p.membership_id,p.employee_number,p.job_title,p.start_date,p.end_date,
      u.full_name,
      greatest(p_period_start,coalesce(p.start_date,p_period_start)) as active_from,
      least(period_end,coalesce(p.end_date,period_end)) as active_to,
      coalesce(comp.basic_amount,0)::numeric(14,2) as basic_amount,
      coalesce(comp.compensation_segments,'[]'::jsonb) as compensation_segments
    from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id
    join public.users u on u.id=m.user_id
    join lateral (
      select
        coalesce(round(sum(sc.monthly_basic_salary *
          greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
            - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1)::numeric
          / extract(day from period_end)::numeric),2),0) as basic_amount,
        coalesce(jsonb_agg(jsonb_build_object(
          'monthly_basic_salary',sc.monthly_basic_salary,
          'effective_from',sc.effective_from,
          'effective_to',sc.effective_to,
          'days_paid',greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
            - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1),
          'amount',round(sc.monthly_basic_salary *
            greatest(0,least(period_end,coalesce(sc.effective_to,period_end),coalesce(p.end_date,period_end))
              - greatest(p_period_start,sc.effective_from,coalesce(p.start_date,p_period_start)) + 1)::numeric
            / extract(day from period_end)::numeric,2)
        ) order by sc.effective_from) filter(where sc.id is not null),'[]'::jsonb) as compensation_segments
      from public.school_staff_compensation sc
      where sc.school_id=p_school_id and sc.membership_id=p.membership_id and sc.is_active
        and sc.effective_from<=period_end and (sc.effective_to is null or sc.effective_to>=p_period_start)
    ) comp on true
    where p.school_id=p_school_id and p.employment_status in ('active','on_leave','ended')
      and (p.start_date is null or p.start_date<=period_end)
      and (p.end_date is null or p.end_date>=p_period_start)
  ), calculations as (
    select s.*,
      coalesce(items.allowances,0)::numeric(14,2) as allowances,
      coalesce(items.employee_deductions,0)::numeric(14,2) as employee_deductions,
      coalesce(items.employer_contributions,0)::numeric(14,2) as employer_contributions,
      coalesce(items.details,'[]'::jsonb) as item_details
    from staff_rows s
    left join lateral (
      select
        round(sum(case when i.item_type='allowance' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as allowances,
        round(sum(case when i.item_type='employee_deduction' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employee_deductions,
        round(sum(case when i.item_type='employer_contribution' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employer_contributions,
        jsonb_agg(jsonb_build_object('name',i.item_name,'type',i.item_type,'amount',
          round(i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric,2))) filter(where i.id is not null) as details
      from public.school_staff_pay_items i
      where i.school_id=p_school_id and i.membership_id=s.membership_id and i.is_active
        and i.effective_from<=period_end and (i.effective_to is null or i.effective_to>=p_period_start)
    ) items on true
  )
  select p_school_id,run_id,c.membership_id,c.full_name,c.employee_number,c.job_title,
    c.basic_amount,c.allowances,
    0, -- legacy taxable_pay column
    0, -- legacy paye column; no automatic tax withholding
    c.employee_deductions,c.employer_contributions,
    round(c.basic_amount+c.allowances,2),
    round(c.basic_amount+c.allowances-c.employee_deductions,2),
    jsonb_build_object('currency','MWK','period_start',p_period_start,'period_end',period_end,
      'compensation_segments',c.compensation_segments,'pay_items',c.item_details)
  from calculations c;

  if not exists(select 1 from public.school_payroll_run_lines l where l.school_id=p_school_id and l.payroll_run_id=run_id) then
    raise exception 'No eligible staff members with configured compensation were found for this payroll month';
  end if;

  update public.school_payroll_runs r set
    employee_count=(select count(*) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),
    total_gross=coalesce((select sum(l.gross_pay) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_paye=0,
    total_employee_deductions=coalesce((select sum(l.employee_deductions) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_net=coalesce((select sum(l.net_pay) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_employer_contributions=coalesce((select sum(l.employer_contributions) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0)
  where r.id=run_id and r.school_id=p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.created','school_payroll_run',run_id,
    jsonb_build_object('period_start',p_period_start,'period_end',period_end));
  return run_id;
exception when unique_violation then
  raise exception 'A payroll run already exists for this month';
end;
$function$;


-- New payroll snapshots always store zero in legacy PAYE columns.
-- Do not drop these columns: historical payroll snapshots may contain real values.
drop function if exists private.calculate_malawi_monthly_paye(numeric,date);
drop table if exists public.payroll_statutory_rules;
