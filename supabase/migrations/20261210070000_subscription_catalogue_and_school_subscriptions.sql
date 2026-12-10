-- EduManager subscription catalogue and school subscription lifecycle foundation.
-- This migration seeds product catalogue data only. It does not subscribe or bill any school.
-- Client access is deliberately closed; audited server-side operations will be added separately.

create table public.billing_student_bands (
  code text primary key,
  label text not null,
  min_students integer not null check (min_students >= 1),
  max_students integer,
  constraint billing_student_bands_range check (
    max_students is null or max_students >= min_students
  )
);

create table public.billing_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  version integer not null check (version >= 1),
  is_active boolean not null default true,
  effective_from date not null default current_date,
  effective_to date,
  created_at timestamptz not null default now(),
  constraint billing_plans_code_version_unique unique (code, version),
  constraint billing_plans_effective_range check (effective_to is null or effective_to >= effective_from)
);

create table public.billing_plan_prices (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.billing_plans(id) on delete restrict,
  student_band_code text not null references public.billing_student_bands(code) on delete restrict,
  amount numeric(14,2) not null check (amount >= 0),
  currency_code char(3) not null default 'MWK' check (currency_code = 'MWK'),
  billing_period text not null default 'term' check (billing_period = 'term'),
  created_at timestamptz not null default now(),
  constraint billing_plan_prices_plan_band_unique unique (plan_id, student_band_code)
);

create table public.billing_features (
  feature_key text primary key,
  description text not null,
  created_at timestamptz not null default now()
);

create table public.billing_plan_features (
  plan_id uuid not null references public.billing_plans(id) on delete restrict,
  feature_key text not null references public.billing_features(feature_key) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (plan_id, feature_key)
);

create table public.billing_addons (
  code text primary key,
  name text not null,
  description text not null,
  pricing_model text not null check (pricing_model in ('fixed_per_term','fixed_once','provider_cost_plus_markup')),
  fixed_amount numeric(14,2) check (fixed_amount is null or fixed_amount >= 0),
  markup_percent numeric(5,2) check (markup_percent is null or markup_percent >= 0),
  currency_code char(3) not null default 'MWK' check (currency_code = 'MWK'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint billing_addons_pricing_shape check (
    (pricing_model in ('fixed_per_term','fixed_once') and fixed_amount is not null and markup_percent is null)
    or (pricing_model = 'provider_cost_plus_markup' and fixed_amount is null and markup_percent is not null)
  )
);

create table public.billing_plan_addons (
  plan_id uuid not null references public.billing_plans(id) on delete restrict,
  addon_code text not null references public.billing_addons(code) on delete restrict,
  availability text not null check (availability in ('included','optional')),
  created_at timestamptz not null default now(),
  primary key (plan_id, addon_code)
);

create table public.school_subscriptions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  plan_id uuid not null references public.billing_plans(id) on delete restrict,
  plan_code text not null,
  plan_version integer not null check (plan_version >= 1),
  student_band_code text not null references public.billing_student_bands(code) on delete restrict,
  student_count_snapshot integer not null check (student_count_snapshot >= 1),
  base_amount numeric(14,2) not null check (base_amount >= 0),
  currency_code char(3) not null default 'MWK' check (currency_code = 'MWK'),
  billing_period text not null default 'term' check (billing_period in ('term','annual')),
  annual_discount_percent numeric(5,2) not null default 0
    check (annual_discount_percent >= 0 and annual_discount_percent <= 100),
  subtotal_amount numeric(14,2) generated always as (
    base_amount * case when billing_period = 'annual' then 3 else 1 end
  ) stored,
  discount_amount numeric(14,2) generated always as (
    round((base_amount * case when billing_period = 'annual' then 3 else 1 end)
      * annual_discount_percent / 100, 2)
  ) stored,
  total_amount numeric(14,2) generated always as (
    (base_amount * case when billing_period = 'annual' then 3 else 1 end)
    - round((base_amount * case when billing_period = 'annual' then 3 else 1 end)
      * annual_discount_percent / 100, 2)
  ) stored,
  implementation_fee numeric(14,2) not null default 0 check (implementation_fee >= 0),
  implementation_fee_waived boolean not null default false,
  implementation_fee_waiver_reason text,
  implementation_fee_waived_by uuid references public.users(id) on delete set null,
  implementation_fee_waived_at timestamptz,
  implementation_fee_due numeric(14,2) generated always as (
    case when implementation_fee_waived then 0 else implementation_fee end
  ) stored,
  status text not null default 'pending'
    check (status in ('pending','trialing','active','past_due','suspended','cancelled','expired')),
  starts_at timestamptz,
  ends_at timestamptz,
  trial_ends_at timestamptz,
  cancelled_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_subscriptions_date_range check (ends_at is null or starts_at is null or ends_at > starts_at),
  constraint school_subscriptions_trial_range check (trial_ends_at is null or starts_at is null or trial_ends_at >= starts_at),
  constraint school_subscriptions_annual_discount_period check (
    (billing_period = 'term' and annual_discount_percent = 0)
    or (billing_period = 'annual' and annual_discount_percent = 10)
  ),
  constraint school_subscriptions_waiver_audit check (
    (implementation_fee_waived = true
      and nullif(btrim(implementation_fee_waiver_reason), '') is not null
      and implementation_fee_waived_by is not null
      and implementation_fee_waived_at is not null)
    or
    (implementation_fee_waived = false
      and implementation_fee_waiver_reason is null
      and implementation_fee_waived_by is null
      and implementation_fee_waived_at is null)
  )
);

create unique index school_subscriptions_one_current_per_school
  on public.school_subscriptions (school_id)
  where status in ('trialing','active','past_due','suspended');

create index school_subscriptions_school_history_idx
  on public.school_subscriptions (school_id, created_at desc);

create table public.school_subscription_addons (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.school_subscriptions(id) on delete restrict,
  addon_code text not null references public.billing_addons(code) on delete restrict,
  quantity integer not null default 1 check (quantity >= 1),
  unit_amount numeric(14,2) check (unit_amount is null or unit_amount >= 0),
  currency_code char(3) not null default 'MWK' check (currency_code = 'MWK'),
  billing_period text not null check (billing_period in ('term','annual','once','usage')),
  annual_discount_percent numeric(5,2) not null default 0 check (annual_discount_percent >= 0 and annual_discount_percent <= 100),
  subtotal_amount numeric(14,2) generated always as (
    case when unit_amount is null then null
      else unit_amount * quantity * case when billing_period = 'annual' then 3 else 1 end end
  ) stored,
  discount_amount numeric(14,2) generated always as (
    case when unit_amount is null then null
      else round((unit_amount * quantity * case when billing_period = 'annual' then 3 else 1 end)
        * annual_discount_percent / 100, 2) end
  ) stored,
  total_amount numeric(14,2) generated always as (
    case when unit_amount is null then null
      else (unit_amount * quantity * case when billing_period = 'annual' then 3 else 1 end)
        - round((unit_amount * quantity * case when billing_period = 'annual' then 3 else 1 end)
          * annual_discount_percent / 100, 2) end
  ) stored,
  markup_percent numeric(5,2) check (markup_percent is null or markup_percent >= 0),
  status text not null default 'pending' check (status in ('pending','active','cancelled','expired')),
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_subscription_addons_date_range check (ends_at is null or starts_at is null or ends_at > starts_at),
  constraint school_subscription_addons_price_shape check (
    (unit_amount is not null and markup_percent is null)
    or (unit_amount is null and markup_percent is not null)
  ),
  constraint school_subscription_addons_discount_period check (
    (billing_period = 'annual' and annual_discount_percent = 10) or (billing_period <> 'annual' and annual_discount_percent = 0)
  )
);

create unique index school_subscription_addons_one_active_code
  on public.school_subscription_addons (subscription_id, addon_code)
  where status in ('pending','active');

create index school_subscription_addons_subscription_idx
  on public.school_subscription_addons (subscription_id, created_at);

create table public.school_subscription_events (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  subscription_id uuid references public.school_subscriptions(id) on delete restrict,
  actor_user_id uuid references public.users(id) on delete set null,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint school_subscription_events_type_length check (length(event_type) between 3 and 100)
);

create index school_subscription_events_school_created_idx
  on public.school_subscription_events (school_id, created_at desc);
create index school_subscription_events_subscription_created_idx
  on public.school_subscription_events (subscription_id, created_at desc);

create trigger school_subscriptions_set_updated_at
  before update on public.school_subscriptions
  for each row execute function public.set_updated_at();
create trigger school_subscription_addons_set_updated_at
  before update on public.school_subscription_addons
  for each row execute function public.set_updated_at();

-- Version 1 launch catalogue. These rows are global product configuration, not school data.
insert into public.billing_student_bands(code,label,min_students,max_students) values
  ('up_to_200','Up to 200',1,200),
  ('201_to_500','201–500',201,500),
  ('501_to_1000','501–1,000',501,1000),
  ('over_1000','1,000+',1001,null);

insert into public.billing_plans(id,code,name,version,effective_from) values
  ('a1000000-0000-4000-8000-000000000001','basic','Basic',1,'2026-12-10'),
  ('a1000000-0000-4000-8000-000000000002','standard','Standard',1,'2026-12-10'),
  ('a1000000-0000-4000-8000-000000000003','premium','Premium',1,'2026-12-10');

insert into public.billing_plan_prices(plan_id,student_band_code,amount) values
  ('a1000000-0000-4000-8000-000000000001','up_to_200',150000),
  ('a1000000-0000-4000-8000-000000000001','201_to_500',280000),
  ('a1000000-0000-4000-8000-000000000001','501_to_1000',450000),
  ('a1000000-0000-4000-8000-000000000002','up_to_200',220000),
  ('a1000000-0000-4000-8000-000000000002','201_to_500',400000),
  ('a1000000-0000-4000-8000-000000000002','501_to_1000',650000),
  ('a1000000-0000-4000-8000-000000000003','up_to_200',300000),
  ('a1000000-0000-4000-8000-000000000003','201_to_500',550000),
  ('a1000000-0000-4000-8000-000000000003','501_to_1000',900000);

insert into public.billing_features(feature_key,description) values
  ('students.records','Student records and profiles'),
  ('classes.management','Class and enrolment management'),
  ('attendance.registers','Student attendance registers'),
  ('academics.exams','Examinations and assessments'),
  ('academics.report_cards','Report cards and published results'),
  ('parent.portal','Parent access to published results and fee balances'),
  ('finance.fee_management','School fee structures, invoices and balances'),
  ('timetables.management','Timetable management'),
  ('communications.announcements','School announcements'),
  ('payments.mobile_money','Mobile money fee collection'),
  ('campuses.multiple','Multiple campus management'),
  ('support.priority','Priority support'),
  ('communications.sms','SMS messaging bundles');

insert into public.billing_plan_features(plan_id,feature_key)
select p.id,f.feature_key
from public.billing_plans p
cross join public.billing_features f
where p.code in ('basic','standard','premium')
  and f.feature_key in ('students.records','classes.management','attendance.registers','academics.exams','academics.report_cards');

insert into public.billing_plan_features(plan_id,feature_key)
select p.id,f.feature_key
from public.billing_plans p
cross join public.billing_features f
where p.code in ('standard','premium')
  and f.feature_key in ('parent.portal','finance.fee_management','timetables.management','communications.announcements');

insert into public.billing_plan_features(plan_id,feature_key)
select p.id,f.feature_key
from public.billing_plans p
cross join public.billing_features f
where p.code='premium'
  and f.feature_key in ('payments.mobile_money','campuses.multiple','support.priority');

insert into public.billing_addons(code,name,description,pricing_model,fixed_amount,markup_percent) values
  ('parent_portal','Parent portal','Parent access to published results and outstanding fee balances.','fixed_per_term',50000,null),
  ('mobile_money_collection','Mobile money fee collection','Enable supported mobile money collection workflows for school fees.','fixed_per_term',50000,null),
  ('additional_campus','Additional campus','Extend Basic or Standard to one additional campus.','fixed_per_term',100000,null),
  ('staff_training','Additional staff training','One additional scheduled staff training session.','fixed_once',50000,null),
  ('sms_bundle','SMS bundle','Prepaid SMS messaging priced from verified provider cost plus markup.','provider_cost_plus_markup',null,20);

insert into public.billing_plan_addons(plan_id,addon_code,availability)
select p.id,a.code,
  case
    when (p.code in ('standard','premium') and a.code='parent_portal')
      or (p.code='premium' and a.code in ('mobile_money_collection','additional_campus'))
    then 'included'
    else 'optional'
  end
from public.billing_plans p
join public.billing_addons a on
  (a.code='parent_portal' and p.code in ('basic','standard','premium'))
  or (a.code='mobile_money_collection' and p.code in ('basic','standard','premium'))
  or (a.code='additional_campus' and p.code in ('basic','standard','premium'))
  or a.code in ('staff_training','sms_bundle');

-- Subscription records and their audit trail are server-managed. Do not expose
-- raw table access to browser roles; entitlement RPCs will be the controlled boundary.
alter table public.billing_student_bands enable row level security;
alter table public.billing_plans enable row level security;
alter table public.billing_plan_prices enable row level security;
alter table public.billing_features enable row level security;
alter table public.billing_plan_features enable row level security;
alter table public.billing_addons enable row level security;
alter table public.billing_plan_addons enable row level security;
alter table public.school_subscriptions enable row level security;
alter table public.school_subscription_addons enable row level security;
alter table public.school_subscription_events enable row level security;

revoke all on table
  public.billing_student_bands,
  public.billing_plans,
  public.billing_plan_prices,
  public.billing_features,
  public.billing_plan_features,
  public.billing_addons,
  public.billing_plan_addons,
  public.school_subscriptions,
  public.school_subscription_addons,
  public.school_subscription_events
from public, anon, authenticated, service_role;

grant select on table
  public.billing_student_bands,
  public.billing_plans,
  public.billing_plan_prices,
  public.billing_features,
  public.billing_plan_features,
  public.billing_addons,
  public.billing_plan_addons
to service_role;

grant all on table
  public.school_subscriptions,
  public.school_subscription_addons,
  public.school_subscription_events
to service_role;


-- Subscription lifecycle events are immutable, including for the trusted runtime role.
create or replace function public.prevent_school_subscription_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'Subscription audit events are immutable';
end;
$function$;

revoke all on function public.prevent_school_subscription_event_mutation() from public, anon, authenticated, service_role;

create trigger school_subscription_events_immutable
before update or delete on public.school_subscription_events
for each row execute function public.prevent_school_subscription_event_mutation();

comment on table public.school_subscriptions is
  'Versioned school subscription snapshots. Access is restricted to audited server-side billing operations.';
comment on table public.school_subscription_addons is
  'School add-on assignments with immutable price snapshots and explicit lifecycle status.';
comment on table public.school_subscription_events is
  'Append-only subscription lifecycle audit history; no browser role has direct access.';
