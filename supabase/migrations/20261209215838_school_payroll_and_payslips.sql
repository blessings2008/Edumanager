-- School-scoped payroll, compensation history, monthly PAYE and immutable payslip snapshots.
-- Statutory PAYE bands are stored as effective-dated platform rules, not embedded in app code.

create table public.payroll_statutory_rules (
  id uuid primary key default gen_random_uuid(),
  jurisdiction text not null,
  rule_code text not null,
  pay_frequency text not null check (pay_frequency='monthly'),
  effective_from date not null,
  effective_to date,
  rule_config jsonb not null check (jsonb_typeof(rule_config)='object'),
  source_url text not null,
  verified_at date not null,
  created_at timestamptz not null default now(),
  constraint payroll_statutory_rules_dates check (effective_to is null or effective_to>=effective_from),
  constraint payroll_statutory_rules_unique unique (jurisdiction,rule_code,pay_frequency,effective_from)
);
alter table public.payroll_statutory_rules enable row level security;
revoke all on public.payroll_statutory_rules from public,anon,authenticated,service_role;

insert into public.payroll_statutory_rules(
  jurisdiction,rule_code,pay_frequency,effective_from,effective_to,rule_config,source_url,verified_at
) values (
  'MW','PAYE','monthly','2025-12-30',null,
  '{"currency":"MWK","bands":[{"up_to":170000,"rate":0},{"up_to":1570000,"rate":0.30},{"up_to":10000000,"rate":0.35},{"up_to":null,"rate":0.40}]}'::jsonb,
  'https://www.mra.mw/admin/storage/download_files/1767182853_NEW%20TAX%20MEASURES.pdf',
  current_date
) on conflict (jurisdiction,rule_code,pay_frequency,effective_from) do update
set rule_config=excluded.rule_config,source_url=excluded.source_url,verified_at=excluded.verified_at;

create table public.school_staff_compensation (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  membership_id uuid not null,
  monthly_basic_salary numeric(14,2) not null check (monthly_basic_salary>0 and monthly_basic_salary<=100000000000),
  currency text not null default 'MWK' check (currency='MWK'),
  effective_from date not null,
  effective_to date,
  is_active boolean not null default true,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint school_staff_compensation_dates check (effective_to is null or effective_to>=effective_from),
  constraint school_staff_compensation_staff_fk foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict
);
create index school_staff_compensation_lookup_idx
  on public.school_staff_compensation(school_id,membership_id,effective_from desc);

create table public.school_staff_pay_items (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  membership_id uuid not null,
  item_name text not null check (length(btrim(item_name)) between 2 and 100),
  item_type text not null check (item_type in ('allowance','employee_deduction','employer_contribution')),
  amount numeric(14,2) not null check (amount>0 and amount<=100000000000),
  taxable boolean not null default false,
  effective_from date not null,
  effective_to date,
  is_active boolean not null default true,
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_staff_pay_items_dates check (effective_to is null or effective_to>=effective_from),
  constraint school_staff_pay_items_taxable_type check (not taxable or item_type='allowance'),
  constraint school_staff_pay_items_staff_fk foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict
);
create index school_staff_pay_items_lookup_idx
  on public.school_staff_pay_items(school_id,membership_id,is_active,effective_from);

create table public.school_payroll_runs (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  status text not null default 'draft' check (status in ('draft','approved','paid','void')),
  currency text not null default 'MWK' check (currency='MWK'),
  employee_count integer not null default 0 check (employee_count>=0),
  total_gross numeric(16,2) not null default 0,
  total_paye numeric(16,2) not null default 0,
  total_employee_deductions numeric(16,2) not null default 0,
  total_net numeric(16,2) not null default 0,
  total_employer_contributions numeric(16,2) not null default 0,
  created_by uuid not null references public.users(id) on delete restrict,
  approved_by uuid references public.users(id) on delete restrict,
  approved_at timestamptz,
  paid_by uuid references public.users(id) on delete restrict,
  paid_at timestamptz,
  payment_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_payroll_runs_period_check check (
    period_start=date_trunc('month',period_start)::date
    and period_end=(period_start+interval '1 month - 1 day')::date
  ),
  constraint school_payroll_runs_approval_state check (
    (status in ('draft','void') and approved_by is null and approved_at is null and paid_by is null and paid_at is null)
    or (status='approved' and approved_by is not null and approved_at is not null and paid_by is null and paid_at is null)
    or (status='paid' and approved_by is not null and approved_at is not null and paid_by is not null and paid_at is not null)
  ),
  constraint school_payroll_runs_period_unique unique (school_id,period_start),
  constraint school_payroll_runs_school_id_id_unique unique (school_id,id)
);
create index school_payroll_runs_school_period_idx on public.school_payroll_runs(school_id,period_start desc);

create table public.school_payroll_run_lines (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  payroll_run_id uuid not null,
  membership_id uuid not null,
  staff_name_snapshot text not null,
  employee_number_snapshot text,
  job_title_snapshot text,
  basic_salary numeric(14,2) not null,
  allowances numeric(14,2) not null,
  taxable_pay numeric(14,2) not null,
  paye numeric(14,2) not null,
  employee_deductions numeric(14,2) not null,
  employer_contributions numeric(14,2) not null,
  gross_pay numeric(14,2) not null,
  net_pay numeric(14,2) not null,
  calculation_details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint school_payroll_run_lines_run_fk foreign key (school_id,payroll_run_id)
    references public.school_payroll_runs(school_id,id) on delete restrict,
  constraint school_payroll_run_lines_staff_fk foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict,
  constraint school_payroll_run_lines_staff_unique unique (payroll_run_id,membership_id)
);
create index school_payroll_run_lines_lookup_idx on public.school_payroll_run_lines(school_id,payroll_run_id);

alter table public.school_staff_compensation enable row level security;
alter table public.school_staff_pay_items enable row level security;
alter table public.school_payroll_runs enable row level security;
alter table public.school_payroll_run_lines enable row level security;
revoke all on public.school_staff_compensation,public.school_staff_pay_items,
  public.school_payroll_runs,public.school_payroll_run_lines from public,anon,authenticated,service_role;

create trigger school_staff_pay_items_set_updated_at
before update on public.school_staff_pay_items
for each row execute function public.set_updated_at();

create trigger school_payroll_runs_set_updated_at
before update on public.school_payroll_runs
for each row execute function public.set_updated_at();

create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $function$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write','staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage','staff:payroll:approve']::text[]
    when 'school_admin' then array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read','notices:read','notices:write','staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage','staff:payroll:approve']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read','notices:read','notices:write','staff:read','staff:leave:request']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write','notices:read','staff:read','staff:leave:request']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$function$;
revoke all on function private.school_role_permissions(text) from public,anon,authenticated;

create or replace function private.calculate_malawi_monthly_paye(p_taxable_pay numeric,p_period_start date)
returns numeric
language plpgsql
stable
security definer
set search_path to public,pg_temp
as $function$
declare
  bands jsonb;
  band jsonb;
  lower_bound numeric:=0;
  upper_bound numeric;
  taxable_slice numeric;
  total_tax numeric:=0;
  rate numeric;
begin
  if p_taxable_pay is null or p_taxable_pay<0 then raise exception 'Taxable pay must be zero or greater'; end if;
  select r.rule_config->'bands' into bands
  from public.payroll_statutory_rules r
  where r.jurisdiction='MW' and r.rule_code='PAYE' and r.pay_frequency='monthly'
    and r.effective_from<=p_period_start and (r.effective_to is null or r.effective_to>=p_period_start)
  order by r.effective_from desc limit 1;
  if bands is null or jsonb_typeof(bands)<>'array' then
    raise exception 'No verified Malawi PAYE rule is configured for this payroll period';
  end if;
  for band in select value from jsonb_array_elements(bands) loop
    upper_bound:=nullif(band->>'up_to','')::numeric;
    rate:=(band->>'rate')::numeric;
    if rate<0 or rate>1 then raise exception 'Invalid PAYE rate configuration'; end if;
    if upper_bound is null then
      taxable_slice:=greatest(0,p_taxable_pay-lower_bound);
    else
      taxable_slice:=greatest(0,least(p_taxable_pay,upper_bound)-lower_bound);
    end if;
    total_tax:=total_tax+(taxable_slice*rate);
    if upper_bound is null or p_taxable_pay<=upper_bound then exit; end if;
    lower_bound:=upper_bound;
  end loop;
  return round(total_tax,2);
end;
$function$;
revoke all on function private.calculate_malawi_monthly_paye(numeric,date) from public,anon,authenticated;

create or replace function public.get_school_payroll_staff(p_school_id uuid)
returns table (
  membership_id uuid,user_id uuid,full_name text,email text,employee_number text,
  job_title text,employment_status text,monthly_basic_salary numeric,
  compensation_effective_from date,compensation_effective_to date
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  return query
  select m.id,m.user_id,u.full_name,u.email,p.employee_number,p.job_title,p.employment_status,
    c.monthly_basic_salary,c.effective_from,c.effective_to
  from public.school_memberships m
  join public.users u on u.id=m.user_id and u.status='active'
  join public.school_staff_profiles p on p.school_id=m.school_id and p.membership_id=m.id
  left join lateral (
    select sc.monthly_basic_salary,sc.effective_from,sc.effective_to
    from public.school_staff_compensation sc
    where sc.school_id=m.school_id and sc.membership_id=m.id and sc.is_active
      and sc.effective_from<=current_date and (sc.effective_to is null or sc.effective_to>=current_date)
    order by sc.effective_from desc limit 1
  ) c on true
  where m.school_id=p_school_id and m.status='active'
    and p.employment_status in ('active','on_leave')
  order by u.full_name;
end;
$function$;

create or replace function public.get_school_staff_compensation_history(p_school_id uuid,p_membership_id uuid)
returns table(id uuid,monthly_basic_salary numeric,effective_from date,effective_to date,is_active boolean,created_at timestamptz)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  if not exists(select 1 from public.school_staff_profiles p where p.school_id=p_school_id and p.membership_id=p_membership_id) then
    raise exception 'Staff member was not found in this school';
  end if;
  return query select c.id,c.monthly_basic_salary,c.effective_from,c.effective_to,
    (c.is_active and (c.effective_to is null or c.effective_to>=current_date)),c.created_at
  from public.school_staff_compensation c
  where c.school_id=p_school_id and c.membership_id=p_membership_id
  order by c.effective_from desc,c.created_at desc;
end;
$function$;

create or replace function public.save_school_staff_compensation(
  p_school_id uuid,p_membership_id uuid,p_monthly_basic_salary numeric,p_effective_from date,p_effective_to date default null
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; new_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to manage payroll compensation';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_monthly_basic_salary is null or p_monthly_basic_salary<=0 or p_monthly_basic_salary>100000000000
    or p_effective_from is null or (p_effective_to is not null and p_effective_to<p_effective_from) then
    raise exception 'Enter a valid salary and effective date range';
  end if;
  if not exists(select 1 from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id
    where p.school_id=p_school_id and p.membership_id=p_membership_id
      and p.employment_status in ('active','on_leave') and m.status='active') then
    raise exception 'Select an active staff member in this school';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_membership_id::text||':compensation',0));
  -- Close a prior open-ended rate when a later rate is added; preserve history.
  update public.school_staff_compensation c
    set effective_to=p_effective_from-1
    where c.school_id=p_school_id and c.membership_id=p_membership_id and c.is_active
      and (c.effective_to is null or c.effective_to>=p_effective_from)
      and c.effective_from<p_effective_from;
  if exists(select 1 from public.school_staff_compensation c
    where c.school_id=p_school_id and c.membership_id=p_membership_id and c.is_active
      and daterange(c.effective_from,c.effective_to,'[]') && daterange(p_effective_from,p_effective_to,'[]')) then
    raise exception 'This salary period overlaps an existing compensation record. Choose a non-overlapping effective date.';
  end if;
  insert into public.school_staff_compensation(school_id,membership_id,monthly_basic_salary,effective_from,effective_to,created_by)
  values(p_school_id,p_membership_id,p_monthly_basic_salary,p_effective_from,p_effective_to,actor_id)
  returning id into new_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.compensation.created','school_staff_compensation',new_id,
    jsonb_build_object('membership_id',p_membership_id,'effective_from',p_effective_from,'currency','MWK'));
  return new_id;
end;
$function$;

create or replace function public.get_school_staff_pay_items(p_school_id uuid,p_membership_id uuid)
returns table(id uuid,item_name text,item_type text,amount numeric,taxable boolean,effective_from date,effective_to date,is_active boolean)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  if not exists(select 1 from public.school_staff_profiles p where p.school_id=p_school_id and p.membership_id=p_membership_id) then
    raise exception 'Staff member was not found in this school';
  end if;
  return query select i.id,i.item_name,i.item_type,i.amount,i.taxable,i.effective_from,i.effective_to,i.is_active
  from public.school_staff_pay_items i where i.school_id=p_school_id and i.membership_id=p_membership_id
  order by i.is_active desc,i.effective_from desc,i.item_name;
end;
$function$;

create or replace function public.save_school_staff_pay_item(
  p_school_id uuid,p_membership_id uuid,p_item_id uuid,p_item_name text,p_item_type text,
  p_amount numeric,p_taxable boolean,p_effective_from date,p_effective_to date,p_is_active boolean
)
returns uuid
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; result_id uuid; clean_name text:=nullif(btrim(coalesce(p_item_name,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to manage payroll compensation';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if not exists(select 1 from public.school_staff_profiles p where p.school_id=p_school_id and p.membership_id=p_membership_id) then
    raise exception 'Staff member was not found in this school';
  end if;
  if clean_name is null or length(clean_name)>100 or p_item_type not in ('allowance','employee_deduction','employer_contribution')
    or p_amount is null or p_amount<=0 or p_amount>100000000000
    or p_effective_from is null or (p_effective_to is not null and p_effective_to<p_effective_from)
    or (coalesce(p_taxable,false) and p_item_type<>'allowance') then
    raise exception 'Enter valid payroll item details';
  end if;
  if p_item_id is null then
    insert into public.school_staff_pay_items(school_id,membership_id,item_name,item_type,amount,taxable,effective_from,effective_to,is_active,created_by,updated_by)
    values(p_school_id,p_membership_id,clean_name,p_item_type,p_amount,coalesce(p_taxable,false),p_effective_from,p_effective_to,coalesce(p_is_active,true),actor_id,actor_id)
    returning id into result_id;
  else
    update public.school_staff_pay_items set item_name=clean_name,item_type=p_item_type,amount=p_amount,
      taxable=coalesce(p_taxable,false),effective_from=p_effective_from,effective_to=p_effective_to,
      is_active=coalesce(p_is_active,true),updated_by=actor_id
    where id=p_item_id and school_id=p_school_id and membership_id=p_membership_id
    returning id into result_id;
    if result_id is null then raise exception 'Payroll item was not found for this staff member'; end if;
  end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.pay_item.saved','school_staff_pay_item',result_id,
    jsonb_build_object('membership_id',p_membership_id,'item_type',p_item_type,'effective_from',p_effective_from));
  return result_id;
end;
$function$;

create or replace function public.get_school_payroll_runs(p_school_id uuid)
returns table(id uuid,period_start date,period_end date,status text,employee_count integer,
  total_gross numeric,total_paye numeric,total_employee_deductions numeric,total_net numeric,
  total_employer_contributions numeric,created_at timestamptz,approved_at timestamptz,paid_at timestamptz)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  return query select r.id,r.period_start,r.period_end,r.status,r.employee_count,r.total_gross,r.total_paye,
    r.total_employee_deductions,r.total_net,r.total_employer_contributions,r.created_at,r.approved_at,r.paid_at
  from public.school_payroll_runs r where r.school_id=p_school_id order by r.period_start desc;
end;
$function$;

create or replace function public.get_school_payroll_run_lines(p_school_id uuid,p_run_id uuid)
returns table(membership_id uuid,staff_name text,employee_number text,job_title text,basic_salary numeric,
  allowances numeric,taxable_pay numeric,paye numeric,employee_deductions numeric,employer_contributions numeric,
  gross_pay numeric,net_pay numeric,calculation_details jsonb)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:read') then
    raise exception 'You do not have permission to view payroll records';
  end if;
  if not exists(select 1 from public.school_payroll_runs r where r.id=p_run_id and r.school_id=p_school_id) then
    raise exception 'Payroll run was not found in this school';
  end if;
  return query select l.membership_id,l.staff_name_snapshot,l.employee_number_snapshot,l.job_title_snapshot,
    l.basic_salary,l.allowances,l.taxable_pay,l.paye,l.employee_deductions,l.employer_contributions,
    l.gross_pay,l.net_pay,l.calculation_details
  from public.school_payroll_run_lines l where l.school_id=p_school_id and l.payroll_run_id=p_run_id
  order by l.staff_name_snapshot;
end;
$function$;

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
  if exists(select 1 from public.school_payroll_runs r where r.school_id=p_school_id and r.period_start=p_period_start) then
    raise exception 'A payroll run already exists for this month';
  end if;
  select count(*) into missing_count
  from public.school_staff_profiles p
  join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id and m.status='active'
  where p.school_id=p_school_id and p.employment_status in ('active','on_leave')
    and (p.start_date is null or p.start_date<=period_end)
    and (p.end_date is null or p.end_date>=p_period_start)
    and not exists(
      select 1 from public.school_staff_compensation c
      where c.school_id=p_school_id and c.membership_id=p.membership_id and c.is_active
        and c.effective_from<=period_end and (c.effective_to is null or c.effective_to>=p_period_start)
    );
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
      u.full_name,c.monthly_basic_salary,c.effective_from as comp_from,c.effective_to as comp_to,
      greatest(p_period_start,coalesce(p.start_date,p_period_start),c.effective_from) as active_from,
      least(period_end,coalesce(p.end_date,period_end),coalesce(c.effective_to,period_end)) as active_to
    from public.school_staff_profiles p
    join public.school_memberships m on m.id=p.membership_id and m.school_id=p.school_id and m.status='active'
    join public.users u on u.id=m.user_id and u.status='active'
    join lateral (
      select sc.monthly_basic_salary,sc.effective_from,sc.effective_to
      from public.school_staff_compensation sc
      where sc.school_id=p_school_id and sc.membership_id=p.membership_id and sc.is_active
        and sc.effective_from<=period_end and (sc.effective_to is null or sc.effective_to>=p_period_start)
      order by sc.effective_from desc limit 1
    ) c on true
    where p.school_id=p_school_id and p.employment_status in ('active','on_leave')
      and (p.start_date is null or p.start_date<=period_end)
      and (p.end_date is null or p.end_date>=p_period_start)
  ), calculations as (
    select s.*,
      round(s.monthly_basic_salary * (s.active_to-s.active_from+1)::numeric / extract(day from period_end)::numeric,2) as basic_amount,
      coalesce(items.allowances,0)::numeric(14,2) as allowances,
      coalesce(items.taxable_allowances,0)::numeric(14,2) as taxable_allowances,
      coalesce(items.employee_deductions,0)::numeric(14,2) as employee_deductions,
      coalesce(items.employer_contributions,0)::numeric(14,2) as employer_contributions,
      coalesce(items.details,'[]'::jsonb) as item_details
    from staff_rows s
    left join lateral (
      select
        round(sum(case when i.item_type='allowance' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as allowances,
        round(sum(case when i.item_type='allowance' and i.taxable then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as taxable_allowances,
        round(sum(case when i.item_type='employee_deduction' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employee_deductions,
        round(sum(case when i.item_type='employer_contribution' then i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric else 0 end),2) as employer_contributions,
        jsonb_agg(jsonb_build_object('name',i.item_name,'type',i.item_type,'amount',
          round(i.amount * greatest(0,least(period_end,coalesce(i.effective_to,period_end),s.active_to)-greatest(p_period_start,i.effective_from,s.active_from)+1)::numeric / extract(day from period_end)::numeric,2),
          'taxable',i.taxable)) filter(where i.id is not null) as details
      from public.school_staff_pay_items i
      where i.school_id=p_school_id and i.membership_id=s.membership_id and i.is_active
        and i.effective_from<=period_end and (i.effective_to is null or i.effective_to>=p_period_start)
    ) items on true
  )
  select p_school_id,run_id,c.membership_id,c.full_name,c.employee_number,c.job_title,
    c.basic_amount,c.allowances,
    round(c.basic_amount+c.taxable_allowances,2),
    private.calculate_malawi_monthly_paye(round(c.basic_amount+c.taxable_allowances,2),p_period_start),
    c.employee_deductions,c.employer_contributions,
    round(c.basic_amount+c.allowances,2),
    round(c.basic_amount+c.allowances-c.employee_deductions-private.calculate_malawi_monthly_paye(round(c.basic_amount+c.taxable_allowances,2),p_period_start),2),
    jsonb_build_object('currency','MWK','period_start',p_period_start,'period_end',period_end,
      'pay_items',c.item_details,'paye_rule_effective_from','2025-12-30',
      'paye_taxable_pay',round(c.basic_amount+c.taxable_allowances,2))
  from calculations c;

  if not exists(select 1 from public.school_payroll_run_lines l where l.school_id=p_school_id and l.payroll_run_id=run_id) then
    raise exception 'No eligible staff members with configured compensation were found for this payroll month';
  end if;

  update public.school_payroll_runs r set
    employee_count=(select count(*) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),
    total_gross=coalesce((select sum(l.gross_pay) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
    total_paye=coalesce((select sum(l.paye) from public.school_payroll_run_lines l where l.payroll_run_id=run_id),0),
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

create or replace function public.approve_school_payroll_run(p_school_id uuid,p_run_id uuid)
returns void
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; creator_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:approve') then
    raise exception 'You do not have permission to approve payroll';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  select r.created_by into creator_id from public.school_payroll_runs r
    where r.id=p_run_id and r.school_id=p_school_id and r.status='draft' for update;
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if creator_id is null then raise exception 'Draft payroll run was not found'; end if;
  if creator_id=actor_id then raise exception 'Payroll must be approved by a different authorised user than the person who prepared it'; end if;
  update public.school_payroll_runs set status='approved',approved_by=actor_id,approved_at=now()
    where id=p_run_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.approved','school_payroll_run',p_run_id,'{}'::jsonb);
end;
$function$;

create or replace function public.mark_school_payroll_run_paid(p_school_id uuid,p_run_id uuid,p_payment_reference text)
returns void
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; clean_reference text:=nullif(btrim(coalesce(p_payment_reference,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to record payroll payment';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if clean_reference is null or length(clean_reference)>120 then raise exception 'Enter a payment reference'; end if;
  update public.school_payroll_runs set status='paid',paid_by=actor_id,paid_at=now(),payment_reference=clean_reference
  where id=p_run_id and school_id=p_school_id and status='approved';
  if not found then raise exception 'Only an approved payroll run can be marked as paid'; end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.paid','school_payroll_run',p_run_id,
    jsonb_build_object('payment_reference',clean_reference));
end;
$function$;

create or replace function public.void_school_payroll_run(p_school_id uuid,p_run_id uuid,p_reason text)
returns void
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; clean_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:payroll:manage') then
    raise exception 'You do not have permission to void payroll';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if length(clean_reason)<5 or length(clean_reason)>500 then raise exception 'Provide a reason for voiding this payroll run'; end if;
  update public.school_payroll_runs set status='void'
  where id=p_run_id and school_id=p_school_id and status='draft';
  if not found then raise exception 'Only draft payroll runs can be voided'; end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.payroll.run.voided','school_payroll_run',p_run_id,jsonb_build_object('reason',clean_reason));
end;
$function$;

revoke all on function public.get_school_payroll_staff(uuid) from public,anon;
revoke all on function public.get_school_staff_compensation_history(uuid,uuid) from public,anon;
revoke all on function public.save_school_staff_compensation(uuid,uuid,numeric,date,date) from public,anon;
revoke all on function public.get_school_staff_pay_items(uuid,uuid) from public,anon;
revoke all on function public.save_school_staff_pay_item(uuid,uuid,uuid,text,text,numeric,boolean,date,date,boolean) from public,anon;
revoke all on function public.get_school_payroll_runs(uuid) from public,anon;
revoke all on function public.get_school_payroll_run_lines(uuid,uuid) from public,anon;
revoke all on function public.create_school_payroll_run(uuid,date) from public,anon;
revoke all on function public.approve_school_payroll_run(uuid,uuid) from public,anon;
revoke all on function public.mark_school_payroll_run_paid(uuid,uuid,text) from public,anon;
revoke all on function public.void_school_payroll_run(uuid,uuid,text) from public,anon;
grant execute on function public.get_school_payroll_staff(uuid) to authenticated;
grant execute on function public.get_school_staff_compensation_history(uuid,uuid) to authenticated;
grant execute on function public.save_school_staff_compensation(uuid,uuid,numeric,date,date) to authenticated;
grant execute on function public.get_school_staff_pay_items(uuid,uuid) to authenticated;
grant execute on function public.save_school_staff_pay_item(uuid,uuid,uuid,text,text,numeric,boolean,date,date,boolean) to authenticated;
grant execute on function public.get_school_payroll_runs(uuid) to authenticated;
grant execute on function public.get_school_payroll_run_lines(uuid,uuid) to authenticated;
grant execute on function public.create_school_payroll_run(uuid,date) to authenticated;
grant execute on function public.approve_school_payroll_run(uuid,uuid) to authenticated;
grant execute on function public.mark_school_payroll_run_paid(uuid,uuid,text) to authenticated;
grant execute on function public.void_school_payroll_run(uuid,uuid,text) to authenticated;
