-- Platform-level SaaS subscription billing foundation.
-- School fee collection remains in the public school finance domain.
-- No plans, prices, subscriptions, invoices or payments are seeded here.

create schema if not exists private;

create table private.platform_subscription_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_-]{1,47}$'),
  display_name text not null check (length(btrim(display_name)) between 2 and 100),
  description text,
  status text not null default 'draft'
    check (status in ('draft', 'active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table private.platform_subscription_plan_versions (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references private.platform_subscription_plans(id) on delete restrict,
  version integer not null check (version > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  amount numeric(14,2) check (amount is null or amount >= 0),
  billing_interval text not null
    check (billing_interval in ('monthly', 'termly', 'annual')),
  entitlements jsonb not null default '{}'::jsonb
    check (jsonb_typeof(entitlements) = 'object'),
  limits jsonb not null default '{}'::jsonb
    check (jsonb_typeof(limits) = 'object'),
  status text not null default 'draft'
    check (status in ('draft', 'active', 'retired')),
  effective_from timestamptz,
  created_at timestamptz not null default now(),
  unique (plan_id, version),
  check (status <> 'active' or (amount is not null and effective_from is not null))
);

create unique index platform_subscription_one_active_plan_version
  on private.platform_subscription_plan_versions(plan_id)
  where status = 'active';

create table private.school_subscriptions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  plan_version_id uuid not null references private.platform_subscription_plan_versions(id) on delete restrict,
  status text not null
    check (status in ('trialing', 'active', 'past_due', 'grace', 'suspended', 'cancelled', 'expired')),
  starts_at timestamptz not null,
  current_period_start timestamptz,
  current_period_end timestamptz,
  grace_until timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (current_period_end is null or current_period_start is null
    or current_period_end > current_period_start),
  check (grace_until is null or status in ('past_due', 'grace', 'suspended')),
  check (cancelled_at is null or status = 'cancelled')
);

create unique index platform_subscription_one_current_per_school
  on private.school_subscriptions(school_id)
  where status not in ('cancelled', 'expired');

create index platform_subscription_school_history
  on private.school_subscriptions(school_id, created_at desc);

create table private.platform_subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  subscription_id uuid not null references private.school_subscriptions(id) on delete restrict,
  invoice_number text not null unique,
  status text not null default 'draft'
    check (status in ('draft', 'issued', 'paid', 'overdue', 'void')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  subtotal numeric(14,2) not null check (subtotal >= 0),
  tax_amount numeric(14,2) not null default 0 check (tax_amount >= 0),
  total numeric(14,2) not null check (total >= 0),
  line_items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(line_items) = 'array'),
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  check (total = subtotal + tax_amount),
  check (status not in ('issued', 'paid', 'overdue') or issued_at is not null),
  check (status <> 'paid' or paid_at is not null)
);

create index platform_subscription_invoice_school_history
  on private.platform_subscription_invoices(school_id, created_at desc);

create table private.platform_subscription_payments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  subscription_id uuid not null references private.school_subscriptions(id) on delete restrict,
  invoice_id uuid references private.platform_subscription_invoices(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'failed', 'reversed', 'refunded')),
  method text not null check (method in ('manual', 'provider')),
  provider text,
  provider_reference text,
  idempotency_key text not null unique,
  amount numeric(14,2) not null check (amount > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  received_at timestamptz,
  confirmed_by_auth_user_id uuid,
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  check (status <> 'confirmed' or received_at is not null),
  check (method <> 'provider' or provider is not null)
);

create index platform_subscription_payment_school_history
  on private.platform_subscription_payments(school_id, created_at desc);

create table private.platform_subscription_events (
  id uuid primary key default gen_random_uuid(),
  school_id uuid references public.schools(id) on delete restrict,
  subscription_id uuid references private.school_subscriptions(id) on delete restrict,
  actor_auth_user_id uuid,
  action text not null,
  reason text,
  before_state jsonb not null default '{}'::jsonb
    check (jsonb_typeof(before_state) = 'object'),
  after_state jsonb not null default '{}'::jsonb
    check (jsonb_typeof(after_state) = 'object'),
  request_id uuid,
  created_at timestamptz not null default now()
);

create index platform_subscription_events_school_history
  on private.platform_subscription_events(school_id, created_at desc);

-- Platform billing data is intentionally inaccessible to browser roles.
revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all sequences in schema private from public, anon, authenticated;
grant usage on schema private to service_role;
grant all on all tables in schema private to service_role;
grant all on all sequences in schema private to service_role;

comment on schema private is
  'Non-exposed internal schema. Platform subscription billing tables are service-role only.';
comment on table private.platform_subscription_plan_versions is
  'Versioned commercial and entitlement snapshot. Active versions require a configured price; no price is seeded.';
comment on table private.school_subscriptions is
  'Platform subscription lifecycle for a school; separate from school fee collection.';
comment on table private.platform_subscription_invoices is
  'Immutable issued billing snapshot for EduManager platform subscription charges.';
comment on table private.platform_subscription_payments is
  'Append-only payment evidence; confirmation must be performed by trusted server code.';
