-- Atomic, idempotent processing for verified OneKhusa Request-To-Pay events.
-- Repository-only: do not apply to production without explicit approval.

alter table public.onekhusa_school_merchants
  add column provider_actor_user_id uuid references public.users(id) on delete restrict;

create table public.onekhusa_transaction_ledger (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  payment_intent_id uuid not null,
  webhook_event_id uuid not null references public.onekhusa_webhook_events(id) on delete restrict,
  merchant_account_number bigint not null,
  provider_transaction_reference text not null,
  entry_type text not null check (entry_type in ('collection','reversal')),
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  fee_payment_id uuid references public.fee_payments(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint onekhusa_ledger_intent_fk
    foreign key (school_id, payment_intent_id)
    references public.onekhusa_payment_intents(school_id, id) on delete restrict,
  constraint onekhusa_ledger_payment_fk
    foreign key (school_id, fee_payment_id)
    references public.fee_payments(school_id, id) on delete restrict,
  constraint onekhusa_ledger_event_type_unique unique (webhook_event_id, entry_type),
  constraint onekhusa_ledger_provider_reference_unique unique (merchant_account_number, provider_transaction_reference, entry_type)
);

create index onekhusa_ledger_school_date_idx
  on public.onekhusa_transaction_ledger(school_id, created_at desc);

create or replace function private.prevent_onekhusa_ledger_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $function$
begin
  raise exception 'OneKhusa transaction ledger entries are append-only';
end;
$function$;

create trigger onekhusa_transaction_ledger_append_only
  before update or delete on public.onekhusa_transaction_ledger
  for each row execute function private.prevent_onekhusa_ledger_mutation();

alter table public.onekhusa_transaction_ledger enable row level security;
revoke all on table public.onekhusa_transaction_ledger from public, anon, authenticated;
grant all on table public.onekhusa_transaction_ledger to service_role;

create or replace function private.process_onekhusa_webhook_event(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public, private, pg_temp
as $function$
declare
  event_row public.onekhusa_webhook_events%rowtype;
  merchant_row public.onekhusa_school_merchants%rowtype;
  intent_row public.onekhusa_payment_intents%rowtype;
  payment_row public.fee_payments%rowtype;
  actor_id uuid;
  reference_number text;
  transaction_date timestamptz;
  transaction_amount numeric(14,2);
  status_code text;
  receipt text;
  invoice_total numeric(14,2);
  paid_total numeric(14,2);
begin
  if current_setting('request.jwt.claim.role', true) <> 'service_role' then
    raise exception 'Trusted service role is required';
  end if;

  select * into event_row
  from public.onekhusa_webhook_events
  where id = p_event_id
  for update;

  if event_row.id is null then raise exception 'Webhook event not found'; end if;
  if event_row.status = 'processed' then return 'duplicate'; end if;
  if event_row.status = 'quarantined' then return 'quarantined'; end if;

  update public.onekhusa_webhook_events
  set processing_attempts = processing_attempts + 1, processing_error = ''
  where id = p_event_id;

  select * into merchant_row
  from public.onekhusa_school_merchants
  where merchant_account_number = event_row.merchant_account_number
    and status = 'active'
  for update;

  if merchant_row.school_id is null or merchant_row.provider_actor_user_id is null then
    update public.onekhusa_webhook_events set status='quarantined',
      processing_error='Merchant is not active or provider actor is not configured'
    where id=p_event_id;
    return 'quarantined';
  end if;

  actor_id := merchant_row.provider_actor_user_id;
  reference_number := event_row.payload #>> '{metaData,referenceNumber}';
  transaction_date := nullif(event_row.payload->>'transactionDate','')::timestamptz;
  transaction_amount := nullif(event_row.payload->>'transactionAmount','')::numeric;
  status_code := event_row.payload->>'transactionStatusCode';

  if reference_number is null or transaction_date is null or transaction_amount is null
    or transaction_amount <= 0
    or (event_row.event_code='payrequest.success' and status_code <> 'S')
    or (event_row.event_code='payrequest.reversed' and status_code <> 'R') then
    update public.onekhusa_webhook_events set status='quarantined',
      processing_error='Webhook payload does not satisfy the settlement contract'
    where id=p_event_id;
    return 'quarantined';
  end if;

  select * into intent_row
  from public.onekhusa_payment_intents
  where school_id=merchant_row.school_id
    and merchant_account_number=event_row.merchant_account_number
    and provider_reference=reference_number
  for update;

  if intent_row.id is null or intent_row.amount <> transaction_amount then
    update public.onekhusa_webhook_events set status='quarantined',
      processing_error='No matching school payment intent or amount mismatch'
    where id=p_event_id;
    return 'quarantined';
  end if;

  if event_row.event_code='payrequest.success' then
    if intent_row.status='succeeded' then
      update public.onekhusa_webhook_events set status='processed', processed_at=now()
      where id=p_event_id;
      return 'duplicate';
    end if;
    if intent_row.status <> 'pending' then
      update public.onekhusa_webhook_events set status='quarantined',
        processing_error='Payment intent is not pending'
      where id=p_event_id;
      return 'quarantined';
    end if;

    perform 1 from public.student_invoices
    where school_id=intent_row.school_id and id=intent_row.invoice_id and status='issued'
    for update;
    if not found then
      update public.onekhusa_webhook_events set status='quarantined',
        processing_error='Invoice is not issued'
      where id=p_event_id;
      return 'quarantined';
    end if;

    select coalesce(sum(line_total),0) into invoice_total
    from public.student_invoice_lines
    where school_id=intent_row.school_id and invoice_id=intent_row.invoice_id;
    select invoice_total + coalesce(sum(case when adjustment_type='debit' then amount else -amount end),0)
    into invoice_total
    from public.student_fee_adjustments
    where school_id=intent_row.school_id and invoice_id=intent_row.invoice_id and status='approved';
    select coalesce(sum(a.amount),0) into paid_total
    from public.fee_payment_allocations a
    join public.fee_payments p on p.school_id=a.school_id and p.id=a.payment_id
    where a.school_id=intent_row.school_id and a.invoice_id=intent_row.invoice_id and p.status='confirmed';

    if transaction_amount > invoice_total-paid_total then
      update public.onekhusa_webhook_events set status='quarantined',
        processing_error='Confirmed amount exceeds the remaining invoice balance'
      where id=p_event_id;
      return 'quarantined';
    end if;

    receipt := 'EDU-' || to_char(transaction_date,'YYYY') || '-'
      || lpad(nextval('public.fee_receipt_number_seq')::text,8,'0');

    insert into public.fee_payments(
      school_id,receipt_number,amount,currency_code,payment_method,status,
      payer_name,reference,notes,paid_at,recorded_by
    ) values (
      intent_row.school_id,receipt,intent_row.amount,intent_row.currency_code,
      'mobile_money','confirmed',
      coalesce(event_row.payload->>'sourceAccountName',''),
      event_row.payload->>'transactionReferenceNumber',
      'OneKhusa Request-To-Pay settlement',transaction_date,actor_id
    ) returning * into payment_row;

    insert into public.fee_payment_allocations(school_id,payment_id,invoice_id,amount)
    values(intent_row.school_id,payment_row.id,intent_row.invoice_id,intent_row.amount);

    update public.onekhusa_payment_intents
    set status='succeeded',provider_transaction_reference=event_row.transaction_reference,
      settled_at=transaction_date,updated_at=now()
    where id=intent_row.id and school_id=intent_row.school_id;

    insert into public.onekhusa_transaction_ledger(
      school_id,payment_intent_id,webhook_event_id,merchant_account_number,
      provider_transaction_reference,entry_type,amount,currency_code,fee_payment_id
    ) values (
      intent_row.school_id,intent_row.id,p_event_id,event_row.merchant_account_number,
      event_row.transaction_reference,'collection',intent_row.amount,intent_row.currency_code,payment_row.id
    );

    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(intent_row.school_id,actor_id,'finance.onekhusa.collection.settled','fee_payment',payment_row.id,
      jsonb_build_object('invoice_id',intent_row.invoice_id,'payment_intent_id',intent_row.id,
        'provider_transaction_reference',event_row.transaction_reference,'amount',intent_row.amount));

  else
    select * into payment_row
    from public.fee_payments
    where school_id=intent_row.school_id
      and reference=event_row.transaction_reference
      and status='confirmed'
    for update;

    if payment_row.id is null or intent_row.status <> 'succeeded' then
      update public.onekhusa_webhook_events set status='quarantined',
        processing_error='Reversal does not match a previously settled payment'
      where id=p_event_id;
      return 'quarantined';
    end if;

    update public.fee_payments
    set status='reversed',reversed_by=actor_id,reversed_at=transaction_date,
      reversal_reason='OneKhusa provider reversal'
    where id=payment_row.id and school_id=intent_row.school_id;

    update public.onekhusa_payment_intents
    set status='reversed',settled_at=null,updated_at=now()
    where id=intent_row.id and school_id=intent_row.school_id;

    insert into public.onekhusa_transaction_ledger(
      school_id,payment_intent_id,webhook_event_id,merchant_account_number,
      provider_transaction_reference,entry_type,amount,currency_code,fee_payment_id
    ) values (
      intent_row.school_id,intent_row.id,p_event_id,event_row.merchant_account_number,
      event_row.transaction_reference,'reversal',intent_row.amount,intent_row.currency_code,payment_row.id
    );

    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(intent_row.school_id,actor_id,'finance.onekhusa.collection.reversed','fee_payment',payment_row.id,
      jsonb_build_object('invoice_id',intent_row.invoice_id,'payment_intent_id',intent_row.id,
        'provider_transaction_reference',event_row.transaction_reference,'amount',intent_row.amount));
  end if;

  update public.onekhusa_webhook_events
  set status='processed',processed_at=now(),processing_error=''
  where id=p_event_id;
  return 'processed';
exception when others then
  update public.onekhusa_webhook_events
  set processing_error='Settlement processing failed; safe retry required'
  where id=p_event_id and status='received';
  raise;
end;
$function$;

revoke all on function private.process_onekhusa_webhook_event(uuid) from public, anon, authenticated;
revoke all on function private.prevent_onekhusa_ledger_mutation() from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.process_onekhusa_webhook_event(uuid) to service_role;

comment on table public.onekhusa_transaction_ledger is
  'Append-only audit ledger for OneKhusa collection settlements and reversals; not a pooled school wallet.';
comment on function private.process_onekhusa_webhook_event(uuid) is
  'Trusted server-only atomic processor. Matches verified events to a school merchant and exact invoice intent before writing the existing fee ledger.';
