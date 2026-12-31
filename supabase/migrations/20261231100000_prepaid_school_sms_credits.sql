-- Prepaid SMS credits for school notice delivery.
-- Wallet changes and SMS acceptance are recorded transactionally and idempotently.

create table private.platform_sms_credit_packages (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code in ('starter','growth','business')),
  display_name text not null,
  credits integer not null check (credits > 0),
  provider_bundle_cost_mwk integer not null check (provider_bundle_cost_mwk > 0),
  provider_processing_fee_bps integer not null default 300 check (provider_processing_fee_bps between 0 and 10000),
  markup_bps integer not null default 2000 check (markup_bps between 0 and 10000),
  school_price_mwk integer not null check (school_price_mwk > 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into private.platform_sms_credit_packages
  (code,display_name,credits,provider_bundle_cost_mwk,provider_processing_fee_bps,markup_bps,school_price_mwk,sort_order)
values
  ('starter','Starter',1000,15000,300,2000,18540,1),
  ('growth','Growth',2500,36750,300,2000,45441,2),
  ('business','Business',10000,142500,300,2000,176130,3)
on conflict (code) do update set
  display_name=excluded.display_name,
  credits=excluded.credits,
  provider_bundle_cost_mwk=excluded.provider_bundle_cost_mwk,
  provider_processing_fee_bps=excluded.provider_processing_fee_bps,
  markup_bps=excluded.markup_bps,
  school_price_mwk=excluded.school_price_mwk,
  sort_order=excluded.sort_order,
  updated_at=now();

create table private.school_sms_wallets (
  school_id uuid primary key references public.schools(id) on delete restrict,
  balance_credits bigint not null default 0 check (balance_credits >= 0),
  reserved_credits bigint not null default 0 check (reserved_credits >= 0 and reserved_credits <= balance_credits),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table private.school_sms_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  entry_type text not null check (entry_type in ('purchase','usage','adjustment','refund')),
  credits_delta bigint not null check (credits_delta <> 0),
  balance_after bigint not null check (balance_after >= 0),
  amount_mwk bigint,
  provider_cost_mwk bigint,
  reference_type text,
  reference_id text,
  idempotency_key text not null,
  description text not null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata)='object'),
  created_at timestamptz not null default now(),
  unique (school_id,idempotency_key)
);
create index school_sms_credit_ledger_school_created_idx
  on private.school_sms_credit_ledger(school_id,created_at desc);

create table private.school_sms_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  package_id uuid not null references private.platform_sms_credit_packages(id) on delete restrict,
  tx_ref text not null unique check (length(tx_ref) between 12 and 100),
  idempotency_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending','checkout_created','confirmed','failed','expired')),
  credits integer not null check (credits > 0),
  amount_mwk integer not null check (amount_mwk > 0),
  currency char(3) not null default 'MWK' check (currency='MWK'),
  checkout_url text,
  provider_reference text,
  paid_amount_mwk integer,
  provider_mode text,
  expires_at timestamptz not null default (now()+interval '24 hours'),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index school_sms_checkout_school_history_idx
  on private.school_sms_checkout_sessions(school_id,created_at desc);

create table private.school_notice_sms_reservations (
  delivery_id uuid primary key references public.school_notice_deliveries(id) on delete restrict,
  school_id uuid not null references public.schools(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index school_notice_sms_reservations_school_idx
  on private.school_notice_sms_reservations(school_id,created_at);

revoke all on private.platform_sms_credit_packages, private.school_sms_wallets,
  private.school_sms_credit_ledger, private.school_sms_checkout_sessions,
  private.school_notice_sms_reservations from public,anon,authenticated;
grant select,insert,update,delete on private.platform_sms_credit_packages,
  private.school_sms_wallets, private.school_sms_credit_ledger,
  private.school_sms_checkout_sessions, private.school_notice_sms_reservations to service_role;

create or replace function public.list_school_sms_credit_packages()
returns table (id uuid,code text,display_name text,credits integer,price_mwk integer)
language sql stable security definer set search_path=''
as $fn$
  select p.id,p.code,p.display_name,p.credits,p.school_price_mwk
  from private.platform_sms_credit_packages p
  where p.is_active
  order by p.sort_order,p.credits;
$fn$;

create or replace function public.get_school_sms_wallet(p_school_id uuid)
returns jsonb
language plpgsql stable security definer set search_path=''
as $fn$
declare
  result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:read') then
    raise exception 'You do not have permission to view school SMS credits';
  end if;
  select jsonb_build_object(
    'balanceCredits',coalesce(w.balance_credits,0),
    'reservedCredits',coalesce(w.reserved_credits,0),
    'availableCredits',coalesce(w.balance_credits-w.reserved_credits,0),
    'recentTransactions',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',l.id,'entryType',l.entry_type,'creditsDelta',l.credits_delta,
        'balanceAfter',l.balance_after,'amountMwk',l.amount_mwk,
        'description',l.description,'createdAt',l.created_at
      ) order by l.created_at desc)
      from (select * from private.school_sms_credit_ledger
        where school_id=p_school_id order by created_at desc limit 30) l
    ),'[]'::jsonb)
  ) into result
  from (select 1) seed
  left join private.school_sms_wallets w on w.school_id=p_school_id;
  return result;
end;
$fn$;

revoke all on function public.list_school_sms_credit_packages() from public,anon;
grant execute on function public.list_school_sms_credit_packages() to authenticated,service_role;
revoke all on function public.get_school_sms_wallet(uuid) from public,anon;
grant execute on function public.get_school_sms_wallet(uuid) to authenticated;

-- Checkout creation is called only by the API after it has authorized an active
-- school owner/admin. Payment confirmation is called only after PayChangu verification.
create or replace function public.create_school_sms_checkout_intent(
  p_school_id uuid,p_package_id uuid,p_tx_ref text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=''
as $fn$
declare
  package_row private.platform_sms_credit_packages%rowtype;
  prior private.school_sms_checkout_sessions%rowtype;
  created private.school_sms_checkout_sessions%rowtype;
begin
  if p_school_id is null or p_package_id is null
    or p_tx_ref !~ '^[A-Za-z0-9_-]{12,100}$'
    or p_idempotency_key is null or length(p_idempotency_key)<8 or length(p_idempotency_key)>120
  then raise exception 'A valid school, package and idempotency key are required'; end if;

  select * into prior from private.school_sms_checkout_sessions
    where idempotency_key=p_idempotency_key;
  if found then
    if prior.school_id<>p_school_id or prior.package_id<>p_package_id then
      raise exception 'Idempotency key was already used for another SMS purchase';
    end if;
    return jsonb_build_object('txRef',prior.tx_ref,'status',prior.status,
      'amount',prior.amount_mwk,'currency',prior.currency,'credits',prior.credits,
      'checkoutUrl',prior.checkout_url);
  end if;

  select * into package_row from private.platform_sms_credit_packages
    where id=p_package_id and is_active;
  if not found then raise exception 'The selected SMS credit package is unavailable'; end if;

  insert into private.school_sms_checkout_sessions(
    school_id,package_id,tx_ref,idempotency_key,credits,amount_mwk
  ) values (
    p_school_id,p_package_id,p_tx_ref,p_idempotency_key,
    package_row.credits,package_row.school_price_mwk
  ) returning * into created;

  return jsonb_build_object('txRef',created.tx_ref,'status',created.status,
    'amount',created.amount_mwk,'currency',created.currency,'credits',created.credits);
end;
$fn$;

create or replace function public.attach_school_sms_checkout(
  p_tx_ref text,p_checkout_url text
) returns boolean
language plpgsql security definer set search_path=''
as $fn$
declare changed integer;
begin
  if p_tx_ref is null or p_checkout_url is null
    or p_checkout_url !~ '^https://([A-Za-z0-9-]+\.)*paychangu\.com(/|$)'
  then raise exception 'Invalid SMS checkout details'; end if;
  update private.school_sms_checkout_sessions
  set checkout_url=p_checkout_url,status='checkout_created',updated_at=now()
  where tx_ref=p_tx_ref and status in ('pending','checkout_created')
    and expires_at>now();
  get diagnostics changed=row_count;
  return changed=1;
end;
$fn$;

create or replace function public.get_school_sms_checkout_intent(p_tx_ref text)
returns jsonb
language sql stable security definer set search_path=''
as $fn$
  select jsonb_build_object('schoolId',s.school_id,'txRef',s.tx_ref,'status',s.status,
    'amount',s.amount_mwk,'currency',s.currency,'credits',s.credits,
    'checkoutUrl',s.checkout_url,'providerMode',s.provider_mode)
  from private.school_sms_checkout_sessions s where s.tx_ref=p_tx_ref;
$fn$;

create or replace function public.confirm_school_sms_payment(
  p_tx_ref text,p_provider_reference text,p_paid_amount integer,p_currency text,p_provider_mode text
) returns jsonb
language plpgsql security definer set search_path=''
as $fn$
declare
  checkout private.school_sms_checkout_sessions%rowtype;
  wallet private.school_sms_wallets%rowtype;
  ledger_id uuid;
begin
  if p_tx_ref is null or p_provider_reference is null or length(p_provider_reference)>160
    or p_paid_amount is null or p_paid_amount<1 or p_currency<>'MWK'
    or p_provider_mode not in ('test','sandbox','live')
  then raise exception 'Invalid verified PayChangu payment'; end if;

  select * into checkout from private.school_sms_checkout_sessions
    where tx_ref=p_tx_ref for update;
  if not found then raise exception 'SMS checkout reference was not found'; end if;
  if checkout.status='confirmed' then
    return jsonb_build_object('status','confirmed','credits',checkout.credits);
  end if;
  if checkout.status not in ('pending','checkout_created')
    or checkout.expires_at<=now() or p_paid_amount<checkout.amount_mwk
  then raise exception 'SMS payment does not match an active checkout'; end if;

  insert into private.school_sms_wallets(school_id,balance_credits,reserved_credits)
    values(checkout.school_id,0,0)
    on conflict(school_id) do nothing;
  select * into wallet from private.school_sms_wallets
    where school_id=checkout.school_id for update;

  update private.school_sms_wallets
  set balance_credits=balance_credits+checkout.credits,updated_at=now()
  where school_id=checkout.school_id
  returning * into wallet;

  insert into private.school_sms_credit_ledger(
    school_id,entry_type,credits_delta,balance_after,amount_mwk,
    provider_cost_mwk,reference_type,reference_id,idempotency_key,description,metadata
  ) values (
    checkout.school_id,'purchase',checkout.credits,wallet.balance_credits,
    checkout.amount_mwk,
    (select provider_bundle_cost_mwk from private.platform_sms_credit_packages where id=checkout.package_id),
    'paychangu_sms_checkout',checkout.tx_ref,'sms-purchase:'||checkout.tx_ref,
    'Prepaid SMS credits purchased',
    jsonb_build_object('providerReference',p_provider_reference,'providerMode',p_provider_mode)
  ) on conflict (school_id,idempotency_key) do nothing;

  update private.school_sms_checkout_sessions
  set status='confirmed',provider_reference=p_provider_reference,
      paid_amount_mwk=p_paid_amount,provider_mode=p_provider_mode,
      confirmed_at=now(),updated_at=now()
  where id=checkout.id;

  return jsonb_build_object('status','confirmed','credits',checkout.credits,
    'balanceCredits',wallet.balance_credits);
end;
$fn$;

-- Reserve every eligible recipient before calling TumaSend. No partial dispatch:
-- if the school cannot cover the full notice, nothing is claimed or sent.
create or replace function public.claim_school_notice_sms_recipients(
  p_school_id uuid,p_notice_id uuid
) returns table(delivery_id uuid,guardian_id uuid,phone text,notice_title text)
language plpgsql security definer set search_path=''
as $fn$
declare
  wallet private.school_sms_wallets%rowtype;
  eligible_count bigint;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to send school notices';
  end if;
  if not exists (
    select 1 from public.school_notices n
    where n.id=p_notice_id and n.school_id=p_school_id
      and n.status='published' and n.audience in ('all_school','parents_guardians')
  ) then raise exception 'Only published parent-facing notices can be sent'; end if;

  select * into wallet from private.school_sms_wallets
    where school_id=p_school_id for update;
  if not found then raise exception 'SMS credits required. Top up the school SMS wallet before sending.'; end if;

  select count(*) into eligible_count
  from public.school_notice_deliveries d
  join public.guardians g on g.id=d.guardian_id and g.school_id=p_school_id
  where d.school_id=p_school_id and d.notice_id=p_notice_id
    and d.channel='sms' and d.status in ('awaiting_provider','failed')
    and nullif(btrim(g.phone),'') is not null;

  if eligible_count=0 then return; end if;
  if wallet.balance_credits-wallet.reserved_credits<eligible_count then
    raise exception 'Insufficient SMS credits. Required: %, available: %',
      eligible_count,wallet.balance_credits-wallet.reserved_credits;
  end if;

  return query
  with claimed as (
    update public.school_notice_deliveries d
    set status='queued',attempt_count=d.attempt_count+1,
      failure_reason=null,provider_message_id=null,sent_at=null,delivered_at=null
    from public.guardians g
    where d.guardian_id=g.id and g.school_id=p_school_id
      and d.school_id=p_school_id and d.notice_id=p_notice_id
      and d.channel='sms' and d.status in ('awaiting_provider','failed')
      and nullif(btrim(g.phone),'') is not null
    returning d.id,d.guardian_id,g.phone
  ), reserved as (
    insert into private.school_notice_sms_reservations(delivery_id,school_id)
    select c.id,p_school_id from claimed c
    returning delivery_id
  )
  select c.id,c.guardian_id,c.phone,n.title
  from claimed c join reserved r on r.delivery_id=c.id
  cross join public.school_notices n
  where n.id=p_notice_id and n.school_id=p_school_id;

  update private.school_sms_wallets
  set reserved_credits=reserved_credits+eligible_count,updated_at=now()
  where school_id=p_school_id;
end;
$fn$;

-- Accepted provider batches consume credits once. Explicit rejection releases reservations.
create or replace function public.record_school_notice_sms_batch(
  p_school_id uuid,p_notice_id uuid,p_delivery_ids uuid[],p_status text,
  p_batch_id text default null,p_failure_reason text default null
) returns integer
language plpgsql security definer set search_path=''
as $fn$
declare
  changed_count integer;
  reserved_count integer;
  wallet private.school_sms_wallets%rowtype;
  item record;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to update school notice delivery'; end if;
  if p_status not in ('sent','failed') or p_delivery_ids is null
    or cardinality(p_delivery_ids)<1 or cardinality(p_delivery_ids)>1000
    or (p_status='sent' and nullif(btrim(p_batch_id),'') is null)
  then raise exception 'Invalid SMS batch result'; end if;

  select * into wallet from private.school_sms_wallets
    where school_id=p_school_id for update;
  if not found then raise exception 'SMS wallet not found'; end if;

  select count(*) into reserved_count from private.school_notice_sms_reservations r
  join public.school_notice_deliveries d on d.id=r.delivery_id
  where r.school_id=p_school_id and d.notice_id=p_notice_id
    and r.delivery_id=any(p_delivery_ids) and d.status='queued';

  update public.school_notice_deliveries d
  set status=p_status,
    provider_message_id=case when p_status='sent' then left(p_batch_id,160) else null end,
    failure_reason=case when p_status='failed' then left(coalesce(p_failure_reason,'TumaSend rejected the batch'),500) else null end,
    sent_at=case when p_status='sent' then now() else null end,
    delivered_at=null
  where d.school_id=p_school_id and d.notice_id=p_notice_id
    and d.channel='sms' and d.status='queued' and d.id=any(p_delivery_ids)
    and exists(select 1 from private.school_notice_sms_reservations r
      where r.delivery_id=d.id and r.school_id=p_school_id);
  get diagnostics changed_count=row_count;

  if changed_count>0 then
    if p_status='sent' then
      update private.school_sms_wallets
      set balance_credits=balance_credits-changed_count,
          reserved_credits=reserved_credits-changed_count,updated_at=now()
      where school_id=p_school_id and balance_credits>=changed_count
        and reserved_credits>=changed_count;
      if not found then raise exception 'SMS wallet changed during dispatch; transaction rolled back'; end if;

      for item in
        select d.id from public.school_notice_deliveries d
        where d.school_id=p_school_id and d.notice_id=p_notice_id
          and d.channel='sms' and d.status='sent' and d.id=any(p_delivery_ids)
      loop
        insert into private.school_sms_credit_ledger(
          school_id,entry_type,credits_delta,balance_after,reference_type,reference_id,
          idempotency_key,description
        ) values (
          p_school_id,'usage',-1,
          (select balance_credits from private.school_sms_wallets where school_id=p_school_id),
          'school_notice_delivery',item.id::text,'sms-usage:'||item.id::text,
          'Parent notice SMS accepted by TumaSend'
        ) on conflict (school_id,idempotency_key) do nothing;
      end loop;
    else
      update private.school_sms_wallets
      set reserved_credits=reserved_credits-changed_count,updated_at=now()
      where school_id=p_school_id and reserved_credits>=changed_count;
      if not found then raise exception 'SMS reservation balance is inconsistent'; end if;
    end if;
    delete from private.school_notice_sms_reservations r
    where r.school_id=p_school_id and r.delivery_id=any(p_delivery_ids);
  end if;
  return changed_count;
end;
$fn$;

revoke all on function public.create_school_sms_checkout_intent(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.attach_school_sms_checkout(text,text) from public,anon,authenticated;
revoke all on function public.get_school_sms_checkout_intent(text) from public,anon,authenticated;
revoke all on function public.confirm_school_sms_payment(text,text,integer,text,text) from public,anon,authenticated;
grant execute on function public.create_school_sms_checkout_intent(uuid,uuid,text,text) to service_role;
grant execute on function public.attach_school_sms_checkout(text,text) to service_role;
grant execute on function public.get_school_sms_checkout_intent(text) to service_role;
grant execute on function public.confirm_school_sms_payment(text,text,integer,text,text) to service_role;

revoke all on function public.claim_school_notice_sms_recipients(uuid,uuid) from public,anon;
revoke all on function public.record_school_notice_sms_batch(uuid,uuid,uuid[],text,text,text) from public,anon;
grant execute on function public.claim_school_notice_sms_recipients(uuid,uuid) to authenticated;
grant execute on function public.record_school_notice_sms_batch(uuid,uuid,uuid[],text,text,text) to authenticated;

