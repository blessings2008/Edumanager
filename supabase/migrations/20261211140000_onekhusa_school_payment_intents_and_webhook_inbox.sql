-- OneKhusa school-isolated payment intent and verified webhook inbox.
-- Repository-only migration. Do not apply to production without explicit approval.
-- Provider merchant accounts hold funds; these tables are operational records only.

create table public.onekhusa_school_merchants (
  school_id uuid primary key references public.schools(id) on delete restrict,
  organisation_id text not null check (length(btrim(organisation_id)) between 2 and 128),
  merchant_account_number bigint not null unique
    check (merchant_account_number between 10000000 and 99999999),
  environment text not null default 'sandbox'
    check (environment in ('sandbox','production')),
  credential_secret_ref text not null
    check (length(btrim(credential_secret_ref)) between 3 and 255),
  webhook_secret_refs jsonb not null default '{}'::jsonb
    check (jsonb_typeof(webhook_secret_refs) = 'object'),
  status text not null default 'pending'
    check (status in ('pending','verified','active','suspended')),
  verified_at timestamptz,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint oneKhusa_merchant_activation_state check (
    (status in ('pending','verified','suspended') and activated_at is null)
    or (status = 'active' and verified_at is not null and activated_at is not null)
  ),
  constraint oneKhusa_merchant_verified_state check (
    (status = 'pending' and verified_at is null)
    or status <> 'pending'
  ),
  constraint oneKhusa_merchant_school_account_unique unique (school_id, merchant_account_number)
);

create table public.onekhusa_payment_intents (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  invoice_id uuid not null,
  merchant_account_number bigint not null,
  idempotency_key text not null
    check (idempotency_key ~ '^[A-Za-z0-9-]{15,80}$'),
  provider_reference text not null unique
    check (provider_reference ~ '^[A-Za-z0-9]{5,25}$'),
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  status text not null default 'pending'
    check (status in ('pending','succeeded','failed','reversed','expired')),
  timed_account_number text
    check (timed_account_number is null or timed_account_number ~ '^1[0-9]{5,}$'),
  expires_at timestamptz,
  provider_transaction_reference text,
  failure_code text not null default '',
  failure_message text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  settled_at timestamptz,
  constraint oneKhusa_intent_school_invoice_fk
    foreign key (school_id, invoice_id)
    references public.student_invoices(school_id, id) on delete restrict,
  constraint oneKhusa_intent_school_merchant_fk
    foreign key (school_id, merchant_account_number)
    references public.onekhusa_school_merchants(school_id, merchant_account_number) on delete restrict,
  constraint oneKhusa_intent_school_idempotency_unique unique (school_id, idempotency_key),
  constraint oneKhusa_intent_school_id_unique unique (school_id, id),
  constraint oneKhusa_intent_success_state check (
    (status = 'succeeded' and settled_at is not null)
    or (status <> 'succeeded' and settled_at is null)
  )
);

create table public.onekhusa_webhook_events (
  id uuid primary key default gen_random_uuid(),
  merchant_account_number bigint not null
    references public.onekhusa_school_merchants(merchant_account_number) on delete restrict,
  event_code text not null
    check (event_code in ('payrequest.success','payrequest.reversed','payment.success','payment.reversed')),
  transaction_reference text not null
    check (length(btrim(transaction_reference)) between 5 and 128),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  signature_verified boolean not null default true check (signature_verified),
  status text not null default 'received'
    check (status in ('received','processed','quarantined')),
  processing_attempts integer not null default 0 check (processing_attempts >= 0),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_error text not null default '',
  constraint oneKhusa_webhook_event_dedupe unique
    (merchant_account_number, event_code, transaction_reference),
  constraint oneKhusa_webhook_processed_state check (
    (status = 'processed' and processed_at is not null)
    or (status <> 'processed' and processed_at is null)
  )
);

create index oneKhusa_payment_intents_school_invoice_idx
  on public.onekhusa_payment_intents(school_id, invoice_id, created_at desc);
create index oneKhusa_payment_intents_pending_idx
  on public.onekhusa_payment_intents(status, expires_at)
  where status = 'pending';
create index oneKhusa_webhook_events_pending_idx
  on public.onekhusa_webhook_events(received_at)
  where status = 'received';
create index oneKhusa_webhook_events_merchant_idx
  on public.onekhusa_webhook_events(merchant_account_number, received_at desc);

alter table public.onekhusa_school_merchants enable row level security;
alter table public.onekhusa_payment_intents enable row level security;
alter table public.onekhusa_webhook_events enable row level security;

revoke all on table public.onekhusa_school_merchants,
  public.onekhusa_payment_intents, public.onekhusa_webhook_events
from public, anon, authenticated;
grant all on table public.onekhusa_school_merchants,
  public.onekhusa_payment_intents, public.onekhusa_webhook_events
to service_role;

create trigger onekhusa_school_merchants_set_updated_at
  before update on public.onekhusa_school_merchants
  for each row execute function public.set_updated_at();

create trigger onekhusa_payment_intents_set_updated_at
  before update on public.onekhusa_payment_intents
  for each row execute function public.set_updated_at();

comment on table public.onekhusa_school_merchants is
  'Server-only mapping of one OneKhusa merchant account to one EduManager school. Secret references only; never store provider secrets here.';
comment on table public.onekhusa_payment_intents is
  'Server-only OneKhusa collection intents. Provider merchant accounts hold funds; these are mirrored operational records.';
comment on table public.onekhusa_webhook_events is
  'Server-only verified OneKhusa webhook inbox. Unique merchant/event/transaction reference prevents duplicate processing.';
