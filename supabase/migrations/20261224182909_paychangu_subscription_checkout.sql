-- PayChangu hosted checkout lifecycle for EduManager platform subscriptions.
-- The API validates the authenticated school role; these RPCs are service-role only.
create table if not exists private.platform_subscription_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  subscription_id uuid references private.school_subscriptions(id) on delete restrict,
  plan_version_id uuid not null references private.platform_subscription_plan_versions(id) on delete restrict,
  tx_ref text not null unique check (length(tx_ref) between 12 and 100),
  idempotency_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending','checkout_created','confirmed','failed','expired')),
  amount numeric(14,2) not null check (amount > 0),
  currency char(3) not null check (currency = 'MWK'),
  billing_interval text not null check (billing_interval in ('monthly','termly','annual')),
  period_start timestamptz not null,
  period_end timestamptz not null check (period_end > period_start),
  checkout_url text,
  provider_reference text,
  paid_amount numeric(14,2),
  provider_mode text,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  confirmed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists platform_subscription_checkout_school_history
  on private.platform_subscription_checkout_sessions(school_id, created_at desc);
create index if not exists platform_subscription_checkout_pending_expiry
  on private.platform_subscription_checkout_sessions(expires_at)
  where status in ('pending','checkout_created');

revoke all on private.platform_subscription_checkout_sessions from public, anon, authenticated;
grant all on private.platform_subscription_checkout_sessions to service_role;

create or replace function public.create_school_paychangu_checkout_intent(
  p_school_id uuid, p_plan_version_id uuid, p_tx_ref text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  current_subscription private.school_subscriptions%rowtype;
  current_version private.platform_subscription_plan_versions%rowtype;
  start_at timestamptz;
  end_at timestamptz;
  created_intent private.platform_subscription_checkout_sessions%rowtype;
  prior_intent private.platform_subscription_checkout_sessions%rowtype;
begin
  if p_school_id is null or p_plan_version_id is null
    or p_tx_ref is null or p_tx_ref !~ '^[A-Za-z0-9_-]{12,100}$'
    or p_idempotency_key is null or length(p_idempotency_key) < 8 or length(p_idempotency_key) > 120
  then raise exception 'A valid school, plan, transaction reference and idempotency key are required'; end if;

  select * into prior_intent from private.platform_subscription_checkout_sessions
    where idempotency_key = p_idempotency_key;
  if found then
    if prior_intent.school_id <> p_school_id or prior_intent.plan_version_id <> p_plan_version_id then
      raise exception 'Idempotency key was already used for a different checkout';
    end if;
    return jsonb_build_object(
      'checkoutSessionId',prior_intent.id,'txRef',prior_intent.tx_ref,'status',prior_intent.status,
      'amount',prior_intent.amount,'currency',prior_intent.currency,'planName',
      (select display_name from private.platform_subscription_plans p
        join private.platform_subscription_plan_versions v on v.plan_id=p.id
        where v.id=prior_intent.plan_version_id),
      'billingInterval',prior_intent.billing_interval,'periodStart',prior_intent.period_start,
      'periodEnd',prior_intent.period_end,'checkoutUrl',prior_intent.checkout_url
    );
  end if;

  select * into target_version from private.platform_subscription_plan_versions
    where id=p_plan_version_id and status='active'
      and effective_from is not null and effective_from <= now()
      and currency='MWK' and amount is not null and amount > 0
      and amount = round(amount,0);
  if not found then raise exception 'The selected plan version is not active, priced in MWK, or payable'; end if;
  select * into target_plan from private.platform_subscription_plans
    where id=target_version.plan_id and status='active';
  if not found then raise exception 'The selected subscription plan is not active'; end if;

  select * into current_subscription from private.school_subscriptions
    where school_id=p_school_id and status not in ('cancelled','expired')
    order by created_at desc limit 1 for update;

  if current_subscription.id is not null and current_subscription.status='active' then
    select * into current_version from private.platform_subscription_plan_versions
      where id=current_subscription.plan_version_id;
    if current_version.id is null
      or current_version.plan_id <> target_version.plan_id
      or current_version.billing_interval <> target_version.billing_interval
      or coalesce(current_version.limits->>'maxStudents','__none__')
        <> coalesce(target_version.limits->>'maxStudents','__none__')
    then
      raise exception 'Changing a paid plan, billing cycle or student bracket requires a separately approved billing policy; use the current plan to renew';
    end if;
  end if;

  start_at := now();
  if current_subscription.id is not null and current_subscription.status = 'active'
    and current_subscription.current_period_end > now()
  then start_at := current_subscription.current_period_end; end if;

  end_at := case target_version.billing_interval
    when 'monthly' then start_at + interval '1 month'
    when 'termly' then start_at + interval '4 months'
    when 'annual' then start_at + interval '1 year'
  end;

  insert into private.platform_subscription_checkout_sessions(
    school_id,subscription_id,plan_version_id,tx_ref,idempotency_key,amount,currency,
    billing_interval,period_start,period_end
  ) values (
    p_school_id,case when current_subscription.id is null then null else current_subscription.id end,
    p_plan_version_id,p_tx_ref,p_idempotency_key,target_version.amount,target_version.currency,
    target_version.billing_interval,start_at,end_at
  ) returning * into created_intent;

  return jsonb_build_object(
    'checkoutSessionId',created_intent.id,'txRef',created_intent.tx_ref,'status',created_intent.status,
    'amount',created_intent.amount,'currency',created_intent.currency,'planName',target_plan.display_name,
    'billingInterval',created_intent.billing_interval,'periodStart',created_intent.period_start,
    'periodEnd',created_intent.period_end
  );
end;
$fn$;

create or replace function public.attach_school_paychangu_checkout(
  p_tx_ref text, p_checkout_url text
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  updated_intent private.platform_subscription_checkout_sessions%rowtype;
begin
  if p_checkout_url is null or p_checkout_url !~ '^https://[A-Za-z0-9.-]*paychangu\.com/'
  then raise exception 'A valid PayChangu checkout URL is required'; end if;
  update private.platform_subscription_checkout_sessions
    set checkout_url=p_checkout_url,status='checkout_created',updated_at=now()
    where tx_ref=p_tx_ref and status='pending' and expires_at > now()
    returning * into updated_intent;
  if not found then
    select * into updated_intent from private.platform_subscription_checkout_sessions where tx_ref=p_tx_ref;
    if not found or updated_intent.status <> 'checkout_created' or updated_intent.checkout_url <> p_checkout_url
    then raise exception 'Checkout session could not be attached'; end if;
  end if;
  return jsonb_build_object('txRef',updated_intent.tx_ref,'status',updated_intent.status,'checkoutUrl',updated_intent.checkout_url);
end;
$fn$;

create or replace function public.get_school_paychangu_checkout_intent(p_tx_ref text)
returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare target private.platform_subscription_checkout_sessions%rowtype;
begin
  select * into target from private.platform_subscription_checkout_sessions where tx_ref=p_tx_ref;
  if not found then return null; end if;
  return jsonb_build_object(
    'txRef',target.tx_ref,'schoolId',target.school_id,'subscriptionId',target.subscription_id,
    'planVersionId',target.plan_version_id,'status',target.status,'amount',target.amount,
    'currency',target.currency,'billingInterval',target.billing_interval,
    'periodStart',target.period_start,'periodEnd',target.period_end,'expiresAt',target.expires_at,
    'checkoutUrl',target.checkout_url
  );
end;
$fn$;

create or replace function public.confirm_school_paychangu_payment(
  p_tx_ref text, p_provider_reference text, p_paid_amount numeric, p_currency text, p_provider_mode text
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  target private.platform_subscription_checkout_sessions%rowtype;
  current_subscription private.school_subscriptions%rowtype;
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  created_subscription private.school_subscriptions%rowtype;
  created_invoice private.platform_subscription_invoices%rowtype;
  created_payment private.platform_subscription_payments%rowtype;
  invoice_number text;
  next_number bigint;
  result jsonb;
begin
  select * into target from private.platform_subscription_checkout_sessions
    where tx_ref=p_tx_ref for update;
  if not found then raise exception 'Checkout reference was not found'; end if;
  if target.status='confirmed' then
    return jsonb_build_object('status','confirmed','txRef',target.tx_ref,
      'subscriptionId',target.subscription_id,'paidAmount',target.paid_amount,
      'providerReference',target.provider_reference,'confirmedAt',target.confirmed_at);
  end if;
  if target.status <> 'checkout_created' or target.expires_at < now()
    or p_provider_reference is null or length(btrim(p_provider_reference)) < 1
    or p_paid_amount is null or p_paid_amount < target.amount
    or p_currency <> target.currency
  then raise exception 'Payment does not match a valid pending EduManager checkout'; end if;

  select * into target_version from private.platform_subscription_plan_versions where id=target.plan_version_id;
  select * into target_plan from private.platform_subscription_plans where id=target_version.plan_id;

  select * into current_subscription from private.school_subscriptions
    where school_id=target.school_id and status not in ('cancelled','expired')
    order by created_at desc limit 1 for update;

  if found then
    update private.school_subscriptions set
      plan_version_id=target.plan_version_id,status='active',
      current_period_start=case when target.period_start > now()
        then current_period_start else target.period_start end,
      current_period_end=target.period_end,
      grace_until=null,cancel_at_period_end=false,cancelled_at=null,updated_at=now()
      where id=current_subscription.id returning * into created_subscription;
  else
    insert into private.school_subscriptions(
      school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
    ) values (
      target.school_id,target.plan_version_id,'active',target.period_start,target.period_start,target.period_end
    ) returning * into created_subscription;
  end if;

  next_number := nextval('private.platform_subscription_invoice_number_seq');
  invoice_number := 'EDU-' || to_char(clock_timestamp(),'YYYY') || '-' || lpad(next_number::text,6,'0');
  insert into private.platform_subscription_invoices(
    school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total,
    line_items,issued_at,due_at,paid_at,billing_period_start,billing_period_end
  ) values (
    target.school_id,created_subscription.id,invoice_number,'paid',target.currency,
    target.amount,0,target.amount,
    jsonb_build_array(jsonb_build_object(
      'description',target_plan.display_name || ' platform subscription (' || target.billing_interval || ')',
      'planCode',target_plan.code,'planVersionId',target.plan_version_id,
      'billingInterval',target.billing_interval,'quantity',1,'unitAmount',target.amount,
      'lineTotal',target.amount,'servicePeriodStart',target.period_start,'servicePeriodEnd',target.period_end
    )),now(),now(),now(),target.period_start,target.period_end
  ) returning * into created_invoice;

  insert into private.platform_subscription_payments(
    school_id,subscription_id,invoice_id,status,method,provider,provider_reference,
    idempotency_key,amount,currency,received_at,metadata
  ) values (
    target.school_id,created_subscription.id,created_invoice.id,'confirmed','provider','paychangu',
    btrim(p_provider_reference),target.tx_ref,p_paid_amount,target.currency,now(),
    jsonb_build_object('providerMode',p_provider_mode,'expectedAmount',target.amount,
      'overpaymentAmount',greatest(p_paid_amount-target.amount,0))
  ) returning * into created_payment;

  update private.platform_subscription_checkout_sessions set
    subscription_id=created_subscription.id,status='confirmed',
    provider_reference=btrim(p_provider_reference),paid_amount=p_paid_amount,
    provider_mode=p_provider_mode,confirmed_at=now(),updated_at=now()
    where id=target.id;

  result := jsonb_build_object(
    'status','confirmed','txRef',target.tx_ref,'schoolId',target.school_id,
    'subscriptionId',created_subscription.id,'invoiceId',created_invoice.id,
    'paymentId',created_payment.id,'planName',target_plan.display_name,
    'amount',created_payment.amount,'currency',created_payment.currency,
    'periodStart',target.period_start,'periodEnd',target.period_end,
    'providerReference',created_payment.provider_reference,
    'overpaymentAmount',greatest(p_paid_amount-target.amount,0)
  );
  insert into private.platform_subscription_events(
    school_id,subscription_id,action,reason,before_state,after_state
  ) values (
    target.school_id,created_subscription.id,'platform.payment.paychangu_confirmed',
    'Verified PayChangu checkout payment',
    jsonb_build_object('checkoutStatus',target.status),
    result
  );
  return result;
end;
$fn$;

revoke all on function public.create_school_paychangu_checkout_intent(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.attach_school_paychangu_checkout(text,text) from public,anon,authenticated;
revoke all on function public.get_school_paychangu_checkout_intent(text) from public,anon,authenticated;
revoke all on function public.confirm_school_paychangu_payment(text,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.create_school_paychangu_checkout_intent(uuid,uuid,text,text) to service_role;
grant execute on function public.attach_school_paychangu_checkout(text,text) to service_role;
grant execute on function public.get_school_paychangu_checkout_intent(text) to service_role;
grant execute on function public.confirm_school_paychangu_payment(text,text,numeric,text,text) to service_role;


create or replace function public.list_school_paychangu_checkout_options()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',v.id,'planCode',p.code,'planName',p.display_name,'version',v.version,
    'currency',v.currency,'amount',v.amount,'billingInterval',v.billing_interval,
    'limits',v.limits,'entitlements',v.entitlements
  ) order by p.code,v.billing_interval,v.amount), '[]'::jsonb)
  from private.platform_subscription_plan_versions v
  join private.platform_subscription_plans p on p.id=v.plan_id
  where p.status='active' and v.status='active'
    and v.effective_from is not null and v.effective_from <= now()
    and v.currency='MWK' and v.amount is not null and v.amount > 0;
$fn$;

revoke all on function public.list_school_paychangu_checkout_options() from public,anon,authenticated;
grant execute on function public.list_school_paychangu_checkout_options() to service_role;
