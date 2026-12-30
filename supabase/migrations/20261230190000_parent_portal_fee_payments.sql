-- Parent-initiated PayChangu fee checkout. The parent session, not browser-supplied
-- school/student/year IDs, is the source of authority for this transaction.


create or replace function private.parent_finance_snapshot(p_school_id uuid, p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  school_currency text;
  active_year_id uuid;
  billed_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding_total numeric(14,2);
  invoice_history jsonb;
  payment_history jsonb;
begin
  select s.currency_code into school_currency
  from public.schools s where s.id=p_school_id and s.status='active';

  if school_currency is null or not exists (
    select 1 from public.students st
    where st.id=p_student_id and st.school_id=p_school_id
      and st.status in ('active','transferred')
  ) then
    return jsonb_build_object(
      'currency',coalesce(school_currency,'MWK'),
      'totalBilled',null,'totalPaid',null,'outstanding',null,
      'available',false,'invoices','[]'::jsonb,'payments','[]'::jsonb
    );
  end if;

  select y.id into active_year_id
  from public.academic_years y
  where y.school_id=p_school_id and y.status='active'
    and exists (
      select 1 from public.student_fee_charges c
      where c.school_id=p_school_id and c.student_id=p_student_id
        and c.academic_year_id=y.id
    )
  order by y.starts_on desc,y.created_at desc
  limit 1;

  if active_year_id is not null then
    select coalesce(sum(c.amount),0)::numeric(14,2)
      into billed_total
    from public.student_fee_charges c
    where c.school_id=p_school_id and c.student_id=p_student_id
      and c.academic_year_id=active_year_id;

    select coalesce(sum(a.amount),0)::numeric(14,2)
      into paid_total
    from public.fee_payment_account_allocations a
    join public.fee_payments p
      on p.id=a.payment_id and p.school_id=a.school_id and p.status='confirmed'
    where a.school_id=p_school_id and a.student_id=p_student_id
      and a.academic_year_id=active_year_id;
    outstanding_total:=greatest(billed_total-paid_total,0);
  else
    select coalesce(sum(b.invoice_total),0),coalesce(sum(b.paid_total),0),
      coalesce(sum(greatest(b.outstanding_balance,0)),0)
    into billed_total,paid_total,outstanding_total
    from public.student_invoice_balances b
    where b.school_id=p_school_id and b.student_id=p_student_id and b.status='issued';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'invoiceNumber',b.invoice_number,'issueDate',b.issue_date,'dueDate',b.due_date,
    'total',b.invoice_total,'paid',b.paid_total,
    'outstanding',greatest(b.outstanding_balance,0),'currency',b.currency_code
  ) order by b.issue_date desc,b.invoice_number desc),'[]'::jsonb)
  into invoice_history
  from public.student_invoice_balances b
  where b.school_id=p_school_id and b.student_id=p_student_id and b.status='issued';

  select coalesce(jsonb_agg(jsonb_build_object(
    'receiptNumber',p.receipt_number,'reference',p.receipt_number,
    'date',p.paid_at,'paidAt',p.paid_at,'amount',a.amount,
    'method',p.payment_method,'description','School fee payment'
  ) order by p.paid_at desc,p.created_at desc),'[]'::jsonb)
  into payment_history
  from public.fee_payment_account_allocations a
  join public.fee_payments p
    on p.id=a.payment_id and p.school_id=a.school_id and p.status='confirmed'
  where a.school_id=p_school_id and a.student_id=p_student_id;

  return jsonb_build_object(
    'currency',school_currency,'totalBilled',billed_total,'totalPaid',paid_total,
    'outstanding',outstanding_total,'available',true,
    'invoices',invoice_history,'payments',payment_history
  );
end;
$function$;

alter table private.school_fee_paychangu_checkout_sessions
  add column if not exists initiated_by_parent_session_id uuid
    references public.parent_portal_sessions(id) on delete set null,
  add column if not exists initiated_by_guardian_id uuid
    references public.guardians(id) on delete set null;

alter table public.fee_payments
  add column if not exists initiated_by_parent_session_id uuid
    references public.parent_portal_sessions(id) on delete set null,
  add column if not exists initiated_by_guardian_id uuid
    references public.guardians(id) on delete set null,
  add column if not exists initiated_via text not null default 'school_staff'
    check (initiated_via in ('school_staff','parent_portal'));

create or replace function public.create_parent_school_fee_paychangu_checkout_intent(
  p_session_hash text,
  p_amount numeric,
  p_tx_ref text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  session_row record;
  connection_row private.school_paychangu_connections%rowtype;
  existing private.school_fee_paychangu_checkout_sessions%rowtype;
  active_year_id uuid;
  charge_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding numeric(14,2);
  currency text;
  creator_user_id uuid;
  created private.school_fee_paychangu_checkout_sessions%rowtype;
begin
  if p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$'
    or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2)
    or p_tx_ref is null or p_tx_ref !~ '^fee_[A-Za-z0-9_-]{12,100}$'
    or p_idempotency_key is null or length(p_idempotency_key) < 8
    or length(p_idempotency_key) > 120 then
    raise exception 'A valid parent session, amount and checkout reference are required';
  end if;

  select ps.id as session_id,ps.school_id,ps.student_id,ps.guardian_id
    into session_row
  from public.parent_portal_sessions ps
  join public.parent_access_codes pac
    on pac.id=ps.access_code_id and pac.status='active'
    and pac.school_id=ps.school_id and pac.student_id=ps.student_id
    and pac.guardian_id=ps.guardian_id
  join public.students st
    on st.id=ps.student_id and st.school_id=ps.school_id
    and st.status in ('active','transferred')
  join public.student_guardians sg
    on sg.student_id=st.id and sg.guardian_id=ps.guardian_id
    and sg.school_id=ps.school_id
  join public.guardians g
    on g.id=sg.guardian_id and g.school_id=sg.school_id
  join public.schools sc
    on sc.id=ps.school_id and sc.status='active'
  where ps.token_hash=p_session_hash
    and ps.revoked_at is null and ps.expires_at>now()
  limit 1;

  if session_row.session_id is null then
    raise exception 'Parent session is invalid or expired';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    session_row.school_id::text||':'||session_row.student_id::text,0));

  select * into existing
  from private.school_fee_paychangu_checkout_sessions s
  where s.school_id=session_row.school_id
    and s.idempotency_key=p_idempotency_key;

  if found then
    if existing.student_id<>session_row.student_id
      or existing.initiated_by_guardian_id is distinct from session_row.guardian_id
      or existing.amount<>p_amount then
      raise exception 'Idempotency key was reused for a different parent fee checkout';
    end if;
    if existing.status in ('pending','checkout_created') and existing.expires_at<=now() then
      update private.school_fee_paychangu_checkout_sessions
        set status='expired',updated_at=now()
        where id=existing.id returning * into existing;
    end if;
    return jsonb_build_object(
      'txRef',existing.tx_ref,'status',existing.status,'amount',existing.amount,
      'currency',existing.currency,'checkoutUrl',existing.checkout_url,
      'expiresAt',existing.expires_at,'schoolId',existing.school_id,'mode',existing.provider_mode
    );
  end if;

  select c.* into connection_row
  from private.school_paychangu_connections c
  where c.school_id=session_row.school_id and c.status='connected'
  for update;

  if not found or connection_row.access_token_ciphertext=''
    or connection_row.mode not in ('test','live') then
    raise exception 'This school has not connected an active PayChangu merchant account';
  end if;

  select u.id into creator_user_id
  from public.users u
  join public.school_memberships m on m.user_id=u.id
  where u.id=connection_row.connected_by
    and u.status='active'
    and m.school_id=session_row.school_id
    and m.status='active';

  if creator_user_id is null then
    raise exception 'The connected merchant does not have a valid active school accounting actor';
  end if;

  select y.id into active_year_id
  from public.academic_years y
  where y.school_id=session_row.school_id
    and y.status='active'
    and exists (
      select 1 from public.student_fee_charges c
      where c.school_id=session_row.school_id
        and c.student_id=session_row.student_id
        and c.academic_year_id=y.id
    )
  order by y.starts_on desc,y.created_at desc
  limit 1;

  if active_year_id is null then
    raise exception 'No active academic-year fee account exists for this student';
  end if;

  if exists (
    select 1 from private.school_fee_paychangu_checkout_sessions s
    where s.school_id=session_row.school_id
      and s.student_id=session_row.student_id
      and s.academic_year_id=active_year_id
      and s.status in ('pending','checkout_created')
      and s.expires_at>now()
  ) then
    raise exception 'An online fee checkout is already pending for this student';
  end if;

  select coalesce(sum(c.amount),0)::numeric(14,2),min(c.currency_code)
    into charge_total,currency
  from public.student_fee_charges c
  where c.school_id=session_row.school_id
    and c.student_id=session_row.student_id
    and c.academic_year_id=active_year_id;

  select coalesce(sum(a.amount),0)::numeric(14,2) into paid_total
  from public.fee_payment_account_allocations a
  join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
  where a.school_id=session_row.school_id
    and a.student_id=session_row.student_id
    and a.academic_year_id=active_year_id
    and p.status='confirmed';

  outstanding:=charge_total-paid_total;
  if charge_total<=0 or currency is null then
    raise exception 'No fee charges exist for this student and academic year';
  end if;
  if outstanding<=0 or p_amount>outstanding then
    raise exception 'Checkout amount exceeds the outstanding student fee balance';
  end if;

  insert into private.school_fee_paychangu_checkout_sessions(
    school_id,student_id,academic_year_id,tx_ref,idempotency_key,
    amount,currency,provider_mode,created_by,
    initiated_by_parent_session_id,initiated_by_guardian_id,
    metadata
  ) values (
    session_row.school_id,session_row.student_id,active_year_id,p_tx_ref,
    p_idempotency_key,p_amount,currency,connection_row.mode,creator_user_id,
    session_row.session_id,session_row.guardian_id,
    jsonb_build_object('initiated_via','parent_portal')
  ) returning * into created;

  return jsonb_build_object(
    'txRef',created.tx_ref,'status',created.status,'amount',created.amount,
    'currency',created.currency,'expiresAt',created.expires_at,
    'schoolId',created.school_id,'mode',connection_row.mode
  );
end;
$function$;

revoke all on function public.create_parent_school_fee_paychangu_checkout_intent(text,numeric,text,text)
  from public,anon,authenticated;
grant execute on function public.create_parent_school_fee_paychangu_checkout_intent(text,numeric,text,text)
  to service_role;

create or replace function private.record_parent_fee_payment_initiator()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status='confirmed' and new.fee_payment_id is not null
    and old.fee_payment_id is null
    and new.initiated_by_parent_session_id is not null then
    update public.fee_payments
    set initiated_by_parent_session_id=new.initiated_by_parent_session_id,
        initiated_by_guardian_id=new.initiated_by_guardian_id,
        initiated_via='parent_portal'
    where id=new.fee_payment_id and school_id=new.school_id;

    insert into public.audit_events(
      school_id,actor_user_id,action,entity_type,entity_id,metadata
    ) values (
      new.school_id,new.created_by,'finance.fee_payment.parent_portal_initiated',
      'fee_payment',new.fee_payment_id,
      jsonb_build_object(
        'tx_ref',new.tx_ref,
        'parent_session_id',new.initiated_by_parent_session_id,
        'guardian_id',new.initiated_by_guardian_id,
        'initiated_via','parent_portal'
      )
    );
  end if;
  return new;
end;
$function$;

drop trigger if exists school_fee_paychangu_parent_initiator_audit
  on private.school_fee_paychangu_checkout_sessions;
create trigger school_fee_paychangu_parent_initiator_audit
after update of fee_payment_id on private.school_fee_paychangu_checkout_sessions
for each row execute function private.record_parent_fee_payment_initiator();

revoke all on function private.record_parent_fee_payment_initiator()
  from public,anon,authenticated,service_role;
