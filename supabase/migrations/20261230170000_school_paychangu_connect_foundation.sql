-- Per-school PayChangu Connect foundation.
-- Each school authorises its own merchant account. Access tokens are encrypted by
-- the API before storage; plaintext credentials are never returned to the browser.
create table if not exists private.school_paychangu_connections (
  school_id uuid primary key references public.schools(id) on delete restrict,
  provider text not null default 'paychangu' check (provider = 'paychangu'),
  status text not null default 'connected' check (status in ('connected','disconnected','revoked','error')),
  merchant_id text,
  merchant_name text,
  merchant_email text,
  connected_by uuid references public.users(id) on delete restrict,
  mode text not null check (mode in ('test','live')),
  access_token_ciphertext text not null,
  access_token_iv text not null,
  access_token_tag text not null,
  connected_at timestamptz not null default now(),
  last_verified_at timestamptz,
  disconnected_at timestamptz,
  last_error_code text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists school_paychangu_one_school_per_merchant
  on private.school_paychangu_connections(merchant_id)
  where status='connected' and merchant_id is not null;

create table if not exists private.school_paychangu_connect_states (
  state_hash text primary key,
  school_id uuid not null references public.schools(id) on delete cascade,
  actor_auth_user_id uuid not null references auth.users(id) on delete restrict,
  mode text not null check (mode in ('test','live')),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists school_paychangu_connect_states_expiry
  on private.school_paychangu_connect_states(expires_at);

create table if not exists private.school_fee_paychangu_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  student_id uuid not null,
  academic_year_id uuid not null,
  tx_ref text not null unique check (length(tx_ref) between 12 and 100),
  idempotency_key text not null,
  status text not null default 'pending'
    check (status in ('pending','checkout_created','confirmed','failed','expired')),
  amount numeric(14,2) not null check (amount > 0),
  currency char(3) not null check (currency = 'MWK'),
  checkout_url text,
  provider_reference text,
  paid_amount numeric(14,2),
  provider_mode text check (provider_mode is null or provider_mode in ('test','live')),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  confirmed_at timestamptz,
  fee_payment_id uuid references public.fee_payments(id) on delete restrict,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id, idempotency_key)
);
create index if not exists school_fee_paychangu_checkout_history
  on private.school_fee_paychangu_checkout_sessions(school_id, created_at desc);
create index if not exists school_fee_paychangu_checkout_expiry
  on private.school_fee_paychangu_checkout_sessions(expires_at)
  where status in ('pending','checkout_created');

revoke all on private.school_paychangu_connections from public, anon, authenticated;
revoke all on private.school_paychangu_connect_states from public, anon, authenticated;
revoke all on private.school_fee_paychangu_checkout_sessions from public, anon, authenticated;
grant all on private.school_paychangu_connections to service_role;
grant all on private.school_paychangu_connect_states to service_role;
grant all on private.school_fee_paychangu_checkout_sessions to service_role;

-- OAuth state is stored only as a SHA-256 digest and consumed once.
create or replace function public.begin_school_paychangu_connect(
  p_school_id uuid, p_actor_auth_user_id uuid, p_state_hash text, p_mode text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  if p_school_id is null or p_actor_auth_user_id is null
    or p_state_hash !~ '^[a-f0-9]{64}$' or p_mode not in ('test','live') then
    raise exception 'Invalid PayChangu connection request';
  end if;
  insert into private.school_paychangu_connect_states(state_hash,school_id,actor_auth_user_id,mode)
  values (p_state_hash,p_school_id,p_actor_auth_user_id,p_mode);
  return jsonb_build_object('status','pending','expiresInSeconds',600);
end;
$$;

create or replace function public.complete_school_paychangu_connect(
  p_state_hash text, p_merchant_id text, p_merchant_name text, p_merchant_email text,
  p_mode text, p_token_ciphertext text, p_token_iv text, p_token_tag text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare state_row private.school_paychangu_connect_states%rowtype; actor_id uuid;
begin
  select * into state_row from private.school_paychangu_connect_states
    where state_hash=p_state_hash and consumed_at is null and expires_at > now()
    for update;
  if not found or state_row.mode <> p_mode then
    raise exception 'PayChangu connection state is invalid, expired or already used';
  end if;
  if coalesce(length(p_token_ciphertext),0)<20 or coalesce(length(p_token_iv),0)<16
    or coalesce(length(p_token_tag),0)<16 then
    raise exception 'Encrypted PayChangu credentials are incomplete';
  end if;
  select id into actor_id from public.users where auth_user_id=state_row.actor_auth_user_id and status='active';
  if actor_id is null then raise exception 'The authorising school user is no longer active'; end if;
  if not exists(select 1 from public.school_memberships m
    where m.school_id=state_row.school_id and m.user_id=actor_id
      and m.status='active' and m.role in ('school_owner','school_admin')) then
    raise exception 'The authorising user no longer has school payment administration access';
  end if;
  update private.school_paychangu_connect_states set consumed_at=now()
    where state_hash=p_state_hash;
  insert into private.school_paychangu_connections(
    school_id,status,merchant_id,merchant_name,merchant_email,connected_by,mode,
    access_token_ciphertext,access_token_iv,access_token_tag,connected_at,
    last_verified_at,disconnected_at,last_error_code,updated_at
  ) values (
    state_row.school_id,'connected',nullif(p_merchant_id,''),nullif(p_merchant_name,''),
    nullif(p_merchant_email,''),actor_id,p_mode,p_token_ciphertext,p_token_iv,p_token_tag,
    now(),now(),null,null,now()
  )
  on conflict (school_id) do update set
    status='connected',merchant_id=excluded.merchant_id,merchant_name=excluded.merchant_name,
    merchant_email=excluded.merchant_email,connected_by=excluded.connected_by,mode=excluded.mode,
    access_token_ciphertext=excluded.access_token_ciphertext,
    access_token_iv=excluded.access_token_iv,access_token_tag=excluded.access_token_tag,
    connected_at=now(),last_verified_at=now(),disconnected_at=null,last_error_code=null,
    updated_at=now();
  return jsonb_build_object('status','connected','schoolId',state_row.school_id,
    'merchantId',nullif(p_merchant_id,''),'merchantName',nullif(p_merchant_name,''),
    'merchantEmail',nullif(p_merchant_email,''),'mode',p_mode);
end;
$$;

create or replace function public.get_school_paychangu_connection(p_school_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'schoolId',school_id,'status',status,'merchantId',merchant_id,
    'merchantName',merchant_name,'merchantEmail',merchant_email,'mode',mode,
    'accessTokenCiphertext',access_token_ciphertext,'accessTokenIv',access_token_iv,
    'accessTokenTag',access_token_tag,'connectedAt',connected_at,
    'lastVerifiedAt',last_verified_at,'disconnectedAt',disconnected_at
  )
  from private.school_paychangu_connections where school_id=p_school_id;
$$;

create or replace function public.disconnect_school_paychangu(p_school_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  update private.school_paychangu_connections
    set status='disconnected',access_token_ciphertext='',access_token_iv='',
      access_token_tag='',disconnected_at=now(),updated_at=now()
    where school_id=p_school_id;
  return jsonb_build_object('status','disconnected','schoolId',p_school_id);
end;
$$;

revoke all on function public.begin_school_paychangu_connect(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.complete_school_paychangu_connect(text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.get_school_paychangu_connection(uuid) from public,anon,authenticated;
revoke all on function public.disconnect_school_paychangu(uuid) from public,anon,authenticated;
grant execute on function public.begin_school_paychangu_connect(uuid,uuid,text,text) to service_role;
grant execute on function public.complete_school_paychangu_connect(text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.get_school_paychangu_connection(uuid) to service_role;
grant execute on function public.disconnect_school_paychangu(uuid) to service_role;
