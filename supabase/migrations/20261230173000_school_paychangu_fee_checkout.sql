-- Complete the online student-fee checkout lifecycle for connected school merchants.
alter table private.school_fee_paychangu_checkout_sessions
  add column if not exists created_by uuid references public.users(id) on delete restrict;
alter table private.school_paychangu_connections
  add column if not exists connected_by uuid references public.users(id) on delete restrict;

alter table public.fee_payments drop constraint if exists fee_payments_payment_method_check;
alter table public.fee_payments add constraint fee_payments_payment_method_check
  check (payment_method = any (array['cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other','paychangu']));

create or replace function public.create_school_fee_paychangu_checkout_intent(
  p_school_id uuid, p_student_id uuid, p_academic_year_id uuid,
  p_amount numeric, p_tx_ref text, p_idempotency_key text, p_actor_auth_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  connection_row private.school_paychangu_connections%rowtype;
  existing private.school_fee_paychangu_checkout_sessions%rowtype;
  charge_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding numeric(14,2);
  currency text;
  creator_user_id uuid;
  created private.school_fee_paychangu_checkout_sessions%rowtype;
begin
  if p_school_id is null or p_student_id is null or p_academic_year_id is null
    or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2)
    or p_tx_ref !~ '^[A-Za-z0-9_-]{12,100}$'
    or p_idempotency_key is null or length(p_idempotency_key) < 8 or length(p_idempotency_key) > 120
    or p_actor_auth_user_id is null then
    raise exception 'A valid student, academic year, amount and idempotency key are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_student_id::text||':'||p_academic_year_id::text,0));
  select * into existing from private.school_fee_paychangu_checkout_sessions
    where school_id=p_school_id and idempotency_key=p_idempotency_key;
  if found then
    if existing.student_id<>p_student_id or existing.academic_year_id<>p_academic_year_id
      or existing.amount<>p_amount then raise exception 'Idempotency key was reused for a different fee checkout'; end if;
    if existing.status in ('pending','checkout_created') and existing.expires_at<=now() then
      update private.school_fee_paychangu_checkout_sessions set status='expired',updated_at=now()
        where id=existing.id returning * into existing;
    end if;
    return jsonb_build_object('txRef',existing.tx_ref,'status',existing.status,
      'amount',existing.amount,'currency',existing.currency,'checkoutUrl',existing.checkout_url,
      'expiresAt',existing.expires_at);
  end if;
  select * into connection_row from private.school_paychangu_connections
    where school_id=p_school_id and status='connected' for update;
  if not found or connection_row.access_token_ciphertext='' then
    raise exception 'This school has not connected an active PayChangu merchant account';
  end if;
  select u.id into creator_user_id
    from public.users u join public.school_memberships m on m.user_id=u.id
    where u.auth_user_id=p_actor_auth_user_id and u.status='active'
      and m.school_id=p_school_id and m.status='active';
  if creator_user_id is null then raise exception 'The payment link creator is no longer an active school member'; end if;
  if exists(select 1 from private.school_fee_paychangu_checkout_sessions s
    where s.school_id=p_school_id and s.student_id=p_student_id
      and s.academic_year_id=p_academic_year_id
      and s.status in ('pending','checkout_created') and s.expires_at>now()) then
    raise exception 'An online fee checkout is already pending for this student and academic year';
  end if;
  select coalesce(sum(c.amount),0)::numeric(14,2), min(c.currency_code)
    into charge_total,currency
  from public.student_fee_charges c
  join public.students s on s.id=c.student_id and s.school_id=c.school_id
  join public.academic_years y on y.id=c.academic_year_id and y.school_id=c.school_id
  where c.school_id=p_school_id and c.student_id=p_student_id
    and c.academic_year_id=p_academic_year_id;
  if charge_total<=0 or currency is null then raise exception 'No fee charges exist for this student and academic year'; end if;
  select coalesce(sum(a.amount),0)::numeric(14,2) into paid_total
  from public.fee_payment_account_allocations a
  join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
  where a.school_id=p_school_id and a.student_id=p_student_id
    and a.academic_year_id=p_academic_year_id and p.status='confirmed';
  outstanding:=charge_total-paid_total;
  if outstanding<=0 or p_amount>outstanding then raise exception 'Checkout amount exceeds the outstanding student fee balance'; end if;
  insert into private.school_fee_paychangu_checkout_sessions(
    school_id,student_id,academic_year_id,tx_ref,idempotency_key,amount,currency,provider_mode,created_by
  ) values(p_school_id,p_student_id,p_academic_year_id,p_tx_ref,p_idempotency_key,p_amount,currency,connection_row.mode,creator_user_id)
  returning * into created;
  return jsonb_build_object('txRef',created.tx_ref,'status',created.status,
    'amount',created.amount,'currency',created.currency,'expiresAt',created.expires_at,
    'mode',connection_row.mode);
end;
$$;

create or replace function public.attach_school_fee_paychangu_checkout(p_tx_ref text,p_checkout_url text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare target private.school_fee_paychangu_checkout_sessions%rowtype;
begin
  if p_checkout_url is null or p_checkout_url !~ '^https://([A-Za-z0-9-]+\.)*paychangu\.com/' then
    raise exception 'A valid PayChangu checkout URL is required';
  end if;
  update private.school_fee_paychangu_checkout_sessions set checkout_url=p_checkout_url,
    status='checkout_created',updated_at=now()
  where tx_ref=p_tx_ref and status in ('pending','checkout_created') and expires_at>now()
  returning * into target;
  if not found then
    select * into target from private.school_fee_paychangu_checkout_sessions where tx_ref=p_tx_ref;
    if not found or target.status<>'checkout_created' or target.checkout_url<>p_checkout_url then
      raise exception 'Fee checkout session could not be attached';
    end if;
  end if;
  return jsonb_build_object('txRef',target.tx_ref,'status',target.status,'checkoutUrl',target.checkout_url);
end;
$$;

create or replace function public.get_school_fee_paychangu_checkout_intent(p_tx_ref text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('txRef',s.tx_ref,'schoolId',s.school_id,'studentId',s.student_id,
    'academicYearId',s.academic_year_id,'status',s.status,'amount',s.amount,'currency',s.currency,
    'expiresAt',s.expires_at,'mode',s.provider_mode,'paymentId',s.fee_payment_id)
  from private.school_fee_paychangu_checkout_sessions s where s.tx_ref=p_tx_ref;
$$;

create or replace function public.confirm_school_fee_paychangu_payment(
  p_tx_ref text,p_provider_reference text,p_paid_amount numeric,p_currency text,p_provider_mode text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  target private.school_fee_paychangu_checkout_sessions%rowtype;
  connection_row private.school_paychangu_connections%rowtype;
  payment_id uuid;
  receipt text;
  actor_id uuid;
  charge_total numeric(14,2);
  paid_total numeric(14,2);
  result jsonb;
begin
  select * into target from private.school_fee_paychangu_checkout_sessions
    where tx_ref=p_tx_ref for update;
  if not found then raise exception 'Fee checkout reference was not found'; end if;
  if target.status='confirmed' then
    return jsonb_build_object('status','confirmed','txRef',target.tx_ref,
      'paymentId',target.fee_payment_id,'paidAmount',target.paid_amount);
  end if;
  if target.status<>'checkout_created' or target.expires_at<now()
    or p_provider_reference is null or length(btrim(p_provider_reference))<1
    or p_paid_amount is null or p_paid_amount<>target.amount
    or p_currency<>target.currency or p_provider_mode not in ('test','live') then
    raise exception 'PayChangu payment does not match the pending student fee checkout';
  end if;
  select * into connection_row from private.school_paychangu_connections
    where school_id=target.school_id and status='connected' for update;
  if not found or connection_row.mode<>p_provider_mode or target.created_by is null then
    raise exception 'The school PayChangu merchant connection is unavailable or does not match the payment mode';
  end if;
  actor_id:=target.created_by;
  perform pg_advisory_xact_lock(hashtextextended(target.school_id::text||':'||
    target.student_id::text||':'||target.academic_year_id::text,0));
  select coalesce(sum(c.amount),0)::numeric(14,2) into charge_total
    from public.student_fee_charges c
    where c.school_id=target.school_id and c.student_id=target.student_id
      and c.academic_year_id=target.academic_year_id;
  select coalesce(sum(a.amount),0)::numeric(14,2) into paid_total
    from public.fee_payment_account_allocations a
    join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
    where a.school_id=target.school_id and a.student_id=target.student_id
      and a.academic_year_id=target.academic_year_id and p.status='confirmed';
  if charge_total<=0 or target.amount>charge_total-paid_total then
    raise exception 'The student outstanding balance changed after this checkout was created';
  end if;
  -- Mark this intent confirmed inside the same transaction before inserting its
  -- allocation; this releases the pending-payment guard only for this verified payment.
  update private.school_fee_paychangu_checkout_sessions
    set status='confirmed',updated_at=now() where id=target.id;
  if exists(select 1 from public.fee_payment_account_allocations a
    join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
    where a.school_id=target.school_id and a.student_id=target.student_id
      and a.academic_year_id=target.academic_year_id and p.status='confirmed'
      and (select coalesce(sum(c.amount),0) from public.student_fee_charges c
        where c.school_id=target.school_id and c.student_id=target.student_id
          and c.academic_year_id=target.academic_year_id)
        <= (select coalesce(sum(a2.amount),0) from public.fee_payment_account_allocations a2
          join public.fee_payments p2 on p2.id=a2.payment_id and p2.school_id=a2.school_id
          where a2.school_id=target.school_id and a2.student_id=target.student_id
            and a2.academic_year_id=target.academic_year_id and p2.status='confirmed')) then
    raise exception 'The student fee balance is already fully paid';
  end if;
  loop
    receipt:='EDU-'||to_char(now(),'YYYY')||'-'||private.random_numeric_code(8);
    exit when not exists(select 1 from public.fee_payments p where p.school_id=target.school_id and p.receipt_number=receipt);
  end loop;
  insert into public.fee_payments(
    school_id,receipt_number,amount,currency_code,payment_method,status,payer_name,
    reference,notes,paid_at,recorded_by,account_student_id,account_academic_year_id
  ) values(
    target.school_id,receipt,target.amount,target.currency,'paychangu','confirmed',
    'Online payer',btrim(p_provider_reference),
    'Verified online payment through the school''s connected PayChangu merchant account',
    now(),actor_id,target.student_id,target.academic_year_id
  ) returning id into payment_id;
  insert into public.fee_payment_account_allocations(school_id,payment_id,student_id,academic_year_id,amount)
    values(target.school_id,payment_id,target.student_id,target.academic_year_id,target.amount);
  update private.school_fee_paychangu_checkout_sessions set status='confirmed',
    provider_reference=btrim(p_provider_reference),paid_amount=p_paid_amount,
    provider_mode=p_provider_mode,confirmed_at=now(),fee_payment_id=payment_id,updated_at=now()
    where id=target.id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(target.school_id,actor_id,'finance.fee_payment.paychangu_confirmed','fee_payment',payment_id,
      jsonb_build_object('tx_ref',target.tx_ref,'provider_reference',p_provider_reference,
        'amount',target.amount,'currency',target.currency,'student_id',target.student_id));
  result:=jsonb_build_object('status','confirmed','txRef',target.tx_ref,
    'paymentId',payment_id,'receiptNumber',receipt,'amount',target.amount,'currency',target.currency);
  return result;
end;
$$;

revoke all on function public.create_school_fee_paychangu_checkout_intent(uuid,uuid,uuid,numeric,text,text,uuid) from public,anon,authenticated;
revoke all on function public.attach_school_fee_paychangu_checkout(text,text) from public,anon,authenticated;
revoke all on function public.get_school_fee_paychangu_checkout_intent(text) from public,anon,authenticated;
revoke all on function public.confirm_school_fee_paychangu_payment(text,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.create_school_fee_paychangu_checkout_intent(uuid,uuid,uuid,numeric,text,text,uuid) to service_role;
grant execute on function public.attach_school_fee_paychangu_checkout(text,text) to service_role;
grant execute on function public.get_school_fee_paychangu_checkout_intent(text) to service_role;
grant execute on function public.confirm_school_fee_paychangu_payment(text,text,numeric,text,text) to service_role;



create or replace function public.fail_school_fee_paychangu_checkout(p_tx_ref text,p_reason text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare target private.school_fee_paychangu_checkout_sessions%rowtype;
begin
  update private.school_fee_paychangu_checkout_sessions
    set status='failed',metadata=metadata||jsonb_build_object('failureReason',left(coalesce(p_reason,'provider_checkout_failed'),80)),
      updated_at=now()
    where tx_ref=p_tx_ref and status in ('pending','checkout_created')
    returning * into target;
  if not found then
    select * into target from private.school_fee_paychangu_checkout_sessions where tx_ref=p_tx_ref;
  end if;
  if target.id is null then return jsonb_build_object('status','not_found'); end if;
  return jsonb_build_object('status',target.status,'txRef',target.tx_ref);
end;
$$;
revoke all on function public.fail_school_fee_paychangu_checkout(text,text) from public,anon,authenticated;
grant execute on function public.fail_school_fee_paychangu_checkout(text,text) to service_role;

create or replace function private.guard_fee_account_allocation_during_paychangu_checkout()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if exists(select 1 from private.school_fee_paychangu_checkout_sessions s
    where s.school_id=new.school_id and s.student_id=new.student_id
      and s.academic_year_id=new.academic_year_id
      and s.status in ('pending','checkout_created') and s.expires_at>now()) then
    raise exception 'An online PayChangu fee checkout is pending for this student; complete or let it expire before recording another payment';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_fee_account_allocation_during_paychangu_checkout on public.fee_payment_account_allocations;
create trigger guard_fee_account_allocation_during_paychangu_checkout
before insert on public.fee_payment_account_allocations
for each row execute function private.guard_fee_account_allocation_during_paychangu_checkout();
revoke all on function private.guard_fee_account_allocation_during_paychangu_checkout() from public,anon,authenticated;
grant execute on function private.guard_fee_account_allocation_during_paychangu_checkout() to service_role;

-- Do not erase a merchant token while a checkout still needs verification.
create or replace function public.disconnect_school_paychangu(p_school_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from private.school_paychangu_connections where school_id=p_school_id for update;
  if exists(select 1 from private.school_fee_paychangu_checkout_sessions
    where school_id=p_school_id and status in ('pending','checkout_created') and expires_at>now()) then
    raise exception 'Wait for pending PayChangu fee checkouts to finish or expire before disconnecting';
  end if;
  update private.school_paychangu_connections
    set status='disconnected',access_token_ciphertext='',access_token_iv='',
      access_token_tag='',disconnected_at=now(),updated_at=now()
    where school_id=p_school_id;
  return jsonb_build_object('status','disconnected','schoolId',p_school_id);
end;
$$;
revoke all on function public.disconnect_school_paychangu(uuid) from public,anon,authenticated;
grant execute on function public.disconnect_school_paychangu(uuid) to service_role;
