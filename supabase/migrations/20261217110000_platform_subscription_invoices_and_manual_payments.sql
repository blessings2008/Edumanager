-- Founder-controlled platform invoice issuance and manual payment confirmation.
-- This does not move money or claim independent settlement verification.

create sequence if not exists private.platform_subscription_invoice_number_seq start with 1;

alter table private.platform_subscription_invoices
  add column if not exists billing_period_start timestamptz,
  add column if not exists billing_period_end timestamptz;

alter table private.platform_subscription_invoices
  drop constraint if exists platform_subscription_invoices_status_check;

alter table private.platform_subscription_invoices
  add constraint platform_subscription_invoices_status_check
  check (status in ('draft', 'issued', 'partially_paid', 'paid', 'overdue', 'void'));

alter table private.platform_subscription_invoices
  add constraint platform_subscription_invoice_period_valid
  check (billing_period_start is null or billing_period_end is null
    or billing_period_end > billing_period_start);

create unique index if not exists platform_subscription_one_invoice_per_period
  on private.platform_subscription_invoices(subscription_id,billing_period_start,billing_period_end)
  where billing_period_start is not null and billing_period_end is not null and status <> 'void';

grant usage, select on sequence private.platform_subscription_invoice_number_seq to service_role;

alter table private.platform_subscription_invoices
  add constraint platform_subscription_invoice_issued_timestamp_required
  check (status not in ('issued','partially_paid','paid','overdue') or issued_at is not null);

create or replace function private.prevent_issued_platform_invoice_edits()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.status <> 'draft'
    and (to_jsonb(new) - array['status','paid_at'])
      is distinct from (to_jsonb(old) - array['status','paid_at'])
  then
    raise exception 'Issued platform invoice snapshots are immutable';
  end if;
  return new;
end;
$fn$;

create trigger platform_subscription_invoice_immutable
before update on private.platform_subscription_invoices
for each row execute function private.prevent_issued_platform_invoice_edits();

create or replace function private.prevent_platform_payment_mutation()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'Platform payment evidence is append-only';
end;
$fn$;

create trigger platform_subscription_payment_append_only
before update or delete on private.platform_subscription_payments
for each row execute function private.prevent_platform_payment_mutation();


create or replace function public.platform_admin_issue_subscription_invoice(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_subscription_id uuid,
  p_due_at timestamptz,
  p_tax_amount numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  target_subscription private.school_subscriptions%rowtype;
  target_version private.platform_subscription_plan_versions%rowtype;
  target_plan private.platform_subscription_plans%rowtype;
  created_invoice private.platform_subscription_invoices%rowtype;
  next_number bigint;
  invoice_code text;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);

  if p_request_id is null or p_subscription_id is null or p_due_at is null
    or p_tax_amount is null or p_tax_amount < 0 or p_tax_amount <> round(p_tax_amount,2)
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A subscription, explicit due date, explicit non-negative tax amount, request ID and reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'invoice.issue')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'invoice.issue' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target_subscription
  from private.school_subscriptions
  where id=p_subscription_id
  for update;
  if not found or target_subscription.status <> 'active'
    or target_subscription.current_period_start is null
    or target_subscription.current_period_end is null
    or target_subscription.current_period_end <= target_subscription.current_period_start
  then
    raise exception 'An active subscription with a valid billing period is required';
  end if;

  select * into target_version
  from private.platform_subscription_plan_versions
  where id=target_subscription.plan_version_id;
  if not found or target_version.amount is null or target_version.amount <= 0 then
    raise exception 'A positive configured plan price is required to issue an invoice';
  end if;

  select * into target_plan
  from private.platform_subscription_plans
  where id=target_version.plan_id;

  if exists (
    select 1 from private.platform_subscription_invoices i
    where i.subscription_id=target_subscription.id
      and i.billing_period_start=target_subscription.current_period_start
      and i.billing_period_end=target_subscription.current_period_end
      and i.status <> 'void'
  ) then
    raise exception 'An invoice already exists for this subscription period';
  end if;

  next_number := nextval('private.platform_subscription_invoice_number_seq');
  invoice_code := 'EDU-' || to_char(clock_timestamp(),'YYYY') || '-' || lpad(next_number::text,6,'0');

  insert into private.platform_subscription_invoices(
    school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total,
    line_items,issued_at,due_at,billing_period_start,billing_period_end
  ) values (
    target_subscription.school_id,target_subscription.id,invoice_code,'issued',
    target_version.currency,target_version.amount,p_tax_amount,
    target_version.amount+p_tax_amount,
    jsonb_build_array(jsonb_build_object(
      'description',target_plan.display_name || ' platform subscription (' || target_version.billing_interval || ')',
      'planCode',target_plan.code,
      'planVersionId',target_version.id,
      'billingInterval',target_version.billing_interval,
      'quantity',1,
      'unitAmount',target_version.amount,
      'lineTotal',target_version.amount,
      'servicePeriodStart',target_subscription.current_period_start,
      'servicePeriodEnd',target_subscription.current_period_end
    )),
    clock_timestamp(),p_due_at,target_subscription.current_period_start,target_subscription.current_period_end
  ) returning * into created_invoice;

  response_payload := jsonb_build_object(
    'invoiceId',created_invoice.id,
    'invoiceNumber',created_invoice.invoice_number,
    'schoolId',created_invoice.school_id,
    'subscriptionId',created_invoice.subscription_id,
    'status',created_invoice.status,
    'currency',created_invoice.currency,
    'subtotal',created_invoice.subtotal,
    'taxAmount',created_invoice.tax_amount,
    'total',created_invoice.total,
    'dueAt',created_invoice.due_at,
    'issuedAt',created_invoice.issued_at,
    'billingPeriodStart',created_invoice.billing_period_start,
    'billingPeriodEnd',created_invoice.billing_period_end
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    school_id,subscription_id,actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    target_subscription.school_id,target_subscription.id,p_actor_auth_user_id,
    'platform.invoice.issued',btrim(p_reason),'{}'::jsonb,response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_issue_subscription_invoice(uuid,uuid,uuid,timestamptz,numeric,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_issue_subscription_invoice(uuid,uuid,uuid,timestamptz,numeric,text)
  to service_role;

create or replace function public.platform_admin_confirm_subscription_payment(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_invoice_id uuid,
  p_amount numeric,
  p_currency text,
  p_payment_reference text,
  p_received_at timestamptz,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  target_invoice private.platform_subscription_invoices%rowtype;
  paid_before numeric(14,2);
  paid_after numeric(14,2);
  outstanding numeric(14,2);
  created_payment private.platform_subscription_payments%rowtype;
  next_invoice_status text;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);

  if p_request_id is null or p_invoice_id is null or p_amount is null or p_amount <= 0
    or p_amount <> round(p_amount,2)
    or p_currency is null or p_currency !~ '^[A-Z]{3}
    or nullif(btrim(p_payment_reference),'') is null
    or length(btrim(p_payment_reference)) > 160
    or p_received_at is null or p_received_at > clock_timestamp()
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A valid invoice, positive amount, currency, payment reference, received date and reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'payment.confirm')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'payment.confirm' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target_invoice
  from private.platform_subscription_invoices
  where id=p_invoice_id
  for update;
  if not found or target_invoice.status not in ('issued','partially_paid','overdue') then
    raise exception 'Only an outstanding issued invoice can receive a payment';
  end if;
  if target_invoice.currency <> p_currency then
    raise exception 'Payment currency must match the invoice currency';
  end if;

  select coalesce(sum(amount),0) into paid_before
  from private.platform_subscription_payments
  where invoice_id=target_invoice.id and status='confirmed';
  outstanding := target_invoice.total - paid_before;
  if p_amount > outstanding then
    raise exception 'Payment amount exceeds the invoice outstanding balance';
  end if;

  insert into private.platform_subscription_payments(
    school_id,subscription_id,invoice_id,status,method,provider_reference,
    idempotency_key,amount,currency,received_at,confirmed_by_auth_user_id,metadata
  ) values (
    target_invoice.school_id,target_invoice.subscription_id,target_invoice.id,
    'confirmed','manual',btrim(p_payment_reference),p_request_id::text,
    p_amount,p_currency,p_received_at,p_actor_auth_user_id,
    jsonb_build_object('reason',btrim(p_reason),'recordedAs','manual_confirmation')
  ) returning * into created_payment;

  paid_after := paid_before + created_payment.amount;
  next_invoice_status := case when paid_after >= target_invoice.total then 'paid' else 'partially_paid' end;

  update private.platform_subscription_invoices
    set status=next_invoice_status,
        paid_at=case when next_invoice_status='paid' then clock_timestamp() else null end
    where id=target_invoice.id;

  response_payload := jsonb_build_object(
    'paymentId',created_payment.id,
    'invoiceId',target_invoice.id,
    'invoiceNumber',target_invoice.invoice_number,
    'paymentStatus',created_payment.status,
    'invoiceStatus',next_invoice_status,
    'amount',created_payment.amount,
    'currency',created_payment.currency,
    'paymentReference',created_payment.provider_reference,
    'receivedAt',created_payment.received_at,
    'paidTotal',paid_after,
    'outstanding',greatest(target_invoice.total-paid_after,0)
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    school_id,subscription_id,actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    target_invoice.school_id,target_invoice.subscription_id,p_actor_auth_user_id,
    'platform.payment.manually_confirmed',btrim(p_reason),
    jsonb_build_object('invoiceStatus',target_invoice.status,'paidTotal',paid_before),
    response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_confirm_subscription_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_confirm_subscription_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,text)
  to service_role;

create or replace function public.platform_admin_list_subscription_invoices(p_actor_auth_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  result jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,
    'invoiceNumber',i.invoice_number,
    'schoolId',i.school_id,
    'schoolName',s.name,
    'subscriptionId',i.subscription_id,
    'status',i.status,
    'currency',i.currency,
    'subtotal',i.subtotal,
    'taxAmount',i.tax_amount,
    'total',i.total,
    'paidTotal',coalesce((select sum(pay.amount) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id and pay.status='confirmed'),0),
    'outstanding',greatest(i.total-coalesce((select sum(pay.amount) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id and pay.status='confirmed'),0),0),
    'lineItems',i.line_items,
    'issuedAt',i.issued_at,
    'dueAt',i.due_at,
    'paidAt',i.paid_at,
    'billingPeriodStart',i.billing_period_start,
    'billingPeriodEnd',i.billing_period_end,
    'payments',coalesce((select jsonb_agg(jsonb_build_object(
      'id',pay.id,'amount',pay.amount,'currency',pay.currency,'status',pay.status,
      'reference',pay.provider_reference,'receivedAt',pay.received_at,'method',pay.method
    ) order by pay.received_at desc) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id), '[]'::jsonb)
  ) order by i.created_at desc), '[]'::jsonb)
  into result
  from private.platform_subscription_invoices i
  join public.schools s on s.id=i.school_id;
  return result;
end;
$fn$;

revoke all on function public.platform_admin_list_subscription_invoices(uuid) from public,anon,authenticated;
grant execute on function public.platform_admin_list_subscription_invoices(uuid) to service_role;

    or nullif(btrim(p_payment_reference),'') is null
    or length(btrim(p_payment_reference)) > 160
    or p_received_at is null or p_received_at > clock_timestamp()
    or nullif(btrim(p_reason),'') is null
    or length(btrim(p_reason)) < 3 or length(btrim(p_reason)) > 500
  then
    raise exception 'A valid invoice, positive amount, currency, payment reference, received date and reason are required';
  end if;

  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'payment.confirm')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result
      into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor <> p_actor_auth_user_id or prior_action <> 'payment.confirm' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target_invoice
  from private.platform_subscription_invoices
  where id=p_invoice_id
  for update;
  if not found or target_invoice.status not in ('issued','partially_paid','overdue') then
    raise exception 'Only an outstanding issued invoice can receive a payment';
  end if;
  if target_invoice.currency <> p_currency then
    raise exception 'Payment currency must match the invoice currency';
  end if;

  select coalesce(sum(amount),0) into paid_before
  from private.platform_subscription_payments
  where invoice_id=target_invoice.id and status='confirmed';
  outstanding := target_invoice.total - paid_before;
  if p_amount > outstanding then
    raise exception 'Payment amount exceeds the invoice outstanding balance';
  end if;

  insert into private.platform_subscription_payments(
    school_id,subscription_id,invoice_id,status,method,provider_reference,
    idempotency_key,amount,currency,received_at,confirmed_by_auth_user_id,metadata
  ) values (
    target_invoice.school_id,target_invoice.subscription_id,target_invoice.id,
    'confirmed','manual',btrim(p_payment_reference),p_request_id::text,
    p_amount,p_currency,p_received_at,p_actor_auth_user_id,
    jsonb_build_object('reason',btrim(p_reason),'recordedAs','manual_confirmation')
  ) returning * into created_payment;

  paid_after := paid_before + created_payment.amount;
  next_invoice_status := case when paid_after >= target_invoice.total then 'paid' else 'partially_paid' end;

  update private.platform_subscription_invoices
    set status=next_invoice_status,
        paid_at=case when next_invoice_status='paid' then clock_timestamp() else null end
    where id=target_invoice.id;

  response_payload := jsonb_build_object(
    'paymentId',created_payment.id,
    'invoiceId',target_invoice.id,
    'invoiceNumber',target_invoice.invoice_number,
    'paymentStatus',created_payment.status,
    'invoiceStatus',next_invoice_status,
    'amount',created_payment.amount,
    'currency',created_payment.currency,
    'paymentReference',created_payment.provider_reference,
    'receivedAt',created_payment.received_at,
    'paidTotal',paid_after,
    'outstanding',greatest(target_invoice.total-paid_after,0)
  );

  update private.platform_subscription_admin_requests
    set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    school_id,subscription_id,actor_auth_user_id,action,reason,before_state,after_state,request_id
  ) values (
    target_invoice.school_id,target_invoice.subscription_id,p_actor_auth_user_id,
    'platform.payment.manually_confirmed',btrim(p_reason),
    jsonb_build_object('invoiceStatus',target_invoice.status,'paidTotal',paid_before),
    response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

revoke all on function public.platform_admin_confirm_subscription_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,text)
  from public,anon,authenticated;
grant execute on function public.platform_admin_confirm_subscription_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,text)
  to service_role;

create or replace function public.platform_admin_list_subscription_invoices(p_actor_auth_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  result jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,
    'invoiceNumber',i.invoice_number,
    'schoolId',i.school_id,
    'schoolName',s.name,
    'subscriptionId',i.subscription_id,
    'status',i.status,
    'currency',i.currency,
    'subtotal',i.subtotal,
    'taxAmount',i.tax_amount,
    'total',i.total,
    'paidTotal',coalesce((select sum(pay.amount) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id and pay.status='confirmed'),0),
    'outstanding',greatest(i.total-coalesce((select sum(pay.amount) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id and pay.status='confirmed'),0),0),
    'lineItems',i.line_items,
    'issuedAt',i.issued_at,
    'dueAt',i.due_at,
    'paidAt',i.paid_at,
    'billingPeriodStart',i.billing_period_start,
    'billingPeriodEnd',i.billing_period_end,
    'payments',coalesce((select jsonb_agg(jsonb_build_object(
      'id',pay.id,'amount',pay.amount,'currency',pay.currency,'status',pay.status,
      'reference',pay.provider_reference,'receivedAt',pay.received_at,'method',pay.method
    ) order by pay.received_at desc) from private.platform_subscription_payments pay
      where pay.invoice_id=i.id), '[]'::jsonb)
  ) order by i.created_at desc), '[]'::jsonb)
  into result
  from private.platform_subscription_invoices i
  join public.schools s on s.id=i.school_id;
  return result;
end;
$fn$;

revoke all on function public.platform_admin_list_subscription_invoices(uuid) from public,anon,authenticated;
grant execute on function public.platform_admin_list_subscription_invoices(uuid) to service_role;
