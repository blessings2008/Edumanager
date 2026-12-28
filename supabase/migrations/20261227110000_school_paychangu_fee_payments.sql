-- School-owned PayChangu Connect accounts and student fee checkout intents.
-- Proposed migration: validate in a disposable PostgreSQL database before applying.

create table if not exists public.school_paychangu_connect_requests (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  school_id uuid not null references public.schools(id) on delete cascade,
  initiated_by uuid not null references public.users(id) on delete restrict,
  mode text not null check (mode in ('test','live')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.school_paychangu_connection_versions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  access_token_ciphertext text not null,
  access_token_iv text not null,
  access_token_tag text not null,
  provider_account_id text,
  provider_account_name text,
  mode text not null check (mode in ('test','live')),
  connected_by uuid not null references public.users(id) on delete restrict,
  connected_at timestamptz not null default now(),
  constraint school_paychangu_connection_version_token_nonblank check (
    length(access_token_ciphertext)>20 and length(access_token_iv)>8 and length(access_token_tag)>8
  ),
  unique(school_id,id)
);

alter table public.school_paychangu_connection_versions enable row level security;
revoke all on public.school_paychangu_connection_versions from anon,authenticated;
grant all on public.school_paychangu_connection_versions to service_role;

create table if not exists public.school_paychangu_connections (
  school_id uuid primary key references public.schools(id) on delete cascade,
  connection_version_id uuid not null references public.school_paychangu_connection_versions(id) on delete restrict,
  access_token_ciphertext text not null,
  access_token_iv text not null,
  access_token_tag text not null,
  provider_account_id text,
  provider_account_name text,
  mode text not null check (mode in ('test','live')),
  status text not null default 'connected' check (status in ('connected','disconnected','revoked')),
  connected_by uuid not null references public.users(id) on delete restrict,
  connected_at timestamptz not null default now(),
  revoked_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint school_paychangu_connection_token_nonblank check (
    length(access_token_ciphertext) > 20 and length(access_token_iv) > 8 and length(access_token_tag) > 8
  )
);

create table if not exists public.school_paychangu_fee_payment_intents (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  student_id uuid not null,
  academic_year_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null check (currency_code = 'MWK'),
  mode text not null check (mode in ('test','live')),
  connection_version_id uuid references public.school_paychangu_connection_versions(id) on delete set null,
  payer_name text not null default '',
  payer_email text,
  tx_ref text not null unique check (tx_ref ~ '^edu_fee_[A-Za-z0-9_-]{12,100}$'),
  checkout_url text,
  status text not null default 'pending' check (status in ('pending','checkout_created','confirmed','review_required','expired','failed')),
  provider_reference text,
  provider_channel text,
  provider_paid_amount numeric(14,2),
  fee_payment_id uuid,
  created_by uuid not null references public.users(id) on delete restrict,
  expires_at timestamptz not null default (now() + interval '2 hours'),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  reviewed_at timestamptz,
  review_reason text,
  failure_reason text,
  constraint school_paychangu_fee_intent_student_fk
    foreign key (school_id, student_id) references public.students(school_id, id) on delete restrict,
  constraint school_paychangu_fee_intent_year_fk
    foreign key (school_id, academic_year_id) references public.academic_years(school_id, id) on delete restrict,
  constraint school_paychangu_fee_intent_payment_fk
    foreign key (school_id, fee_payment_id) references public.fee_payments(school_id, id) on delete restrict
);

create unique index if not exists school_paychangu_fee_intent_provider_reference_unique
  on public.school_paychangu_fee_payment_intents(school_id, provider_reference)
  where provider_reference is not null;
create index if not exists school_paychangu_fee_intents_student_status_idx
  on public.school_paychangu_fee_payment_intents(school_id, student_id, academic_year_id, status, expires_at);
create index if not exists school_paychangu_fee_intents_connection_version_idx
  on public.school_paychangu_fee_payment_intents(school_id,connection_version_id,status);

alter table public.school_paychangu_connect_requests enable row level security;
alter table public.school_paychangu_connections enable row level security;
alter table public.school_paychangu_fee_payment_intents enable row level security;

revoke all on public.school_paychangu_connect_requests from anon, authenticated;
revoke all on public.school_paychangu_connections from anon, authenticated;
revoke all on public.school_paychangu_fee_payment_intents from anon, authenticated;
grant all on public.school_paychangu_connect_requests to service_role;
grant all on public.school_paychangu_connections to service_role;
grant all on public.school_paychangu_fee_payment_intents to service_role;

create or replace function public.create_school_paychangu_connect_request(
  p_school_id uuid, p_actor_user_id uuid, p_state_hash text, p_mode text
) returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_state_hash is null or p_state_hash !~ '^[a-f0-9]{64}$' or p_mode is null or p_mode not in ('test','live') then
    raise exception 'Invalid PayChangu Connect request';
  end if;
  if not exists (
    select 1 from public.school_memberships m
    join public.users u on u.id=m.user_id and u.status='active'
    where m.school_id=p_school_id and m.user_id=p_actor_user_id and m.status='active'
      and m.role in ('school_owner','school_admin')
  ) then raise exception 'An active school owner or admin is required to connect a merchant account'; end if;
  delete from public.school_paychangu_connect_requests where expires_at<=now() or consumed_at is not null;
  insert into public.school_paychangu_connect_requests(state_hash,school_id,initiated_by,mode,expires_at)
  values(p_state_hash,p_school_id,p_actor_user_id,p_mode,now()+interval '10 minutes');
  return jsonb_build_object('created',true,'expiresAt',now()+interval '10 minutes');
end;
$fn$;

create or replace function public.consume_school_paychangu_connect_request(p_state_hash text)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_connect_requests%rowtype;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into r from public.school_paychangu_connect_requests
    where state_hash=p_state_hash for update;
  if not found or r.consumed_at is not null or r.expires_at <= now() then
    raise exception 'PayChangu Connect request is invalid or expired';
  end if;
  return jsonb_build_object('schoolId',r.school_id,'initiatedBy',r.initiated_by,'mode',r.mode);
end;
$fn$;

create or replace function private.prune_school_paychangu_connection_versions(p_school_id uuid)
returns void
language plpgsql security definer
set search_path=public,private,pg_temp
as $fn$
begin
  delete from public.school_paychangu_connection_versions v
  where v.school_id=p_school_id
    and not exists(select 1 from public.school_paychangu_connections c
      where c.school_id=v.school_id and c.connection_version_id=v.id)
    and not exists(select 1 from public.school_paychangu_fee_payment_intents i
      where i.school_id=v.school_id and i.connection_version_id=v.id
        and i.status in ('pending','checkout_created'));
end;
$fn$;
revoke all on function private.prune_school_paychangu_connection_versions(uuid) from public,anon,authenticated,service_role;

create or replace function public.complete_school_paychangu_connect(
  p_state_hash text, p_access_token_ciphertext text, p_access_token_iv text, p_access_token_tag text,
  p_provider_account_id text default null, p_provider_account_name text default null
) returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_connect_requests%rowtype; version_id uuid;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into r from public.school_paychangu_connect_requests
    where state_hash=p_state_hash and consumed_at is null and expires_at>now() for update;
  if not found or r.expires_at <= now() then raise exception 'PayChangu Connect request is invalid or expired'; end if;
  if not exists(select 1 from public.school_memberships m
    join public.users u on u.id=m.user_id and u.status='active'
    where m.school_id=r.school_id and m.user_id=r.initiated_by and m.status='active'
      and m.role in ('school_owner','school_admin')) then
    raise exception 'School owner/admin access was revoked before PayChangu connection completed';
  end if;
  if length(coalesce(p_access_token_ciphertext,'')) < 20 or length(coalesce(p_access_token_iv,'')) < 8
    or length(coalesce(p_access_token_tag,'')) < 8 then raise exception 'Encrypted PayChangu token is invalid'; end if;
  insert into public.school_paychangu_connection_versions(
    school_id,access_token_ciphertext,access_token_iv,access_token_tag,
    provider_account_id,provider_account_name,mode,connected_by
  ) values (
    r.school_id,p_access_token_ciphertext,p_access_token_iv,p_access_token_tag,
    nullif(btrim(p_provider_account_id),''),nullif(btrim(p_provider_account_name),''),r.mode,r.initiated_by
  ) returning id into version_id;
  update public.school_paychangu_connect_requests set consumed_at=now() where state_hash=p_state_hash;
  insert into public.school_paychangu_connections(
    school_id,connection_version_id,access_token_ciphertext,access_token_iv,access_token_tag,
    provider_account_id,provider_account_name,mode,status,connected_by,connected_at,revoked_at,updated_at
  ) values (
    r.school_id,version_id,p_access_token_ciphertext,p_access_token_iv,p_access_token_tag,
    nullif(btrim(p_provider_account_id),''),nullif(btrim(p_provider_account_name),''),r.mode,'connected',r.initiated_by,now(),null,now()
  )
  on conflict(school_id) do update set
    connection_version_id=excluded.connection_version_id,
    access_token_ciphertext=excluded.access_token_ciphertext,
    access_token_iv=excluded.access_token_iv,
    access_token_tag=excluded.access_token_tag,
    provider_account_id=excluded.provider_account_id,
    provider_account_name=excluded.provider_account_name,
    mode=excluded.mode,status='connected',connected_by=excluded.connected_by,
    connected_at=now(),revoked_at=null,updated_at=now();
  perform private.prune_school_paychangu_connection_versions(r.school_id);
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(r.school_id,r.initiated_by,'finance.paychangu.connected','payment_provider_connection',r.school_id,
    jsonb_build_object('mode',r.mode,'provider_account_id',p_provider_account_id));
  delete from public.school_paychangu_connect_requests where state_hash=p_state_hash;
  return jsonb_build_object('connected',true,'mode',r.mode,'providerAccountName',p_provider_account_name);
end;
$fn$;

create or replace function public.get_school_paychangu_connection_status(p_school_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_connections%rowtype; review_count integer; review_items jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  select count(*)::integer into review_count from public.school_paychangu_fee_payment_intents
    where school_id=p_school_id and status='review_required';
  select coalesce(jsonb_agg(jsonb_build_object(
    'txRef',q.tx_ref,'studentId',q.student_id,'expectedAmount',q.amount,
    'receivedAmount',q.provider_paid_amount,'providerReference',q.provider_reference,
    'reason',q.review_reason,'createdAt',q.created_at
  ) order by q.created_at desc),'[]'::jsonb) into review_items
  from (
    select tx_ref,student_id,amount,provider_paid_amount,provider_reference,review_reason,created_at
    from public.school_paychangu_fee_payment_intents
    where school_id=p_school_id and status='review_required'
    order by created_at desc limit 10
  ) q;
  select * into r from public.school_paychangu_connections where school_id=p_school_id;
  if not found then return jsonb_build_object('connected',false,'reviewRequiredCount',review_count,'reviewRequired',review_items); end if;
  return jsonb_build_object('connected',r.status='connected','mode',r.mode,
    'providerAccountName',r.provider_account_name,'connectedAt',r.connected_at,'status',r.status,
    'reviewRequiredCount',review_count,'reviewRequired',review_items);
end;
$fn$;

create or replace function public.disconnect_school_paychangu(p_school_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare actor_user_id uuid; changed_rows integer;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write')
    or not exists(select 1 from public.school_memberships m
      where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active'
        and m.role in ('school_owner','school_admin')) then
    raise exception 'An active school owner or admin with finance write permission is required';
  end if;
  -- Keep the encrypted token for already-issued checkout sessions. New checkouts
  -- are blocked by status='disconnected'; pending sessions can still be verified.
  update public.school_paychangu_connections
  set status='disconnected',revoked_at=now(),updated_at=now()
  where school_id=p_school_id and status='connected';
  get diagnostics changed_rows = row_count;
  if changed_rows > 0 then
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.paychangu.disabled','payment_provider_connection',p_school_id,
      jsonb_build_object('pending_sessions_preserved',true));
  end if;
  return jsonb_build_object('disconnected',true);
end;
$fn$;

create or replace function public.get_school_paychangu_connection_credentials(p_school_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_connections%rowtype;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into r from public.school_paychangu_connections
  where school_id=p_school_id and status='connected';
  if not found then raise exception 'This school has not connected PayChangu'; end if;
  return jsonb_build_object('schoolId',r.school_id,'mode',r.mode,
    'accessTokenCiphertext',r.access_token_ciphertext,'accessTokenIv',r.access_token_iv,
    'accessTokenTag',r.access_token_tag,'providerAccountName',r.provider_account_name);
end;
$fn$;

create or replace function public.get_school_paychangu_connection_version_credentials(
  p_school_id uuid,p_connection_version_id uuid
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $fn$
declare r public.school_paychangu_connection_versions%rowtype;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service role required'; end if;
  select * into r from public.school_paychangu_connection_versions v
    where v.school_id=p_school_id and v.id=p_connection_version_id;
  if not found then raise exception 'The requested PayChangu connection credential version was not found'; end if;
  return jsonb_build_object(
    'connectionVersionId',r.id,'mode',r.mode,
    'accessTokenCiphertext',r.access_token_ciphertext,
    'accessTokenIv',r.access_token_iv,'accessTokenTag',r.access_token_tag
  );
end;
$fn$;
revoke all on function public.get_school_paychangu_connection_version_credentials(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_school_paychangu_connection_version_credentials(uuid,uuid) to service_role;

create or replace function public.create_school_paychangu_fee_payment_intent(
  p_school_id uuid, p_student_id uuid, p_academic_year_id uuid, p_amount numeric,
  p_payer_name text default '', p_payer_email text default '', p_tx_ref text default ''
) returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare actor_user_id uuid; account_row record; intent_id uuid; reserved numeric(14,2); connection_mode text; connection_version_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>trunc(p_amount)
    or p_amount>2147483647 or p_tx_ref !~ '^edu_fee_[A-Za-z0-9_-]{12,100}$' then
    raise exception 'A valid whole-MWK amount and transaction reference are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_student_id::text||':'||p_academic_year_id::text,0));
  select c.mode,c.connection_version_id into connection_mode,connection_version_id
  from public.school_paychangu_connections c
  where c.school_id=p_school_id and c.status='connected'
  for share;
  if connection_mode is null then
    raise exception 'Connect this school PayChangu account before creating a checkout';
  end if;
  select * into account_row from public.student_fee_account_balances
    where school_id=p_school_id and student_id=p_student_id and academic_year_id=p_academic_year_id;
  if account_row.student_id is null or account_row.currency_code<>'MWK' then
    raise exception 'A MWK fee account is required for this student and academic year';
  end if;
  select coalesce(sum(amount),0) into reserved from public.school_paychangu_fee_payment_intents
    where school_id=p_school_id and student_id=p_student_id and academic_year_id=p_academic_year_id
      and status in ('pending','checkout_created') and expires_at>now();
  if p_amount > coalesce(account_row.outstanding_balance,0)-reserved then
    raise exception 'Payment amount exceeds the unreserved outstanding fee balance';
  end if;
  insert into public.school_paychangu_fee_payment_intents(
    school_id,student_id,academic_year_id,amount,currency_code,mode,connection_version_id,payer_name,payer_email,tx_ref,created_by
  ) values (
    p_school_id,p_student_id,p_academic_year_id,p_amount,'MWK',connection_mode,connection_version_id,
    left(coalesce(btrim(p_payer_name),''),160),nullif(left(btrim(coalesce(p_payer_email,'')),254),''),
    p_tx_ref,actor_user_id
  ) returning id into intent_id;
  return jsonb_build_object('id',intent_id,'txRef',p_tx_ref,'amount',p_amount,'currency','MWK',
    'mode',connection_mode,'connectionVersionId',connection_version_id,'status','pending');
end;
$fn$;

create or replace function public.attach_school_paychangu_fee_checkout(p_tx_ref text,p_checkout_url text)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_fee_payment_intents%rowtype;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_checkout_url is null or p_checkout_url !~ '^https://([A-Za-z0-9-]+\.)*paychangu\.com/' then
    raise exception 'Invalid PayChangu checkout URL';
  end if;
  update public.school_paychangu_fee_payment_intents
  set checkout_url=p_checkout_url,status='checkout_created'
  where tx_ref=p_tx_ref and status='pending' and expires_at>now()
  returning * into r;
  if not found then raise exception 'The PayChangu payment intent is no longer available'; end if;
  return jsonb_build_object('txRef',r.tx_ref,'checkoutUrl',r.checkout_url,'status',r.status);
end;
$fn$;

create or replace function public.get_school_paychangu_fee_payment_intent(p_tx_ref text)
returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r record;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  select i.*,v.access_token_ciphertext,v.access_token_iv,v.access_token_tag
  into r from public.school_paychangu_fee_payment_intents i
  left join public.school_paychangu_connection_versions v
    on v.id=i.connection_version_id and v.school_id=i.school_id
  where i.tx_ref=p_tx_ref;
  if not found then raise exception 'PayChangu fee payment intent was not found'; end if;
  if r.status in ('pending','checkout_created') and r.access_token_ciphertext is null then
    raise exception 'The original PayChangu connection credential for this checkout is unavailable';
  end if;
  return jsonb_build_object('id',r.id,'schoolId',r.school_id,'studentId',r.student_id,
    'academicYearId',r.academic_year_id,'amount',r.amount,'currency',r.currency_code,
    'payerName',r.payer_name,'payerEmail',r.payer_email,'txRef',r.tx_ref,'status',r.status,
    'expiresAt',r.expires_at,'mode',r.mode,
    'accessTokenCiphertext',r.access_token_ciphertext,'accessTokenIv',r.access_token_iv,
    'accessTokenTag',r.access_token_tag);
end;
$fn$;

create or replace function public.fail_school_paychangu_fee_payment(
  p_tx_ref text,p_provider_status text default 'failed'
) returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare r public.school_paychangu_fee_payment_intents%rowtype;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  update public.school_paychangu_fee_payment_intents
  set status='failed',failure_reason='PayChangu reported payment status: '||left(coalesce(p_provider_status,'failed'),40)
  where tx_ref=p_tx_ref and status in ('pending','checkout_created')
  returning * into r;
  if not found then
    select * into r from public.school_paychangu_fee_payment_intents where tx_ref=p_tx_ref;
    if not found then raise exception 'PayChangu fee payment intent was not found'; end if;
  end if;
  perform private.prune_school_paychangu_connection_versions(r.school_id);
  return jsonb_build_object('status',r.status,'txRef',r.tx_ref);
end;
$fn$;

create or replace function public.confirm_school_paychangu_fee_payment(
  p_tx_ref text,p_provider_reference text,p_paid_amount numeric,p_currency text,p_mode text,p_provider_channel text default ''
) returns jsonb
language plpgsql security definer
set search_path = public, private, auth, pg_temp
as $fn$
declare i public.school_paychangu_fee_payment_intents%rowtype; account_row record;
  payment_id uuid; receipt text; paid_total numeric(14,2); outstanding numeric(14,2);
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into i from public.school_paychangu_fee_payment_intents where tx_ref=p_tx_ref for update;
  if not found then raise exception 'PayChangu fee payment intent was not found'; end if;
  if i.status='confirmed' then
    return jsonb_build_object('status','confirmed','alreadyConfirmed',true,'paymentId',i.fee_payment_id);
  end if;
  if i.status not in ('pending','checkout_created') then
    return jsonb_build_object('status',i.status,'alreadyConfirmed',false);
  end if;
  if p_provider_reference is null or btrim(p_provider_reference)='' or p_paid_amount is null
    or p_currency is distinct from 'MWK' or p_mode is distinct from i.mode then
    update public.school_paychangu_fee_payment_intents set status='review_required',
      provider_reference=nullif(btrim(p_provider_reference),''),provider_paid_amount=p_paid_amount,
      provider_channel=left(coalesce(p_provider_channel,''),80),reviewed_at=now(),
      review_reason='Provider payment details did not match the expected school connection, currency or reference.'
    where id=i.id;
    perform private.prune_school_paychangu_connection_versions(i.school_id);
    return jsonb_build_object('status','review_required');
  end if;
  if p_paid_amount is null or p_paid_amount<>i.amount then
    update public.school_paychangu_fee_payment_intents set status='review_required',
      provider_reference=p_provider_reference,provider_paid_amount=p_paid_amount,
      provider_channel=left(coalesce(p_provider_channel,''),80),reviewed_at=now(),
      review_reason='The verified provider amount differs from the expected fee payment amount.'
    where id=i.id;
    perform private.prune_school_paychangu_connection_versions(i.school_id);
    return jsonb_build_object('status','review_required');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(i.school_id::text||':'||i.student_id::text||':'||i.academic_year_id::text,0));
  select * into account_row from public.student_fee_account_balances
    where school_id=i.school_id and student_id=i.student_id and academic_year_id=i.academic_year_id;
  if account_row.student_id is null or i.amount>coalesce(account_row.outstanding_balance,0) then
    update public.school_paychangu_fee_payment_intents set status='review_required',
      provider_reference=p_provider_reference,provider_paid_amount=p_paid_amount,
      provider_channel=left(coalesce(p_provider_channel,''),80),reviewed_at=now(),
      review_reason='The student balance changed after checkout creation; manual review or refund is required.'
    where id=i.id;
    perform private.prune_school_paychangu_connection_versions(i.school_id);
    return jsonb_build_object('status','review_required');
  end if;
  loop
    receipt:='EDU-'||to_char(now(),'YYYY')||'-'||private.random_numeric_code(8);
    exit when not exists(select 1 from public.fee_payments p where p.school_id=i.school_id and p.receipt_number=receipt);
  end loop;
  insert into public.fee_payments(
    school_id,receipt_number,amount,currency_code,payment_method,payer_name,reference,notes,
    paid_at,recorded_by,account_student_id,account_academic_year_id
  ) values (
    i.school_id,receipt,i.amount,'MWK','mobile_money',coalesce(nullif(i.payer_name,''),''),
    p_provider_reference,'PayChangu checkout '||i.tx_ref,now(),i.created_by,i.student_id,i.academic_year_id
  ) returning id into payment_id;
  insert into public.fee_payment_account_allocations(school_id,payment_id,student_id,academic_year_id,amount)
    values(i.school_id,payment_id,i.student_id,i.academic_year_id,i.amount);
  update public.school_paychangu_fee_payment_intents set status='confirmed',
    provider_reference=p_provider_reference,provider_paid_amount=p_paid_amount,
    provider_channel=left(coalesce(p_provider_channel,''),80),fee_payment_id=payment_id,confirmed_at=now()
  where id=i.id;
  perform private.prune_school_paychangu_connection_versions(i.school_id);
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(i.school_id,i.created_by,'finance.paychangu_fee_payment.confirmed','fee_payment',payment_id,
    jsonb_build_object('intent_id',i.id,'tx_ref',i.tx_ref,'provider_reference',p_provider_reference,
      'amount',i.amount,'currency_code','MWK','provider_channel',p_provider_channel));
  select coalesce(sum(a.amount),0) into paid_total
    from public.fee_payment_account_allocations a
    join public.fee_payments p on p.school_id=a.school_id and p.id=a.payment_id
    where a.school_id=i.school_id and a.student_id=i.student_id
      and a.academic_year_id=i.academic_year_id and p.status='confirmed';
  outstanding:=account_row.charged_total-paid_total;
  return jsonb_build_object('status','confirmed','paymentId',payment_id,'receiptNumber',receipt,
    'amount',i.amount,'currency','MWK','outstandingBalance',outstanding);
end;
$fn$;

revoke all on function public.create_school_paychangu_connect_request(uuid,uuid,text,text) from public, anon, authenticated;
revoke all on function public.consume_school_paychangu_connect_request(text) from public, anon, authenticated;
revoke all on function public.complete_school_paychangu_connect(text,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.get_school_paychangu_connection_status(uuid) from public, anon;
revoke all on function public.disconnect_school_paychangu(uuid) from public, anon;
revoke all on function public.get_school_paychangu_connection_credentials(uuid) from public, anon, authenticated;
revoke all on function public.create_school_paychangu_fee_payment_intent(uuid,uuid,uuid,numeric,text,text,text) from public, anon;
revoke all on function public.attach_school_paychangu_fee_checkout(text,text) from public, anon, authenticated;
revoke all on function public.get_school_paychangu_fee_payment_intent(text) from public, anon, authenticated;
revoke all on function public.confirm_school_paychangu_fee_payment(text,text,numeric,text,text,text) from public, anon, authenticated;
revoke all on function public.fail_school_paychangu_fee_payment(text,text) from public, anon, authenticated;

grant execute on function public.create_school_paychangu_connect_request(uuid,uuid,text,text) to service_role;
grant execute on function public.consume_school_paychangu_connect_request(text) to service_role;
grant execute on function public.complete_school_paychangu_connect(text,text,text,text,text,text) to service_role;
grant execute on function public.get_school_paychangu_connection_status(uuid) to authenticated;
grant execute on function public.disconnect_school_paychangu(uuid) to authenticated;
grant execute on function public.get_school_paychangu_connection_credentials(uuid) to service_role;
grant execute on function public.create_school_paychangu_fee_payment_intent(uuid,uuid,uuid,numeric,text,text,text) to authenticated;
grant execute on function public.attach_school_paychangu_fee_checkout(text,text) to service_role;
grant execute on function public.get_school_paychangu_fee_payment_intent(text) to service_role;
grant execute on function public.confirm_school_paychangu_fee_payment(text,text,numeric,text,text,text) to service_role;
grant execute on function public.fail_school_paychangu_fee_payment(text,text) to service_role;
