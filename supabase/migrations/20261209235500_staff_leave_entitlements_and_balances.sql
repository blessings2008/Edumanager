-- Configurable school leave policies, year settings, immutable balance ledger and enforcement.
create table public.school_staff_leave_year_settings (
  school_id uuid primary key references public.schools(id) on delete cascade,
  year_start_month smallint not null default 1 check (year_start_month between 1 and 12),
  year_start_day smallint not null default 1 check (year_start_day between 1 and 31),
  updated_by uuid not null references public.users(id) on delete restrict,
  updated_at timestamptz not null default now()
);

create table public.school_staff_leave_policies (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  leave_type text not null check (leave_type in ('annual','sick','compassionate','unpaid','maternity','paternity','other')),
  is_active boolean not null default true,
  is_paid boolean not null default true,
  annual_entitlement numeric(7,2) not null default 0 check (annual_entitlement >= 0 and annual_entitlement <= 366),
  accrual_method text not null default 'upfront' check (accrual_method in ('upfront','monthly')),
  count_weekends boolean not null default false,
  carry_forward_limit numeric(7,2) not null default 0 check (carry_forward_limit >= 0 and carry_forward_limit <= 366),
  carry_forward_expiry_months smallint not null default 0 check (carry_forward_expiry_months between 0 and 24),
  allow_negative_balance boolean not null default false,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_staff_leave_policies_school_type_unique unique (school_id,leave_type),
  constraint school_staff_leave_policies_unpaid_zero_entitlement check (is_paid or annual_entitlement=0)
);

create table public.school_staff_leave_balance_transactions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  membership_id uuid not null,
  leave_type text not null check (leave_type in ('annual','sick','compassionate','unpaid','maternity','paternity','other')),
  leave_year_start date not null,
  transaction_type text not null check (transaction_type in ('opening_grant','adjustment','carry_forward','leave_deduction','leave_reversal')),
  quantity numeric(7,2) not null check (quantity <> 0 and quantity between -366 and 366),
  source_request_id uuid,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint school_staff_leave_balance_transactions_membership_fk
    foreign key (school_id,membership_id)
    references public.school_memberships(school_id,id) on delete restrict,
  constraint school_staff_leave_balance_transactions_request_fk
    foreign key (school_id,source_request_id)
    references public.school_staff_leave_requests(school_id,id) on delete restrict
);
create index school_staff_leave_balance_transactions_lookup_idx
  on public.school_staff_leave_balance_transactions(school_id,membership_id,leave_type,leave_year_start);
create unique index school_staff_leave_balance_request_deduction_unique_idx
  on public.school_staff_leave_balance_transactions(source_request_id)
  where transaction_type='leave_deduction' and source_request_id is not null;
create unique index school_staff_leave_balance_carry_forward_unique_idx
  on public.school_staff_leave_balance_transactions(school_id,membership_id,leave_type,leave_year_start)
  where transaction_type='carry_forward';

alter table public.school_staff_leave_year_settings enable row level security;
alter table public.school_staff_leave_policies enable row level security;
alter table public.school_staff_leave_balance_transactions enable row level security;
revoke all on public.school_staff_leave_year_settings,public.school_staff_leave_policies,
  public.school_staff_leave_balance_transactions from public,anon,authenticated,service_role;

create or replace function private.staff_leave_year_start(p_school_id uuid,p_date date)
returns date
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
declare
  start_month integer;
  start_day integer;
  candidate date;
  year_value integer;
  month_value integer;
  day_value integer;
begin
  select s.year_start_month,s.year_start_day into start_month,start_day
  from public.school_staff_leave_year_settings s where s.school_id=p_school_id;
  start_month:=coalesce(start_month,1);
  start_day:=coalesce(start_day,1);
  year_value:=extract(year from p_date)::integer;
  month_value:=start_month;
  day_value:=least(start_day,extract(day from (date_trunc('month',make_date(year_value,month_value,1)) + interval '1 month - 1 day'))::integer);
  candidate:=make_date(year_value,month_value,day_value);
  if p_date<candidate then
    year_value:=year_value-1;
    day_value:=least(start_day,extract(day from (date_trunc('month',make_date(year_value,month_value,1)) + interval '1 month - 1 day'))::integer);
    candidate:=make_date(year_value,month_value,day_value);
  end if;
  return candidate;
end;
$function$;
revoke all on function private.staff_leave_year_start(uuid,date) from public,anon,authenticated;

create or replace function private.staff_leave_days(p_start date,p_end date,p_count_weekends boolean)
returns numeric
language sql
immutable
set search_path to pg_catalog
as $function$
  select count(*)::numeric
  from generate_series(p_start,p_end,interval '1 day') d
  where p_count_weekends or extract(isodow from d)<6;
$function$;
revoke all on function private.staff_leave_days(date,date,boolean) from public,anon,authenticated;

create or replace function private.ensure_staff_leave_carry_forward(
  p_school_id uuid,p_membership_id uuid,p_leave_type text,p_year_start date,p_actor_id uuid
)
returns void language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare policy_row public.school_staff_leave_policies%rowtype; prior_start date; remaining numeric; carry_days numeric; tx_id uuid;
begin
  select * into policy_row from public.school_staff_leave_policies p
  where p.school_id=p_school_id and p.leave_type=p_leave_type and p.is_active and p.is_paid;
  if not found or policy_row.carry_forward_limit<=0 then return; end if;
  if exists(select 1 from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
    and t.membership_id=p_membership_id and t.leave_type=p_leave_type and t.leave_year_start=p_year_start
    and t.transaction_type='carry_forward') then return; end if;
  if policy_row.carry_forward_expiry_months>0 and current_date>
    (p_year_start + interval '1 month'*policy_row.carry_forward_expiry_months)::date then return; end if;
  prior_start:=(p_year_start-interval '1 year')::date;
  select greatest(0,policy_row.annual_entitlement+coalesce(sum(t.quantity),0)) into remaining
  from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
    and t.membership_id=p_membership_id and t.leave_type=p_leave_type and t.leave_year_start=prior_start;
  carry_days:=least(policy_row.carry_forward_limit,coalesce(remaining,policy_row.annual_entitlement));
  if carry_days>0 then
    insert into public.school_staff_leave_balance_transactions(
      school_id,membership_id,leave_type,leave_year_start,transaction_type,quantity,reason,created_by
    ) values(p_school_id,p_membership_id,p_leave_type,p_year_start,'carry_forward',carry_days,
      'Automatic carry-forward under school leave policy',p_actor_id) on conflict do nothing returning id into tx_id;
    if tx_id is not null then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,p_actor_id,'school.staff.leave.carry_forward.created','school_staff_leave_balance_transaction',tx_id,
        jsonb_build_object('membership_id',p_membership_id,'leave_type',p_leave_type,'quantity',carry_days,'leave_year_start',p_year_start));
    end if;
  end if;
end;
$function$;
revoke all on function private.ensure_staff_leave_carry_forward(uuid,uuid,text,date,uuid) from public,anon,authenticated;

create or replace function private.staff_leave_balance(
  p_school_id uuid,p_membership_id uuid,p_leave_type text,p_year_start date,p_as_of date,p_exclude_request uuid default null
)
returns numeric language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
declare policy_row public.school_staff_leave_policies%rowtype; earned numeric:=0; credits numeric:=0; reserved numeric:=0; months_earned integer;
begin
  select * into policy_row from public.school_staff_leave_policies p where p.school_id=p_school_id
    and p.leave_type=p_leave_type and p.is_active and p.is_paid;
  if not found then return null; end if;
  if policy_row.accrual_method='upfront' then earned:=policy_row.annual_entitlement;
  else
    months_earned:=greatest(0,least(12,
      extract(year from age(date_trunc('month',p_as_of),date_trunc('month',p_year_start)))::integer*12
      +extract(month from age(date_trunc('month',p_as_of),date_trunc('month',p_year_start)))::integer+1));
    earned:=round(policy_row.annual_entitlement*months_earned/12.0,2);
  end if;
  select coalesce(sum(case
    when t.transaction_type='carry_forward'
      and policy_row.carry_forward_expiry_months>0
      and p_as_of>(p_year_start + interval '1 month'*policy_row.carry_forward_expiry_months)::date
    then 0 else t.quantity end),0) into credits
  from public.school_staff_leave_balance_transactions t
  where t.school_id=p_school_id and t.membership_id=p_membership_id
    and t.leave_type=p_leave_type and t.leave_year_start=p_year_start;
  select coalesce(sum(private.staff_leave_days(r.start_date,r.end_date,policy_row.count_weekends)),0) into reserved
  from public.school_staff_leave_requests r where r.school_id=p_school_id and r.membership_id=p_membership_id
    and r.leave_type=p_leave_type and r.status='pending' and r.id is distinct from p_exclude_request
    and private.staff_leave_year_start(p_school_id,r.start_date)=p_year_start;
  return earned+credits-reserved;
end;
$function$;
revoke all on function private.staff_leave_balance(uuid,uuid,text,date,date,uuid) from public,anon,authenticated;

create or replace function public.save_school_staff_leave_policy(
  p_school_id uuid,p_leave_type text,p_is_active boolean,p_is_paid boolean,
  p_annual_entitlement numeric,p_accrual_method text,p_count_weekends boolean,
  p_carry_forward_limit numeric,p_carry_forward_expiry_months integer,p_allow_negative_balance boolean,
  p_year_start_month integer,p_year_start_day integer
)
returns void
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to manage leave policies';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_leave_type not in ('annual','sick','compassionate','unpaid','maternity','paternity','other')
    or p_annual_entitlement is null or p_annual_entitlement<0 or p_annual_entitlement>366
    or p_accrual_method not in ('upfront','monthly')
    or p_carry_forward_limit is null or p_carry_forward_limit<0 or p_carry_forward_limit>366
    or p_carry_forward_expiry_months not between 0 and 24
    or p_year_start_month not between 1 and 12
    or p_year_start_day not between 1 and 31 then
    raise exception 'Enter valid leave policy settings';
  end if;
  if exists(select 1 from public.school_staff_leave_requests r
    where r.school_id=p_school_id and r.leave_type=p_leave_type and r.status='pending')
    and (not p_is_active or not p_is_paid) then
    raise exception 'Resolve pending requests for this leave type before disabling its paid policy';
  end if;
  if exists(
    select 1 from public.school_staff_leave_year_settings y
    where y.school_id=p_school_id
      and (y.year_start_month<>p_year_start_month or y.year_start_day<>p_year_start_day)
  ) and exists(
    select 1 from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
  ) then
    raise exception 'The leave-year boundary cannot be changed after leave balance history exists';
  end if;
  if (not p_is_paid or p_leave_type='unpaid') and p_annual_entitlement<>0 then
    raise exception 'Unpaid leave must have zero annual entitlement';
  end if;
  if p_leave_type='unpaid' and p_is_paid then raise exception 'Unpaid leave cannot be configured as paid leave'; end if;
  if p_is_paid and p_is_active and p_annual_entitlement<=0 then
    raise exception 'An active paid leave policy needs an entitlement greater than zero';
  end if;

  insert into public.school_staff_leave_year_settings(school_id,year_start_month,year_start_day,updated_by)
  values(p_school_id,p_year_start_month,p_year_start_day,actor_id)
  on conflict(school_id) do update set year_start_month=excluded.year_start_month,
    year_start_day=excluded.year_start_day,updated_by=actor_id,updated_at=now();

  insert into public.school_staff_leave_policies(
    school_id,leave_type,is_active,is_paid,annual_entitlement,accrual_method,count_weekends,
    carry_forward_limit,carry_forward_expiry_months,allow_negative_balance,updated_by
  ) values (
    p_school_id,p_leave_type,p_is_active,p_is_paid,case when p_is_paid then p_annual_entitlement else 0 end,
    p_accrual_method,p_count_weekends,p_carry_forward_limit,p_carry_forward_expiry_months,
    p_allow_negative_balance,actor_id
  )
  on conflict(school_id,leave_type) do update set is_active=excluded.is_active,is_paid=excluded.is_paid,
    annual_entitlement=excluded.annual_entitlement,accrual_method=excluded.accrual_method,
    count_weekends=excluded.count_weekends,carry_forward_limit=excluded.carry_forward_limit,
    carry_forward_expiry_months=excluded.carry_forward_expiry_months,
    allow_negative_balance=excluded.allow_negative_balance,updated_by=actor_id,updated_at=now();

  -- Reconcile approved leave that predates policy configuration. The unique
  -- request-deduction index makes this safe to run on every policy save.
  if p_is_paid and p_leave_type<>'unpaid' then
    insert into public.school_staff_leave_balance_transactions(
      school_id,membership_id,leave_type,leave_year_start,transaction_type,quantity,
      source_request_id,reason,created_by
    )
    select r.school_id,r.membership_id,r.leave_type,
      private.staff_leave_year_start(r.school_id,r.start_date),'leave_deduction',
      -private.staff_leave_days(r.start_date,r.end_date,p_count_weekends),r.id,
      'Historical approved leave request',coalesce(r.reviewed_by,actor_id)
    from public.school_staff_leave_requests r
    where r.school_id=p_school_id and r.leave_type=p_leave_type and r.status='approved'
      and private.staff_leave_year_start(r.school_id,r.start_date)=private.staff_leave_year_start(r.school_id,r.end_date)
    on conflict do nothing;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave.policy.updated','school_staff_leave_policy',null,
    jsonb_build_object('leave_type',p_leave_type,'is_active',p_is_active,'is_paid',p_is_paid,
      'annual_entitlement',p_annual_entitlement,'accrual_method',p_accrual_method));
end;
$function$;

create or replace function public.get_school_staff_leave_policies(p_school_id uuid)
returns table(
  leave_type text,is_active boolean,is_paid boolean,annual_entitlement numeric,accrual_method text,
  count_weekends boolean,carry_forward_limit numeric,carry_forward_expiry_months smallint,
  allow_negative_balance boolean,year_start_month smallint,year_start_day smallint
)
language plpgsql stable security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to view leave policies';
  end if;
  return query
  select p.leave_type,p.is_active,p.is_paid,p.annual_entitlement,p.accrual_method,p.count_weekends,
    p.carry_forward_limit,p.carry_forward_expiry_months,p.allow_negative_balance,
    coalesce(y.year_start_month,1::smallint),coalesce(y.year_start_day,1::smallint)
  from public.school_staff_leave_policies p
  left join public.school_staff_leave_year_settings y on y.school_id=p.school_id
  where p.school_id=p_school_id order by p.leave_type;
end;
$function$;

create or replace function public.adjust_school_staff_leave_balance(
  p_school_id uuid,p_membership_id uuid,p_leave_type text,p_quantity numeric,p_reason text
)
returns uuid
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; tx_id uuid; year_start date; clean_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to adjust staff leave balances';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_quantity is null or p_quantity=0 or abs(p_quantity)>366 or length(clean_reason)<3 or length(clean_reason)>500 then
    raise exception 'Enter a valid adjustment and reason';
  end if;
  if not exists(select 1 from public.school_staff_leave_policies p where p.school_id=p_school_id
    and p.leave_type=p_leave_type and p.is_active and p.is_paid) then
    raise exception 'Configure an active paid leave policy first';
  end if;
  if not exists(select 1 from public.school_memberships m where m.id=p_membership_id and m.school_id=p_school_id
    and m.status='active' and m.role in ('school_owner','school_admin','teacher','school_staff','staff')) then
    raise exception 'Select an active staff member in this school';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_membership_id::text||':'||p_leave_type,0));
  year_start:=private.staff_leave_year_start(p_school_id,current_date);
  perform private.ensure_staff_leave_carry_forward(p_school_id,p_membership_id,p_leave_type,year_start,actor_id);
  insert into public.school_staff_leave_balance_transactions(
    school_id,membership_id,leave_type,leave_year_start,transaction_type,quantity,reason,created_by
  ) values(p_school_id,p_membership_id,p_leave_type,year_start,'adjustment',p_quantity,clean_reason,actor_id)
  returning id into tx_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave.balance.adjusted','school_staff_leave_balance_transaction',tx_id,
    jsonb_build_object('membership_id',p_membership_id,'leave_type',p_leave_type,'quantity',p_quantity,'reason',clean_reason));
  return tx_id;
end;
$function$;

create or replace function public.get_my_staff_leave_balances(p_school_id uuid)
returns table(leave_type text,leave_year_start date,annual_entitlement numeric,earned numeric,adjustments numeric,
  used numeric,pending numeric,available numeric,accrual_method text)
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; member_id uuid; policy_row record; year_start date; earned_value numeric;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:leave:request') then
    raise exception 'You do not have permission to view your leave balances';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  select m.id into member_id from public.school_memberships m where m.school_id=p_school_id
    and m.user_id=actor_id and m.status='active' and m.role in ('school_owner','school_admin','teacher','school_staff','staff');
  if member_id is null then raise exception 'An active staff membership is required'; end if;
  year_start:=private.staff_leave_year_start(p_school_id,current_date);
  for policy_row in select p.* from public.school_staff_leave_policies p
    where p.school_id=p_school_id and p.is_active and p.is_paid order by p.leave_type
  loop
    perform private.ensure_staff_leave_carry_forward(p_school_id,member_id,policy_row.leave_type,year_start,actor_id);
    earned_value:=case when policy_row.accrual_method='upfront' then policy_row.annual_entitlement
      else round(policy_row.annual_entitlement*greatest(0,least(12,
        extract(year from age(date_trunc('month',current_date),date_trunc('month',year_start)))::integer*12
        +extract(month from age(date_trunc('month',current_date),date_trunc('month',year_start)))::integer+1))/12.0,2) end;
    return query select policy_row.leave_type,year_start,policy_row.annual_entitlement,earned_value,
      coalesce((select sum(t.quantity) from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
        and t.membership_id=member_id and t.leave_type=policy_row.leave_type and t.leave_year_start=year_start
        and t.transaction_type in ('adjustment','carry_forward','opening_grant')),0),
      coalesce((select -sum(t.quantity) from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
        and t.membership_id=member_id and t.leave_type=policy_row.leave_type and t.leave_year_start=year_start
        and t.transaction_type='leave_deduction'),0),
      coalesce((select sum(private.staff_leave_days(r.start_date,r.end_date,policy_row.count_weekends)) from public.school_staff_leave_requests r
        where r.school_id=p_school_id and r.membership_id=member_id and r.leave_type=policy_row.leave_type
        and r.status='pending' and private.staff_leave_year_start(p_school_id,r.start_date)=year_start),0),
      private.staff_leave_balance(p_school_id,member_id,policy_row.leave_type,year_start,current_date,null),
      policy_row.accrual_method;
  end loop;
end;
$function$;

create or replace function public.get_school_staff_leave_balances(p_school_id uuid)
returns table(membership_id uuid,staff_name text,employee_number text,leave_type text,leave_year_start date,
  annual_entitlement numeric,earned numeric,adjustments numeric,used numeric,pending numeric,available numeric,accrual_method text)
language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; policy_row record; member_row record; year_start date; earned_value numeric;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to view school leave balances';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  year_start:=private.staff_leave_year_start(p_school_id,current_date);
  for member_row in
    select m.id,u.full_name,p.employee_number from public.school_memberships m
    join public.users u on u.id=m.user_id and u.status='active'
    left join public.school_staff_profiles p on p.school_id=m.school_id and p.membership_id=m.id
    where m.school_id=p_school_id and m.status='active'
      and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
    order by u.full_name
  loop
    for policy_row in select p.* from public.school_staff_leave_policies p
      where p.school_id=p_school_id and p.is_active and p.is_paid order by p.leave_type
    loop
      perform private.ensure_staff_leave_carry_forward(p_school_id,member_row.id,policy_row.leave_type,year_start,actor_id);
      earned_value:=case when policy_row.accrual_method='upfront' then policy_row.annual_entitlement
        else round(policy_row.annual_entitlement*greatest(0,least(12,
          extract(year from age(date_trunc('month',current_date),date_trunc('month',year_start)))::integer*12
          +extract(month from age(date_trunc('month',current_date),date_trunc('month',year_start)))::integer+1))/12.0,2) end;
      return query select member_row.id,member_row.full_name,member_row.employee_number,policy_row.leave_type,year_start,
        policy_row.annual_entitlement,earned_value,
        coalesce((select sum(t.quantity) from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
          and t.membership_id=member_row.id and t.leave_type=policy_row.leave_type and t.leave_year_start=year_start
          and t.transaction_type in ('adjustment','carry_forward','opening_grant')),0),
        coalesce((select -sum(t.quantity) from public.school_staff_leave_balance_transactions t where t.school_id=p_school_id
          and t.membership_id=member_row.id and t.leave_type=policy_row.leave_type and t.leave_year_start=year_start
          and t.transaction_type='leave_deduction'),0),
        coalesce((select sum(private.staff_leave_days(r.start_date,r.end_date,policy_row.count_weekends)) from public.school_staff_leave_requests r
          where r.school_id=p_school_id and r.membership_id=member_row.id and r.leave_type=policy_row.leave_type
          and r.status='pending' and private.staff_leave_year_start(p_school_id,r.start_date)=year_start),0),
        private.staff_leave_balance(p_school_id,member_row.id,policy_row.leave_type,year_start,current_date,null),
        policy_row.accrual_method;
    end loop;
  end loop;
end;
$function$;

-- Replace request submission so paid leave requests reserve and cannot exceed the available balance.
create or replace function public.submit_staff_leave_request(
  p_school_id uuid,p_leave_type text,p_start_date date,p_end_date date,p_reason text
)
returns uuid language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; actor_membership_id uuid; request_id uuid; year_start date;
  policy_row public.school_staff_leave_policies%rowtype; requested_days numeric; available numeric;
  clean_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'staff:leave:request') then
    raise exception 'You do not have permission to submit staff leave requests';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  select m.id into actor_membership_id from public.school_memberships m where m.school_id=p_school_id
    and m.user_id=actor_id and m.status='active' and m.role in ('school_owner','school_admin','teacher','school_staff','staff');
  if actor_membership_id is null then raise exception 'An active school staff membership is required'; end if;
  if p_leave_type not in ('annual','sick','compassionate','unpaid','maternity','paternity','other')
    or p_start_date is null or p_end_date is null or p_end_date<p_start_date
    or length(clean_reason)<5 or length(clean_reason)>1000 then
    raise exception 'Enter valid leave details';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||actor_membership_id::text||':'||p_leave_type,0));
  if exists(select 1 from public.school_staff_leave_requests r where r.school_id=p_school_id
    and r.membership_id=actor_membership_id and r.status in ('pending','approved')
    and daterange(r.start_date,r.end_date,'[]') && daterange(p_start_date,p_end_date,'[]')) then
    raise exception 'This request overlaps an existing pending or approved leave period';
  end if;
  select * into policy_row from public.school_staff_leave_policies p
    where p.school_id=p_school_id and p.leave_type=p_leave_type;
  if found and not policy_row.is_active then
    raise exception 'This leave type is currently disabled by school management';
  end if;
  if found and policy_row.is_paid then
    year_start:=private.staff_leave_year_start(p_school_id,p_start_date);
    perform private.ensure_staff_leave_carry_forward(p_school_id,actor_membership_id,p_leave_type,year_start,actor_id);
    if private.staff_leave_year_start(p_school_id,p_end_date)<>year_start then
      raise exception 'A leave request cannot cross the configured leave-year boundary. Submit separate requests for each leave year.';
    end if;
    requested_days:=private.staff_leave_days(p_start_date,p_end_date,policy_row.count_weekends);
    available:=private.staff_leave_balance(p_school_id,actor_membership_id,p_leave_type,year_start,p_start_date,null);
    if not policy_row.allow_negative_balance and (available is null or available<requested_days) then
      raise exception 'Insufficient available % leave balance. Available: %, requested: %',p_leave_type,coalesce(available,0),requested_days;
    end if;
  end if;
  insert into public.school_staff_leave_requests(school_id,membership_id,leave_type,start_date,end_date,reason)
  values(p_school_id,actor_membership_id,p_leave_type,p_start_date,p_end_date,clean_reason) returning id into request_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave_requested','school_staff_leave_request',request_id,
    jsonb_build_object('leave_type',p_leave_type,'start_date',p_start_date,'end_date',p_end_date));
  return request_id;
end;
$function$;

-- Replace review workflow: lock request, validate balance again, then write one immutable debit.
create or replace function public.review_staff_leave_request(
  p_school_id uuid,p_request_id uuid,p_decision text,p_review_note text default null
)
returns void language plpgsql security definer
set search_path to public,private,pg_temp
as $function$
declare actor_id uuid; target_membership_id uuid; target_leave_type text; target_start date; target_end date;
  policy_row public.school_staff_leave_policies%rowtype; year_start date; requested_days numeric; available numeric;
  clean_note text:=nullif(btrim(coalesce(p_review_note,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to review staff leave requests';
  end if;
  select u.id into actor_id from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_decision not in ('approved','rejected') or (clean_note is not null and length(clean_note)>500) then
    raise exception 'Enter a valid leave decision';
  end if;
  select r.membership_id,r.leave_type,r.start_date,r.end_date into target_membership_id,target_leave_type,target_start,target_end
  from public.school_staff_leave_requests r where r.id=p_request_id and r.school_id=p_school_id and r.status='pending' for update;
  if target_membership_id is null then raise exception 'Pending leave request not found'; end if;
  if exists(select 1 from public.school_memberships m where m.id=target_membership_id and m.school_id=p_school_id and m.user_id=actor_id) then
    raise exception 'You cannot approve or reject your own leave request';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||target_membership_id::text||':'||target_leave_type,0));
  if p_decision='approved' then
    select * into policy_row from public.school_staff_leave_policies p
      where p.school_id=p_school_id and p.leave_type=target_leave_type and p.is_active and p.is_paid;
    if found then
      year_start:=private.staff_leave_year_start(p_school_id,target_start);
      if private.staff_leave_year_start(p_school_id,target_end)<>year_start then
        raise exception 'This pending request crosses the configured leave-year boundary. Reject it and ask the staff member to submit separate requests for each leave year.';
      end if;
      perform private.ensure_staff_leave_carry_forward(p_school_id,target_membership_id,target_leave_type,year_start,actor_id);
      requested_days:=private.staff_leave_days(target_start,target_end,policy_row.count_weekends);
      available:=private.staff_leave_balance(p_school_id,target_membership_id,target_leave_type,year_start,target_start,p_request_id);
      if not policy_row.allow_negative_balance and (available is null or available<requested_days) then
        raise exception 'Insufficient available % leave balance to approve this request. Available: %, requested: %',target_leave_type,coalesce(available,0),requested_days;
      end if;
      insert into public.school_staff_leave_balance_transactions(
        school_id,membership_id,leave_type,leave_year_start,transaction_type,quantity,source_request_id,reason,created_by
      ) values(p_school_id,target_membership_id,target_leave_type,year_start,'leave_deduction',-requested_days,
        p_request_id,'Approved leave request',actor_id);
    end if;
  end if;
  update public.school_staff_leave_requests set status=p_decision,review_note=clean_note,
    reviewed_by=actor_id,reviewed_at=now(),updated_at=now() where id=p_request_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.leave.reviewed','school_staff_leave_request',p_request_id,
    jsonb_build_object('decision',p_decision,'review_note',clean_note));
end;
$function$;

-- Existing approved requests become historical debits where a leave policy exists.
insert into public.school_staff_leave_balance_transactions(
  school_id,membership_id,leave_type,leave_year_start,transaction_type,quantity,source_request_id,reason,created_by
)
select r.school_id,r.membership_id,r.leave_type,private.staff_leave_year_start(r.school_id,r.start_date),
  'leave_deduction',-private.staff_leave_days(r.start_date,r.end_date,p.count_weekends),r.id,
  'Historical approved leave request',coalesce(r.reviewed_by,m.user_id)
from public.school_staff_leave_requests r
join public.school_memberships m on m.id=r.membership_id and m.school_id=r.school_id
join public.school_staff_leave_policies p on p.school_id=r.school_id and p.leave_type=r.leave_type and p.is_active and p.is_paid
where r.status='approved' and private.staff_leave_year_start(r.school_id,r.start_date)=private.staff_leave_year_start(r.school_id,r.end_date)
on conflict do nothing;

revoke all on function public.save_school_staff_leave_policy(uuid,text,boolean,boolean,numeric,text,boolean,numeric,integer,boolean,integer,integer) from public,anon;
revoke all on function public.get_school_staff_leave_policies(uuid) from public,anon;
revoke all on function public.adjust_school_staff_leave_balance(uuid,uuid,text,numeric,text) from public,anon;
revoke all on function public.get_my_staff_leave_balances(uuid) from public,anon;
revoke all on function public.get_school_staff_leave_balances(uuid) from public,anon;
revoke all on function public.submit_staff_leave_request(uuid,text,date,date,text) from public,anon;
revoke all on function public.review_staff_leave_request(uuid,uuid,text,text) from public,anon;
grant execute on function public.save_school_staff_leave_policy(uuid,text,boolean,boolean,numeric,text,boolean,numeric,integer,boolean,integer,integer) to authenticated;
grant execute on function public.get_school_staff_leave_policies(uuid) to authenticated;
grant execute on function public.adjust_school_staff_leave_balance(uuid,uuid,text,numeric,text) to authenticated;
grant execute on function public.get_my_staff_leave_balances(uuid) to authenticated;
grant execute on function public.get_school_staff_leave_balances(uuid) to authenticated;
grant execute on function public.submit_staff_leave_request(uuid,text,date,date,text) to authenticated;
grant execute on function public.review_staff_leave_request(uuid,uuid,text,text) to authenticated;
