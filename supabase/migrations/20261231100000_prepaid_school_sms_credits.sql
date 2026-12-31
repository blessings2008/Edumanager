-- Prepaid SMS credits for school notice delivery.
-- Wallet changes and SMS acceptance are recorded transactionally and idempotently.

create table private.platform_sms_credit_packages (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code in ('starter','growth','business')),
  display_name text not null,
  credits integer not null check (credits > 0),
  provider_bundle_cost_mwk integer not null check (provider_bundle_cost_mwk > 0),
  provider_processing_fee_bps integer not null default 300 check (provider_processing_fee_bps between 0 and 10000),
  -- 50% markup on provider cost after TumaSend's 3% procurement fee.
  -- School checkout prices also account for PayChangu's 3% collection fee.
  markup_bps integer not null default 5000 check (markup_bps between 0 and 10000),
  school_price_mwk integer not null check (school_price_mwk > 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into private.platform_sms_credit_packages
  (code,display_name,credits,provider_bundle_cost_mwk,provider_processing_fee_bps,markup_bps,school_price_mwk,sort_order)
values
  ('starter','Starter',1000,15000,300,5000,23200,1),
  ('growth','Growth',2500,36750,300,5000,56800,2),
  ('business','Business',10000,142500,300,5000,220200,3)
on conflict (code) do update set
  display_name=excluded.display_name,
  credits=excluded.credits,
  provider_bundle_cost_mwk=excluded.provider_bundle_cost_mwk,
  provider_processing_fee_bps=excluded.provider_processing_fee_bps,
  markup_bps=excluded.markup_bps,
  school_price_mwk=excluded.school_price_mwk,
  sort_order=excluded.sort_order,
  updated_at=now();

