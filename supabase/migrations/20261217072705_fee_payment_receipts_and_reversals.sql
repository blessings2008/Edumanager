-- Receipt retrieval and audited fee-payment reversal.
-- Reversal is an accounting correction only; it does not move or refund money.

create or replace function public.get_fee_payment_receipt(
  p_school_id uuid,
  p_payment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  recorded_by_name text;
  allocations jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:read') then
    raise exception 'You do not have permission to view fee receipts';
  end if;

  select * into payment_row
  from public.fee_payments p
  where p.id = p_payment_id and p.school_id = p_school_id;
  if payment_row.id is null then
    raise exception 'Payment receipt was not found in this school';
  end if;

  select u.full_name into recorded_by_name
  from public.users u
  where u.id = payment_row.recorded_by;

  select coalesce(jsonb_agg(jsonb_build_object(
    'invoiceId', i.id,
    'invoiceNumber', i.invoice_number,
    'studentId', i.student_id,
    'studentName', concat_ws(' ', s.first_name, nullif(s.other_names,''), s.last_name),
    'amount', a.amount
  ) order by i.invoice_number), '[]'::jsonb)
  into allocations
  from public.fee_payment_allocations a
  join public.student_invoices i
    on i.id = a.invoice_id and i.school_id = a.school_id
  join public.students s
    on s.id = i.student_id and s.school_id = i.school_id
  where a.school_id = p_school_id and a.payment_id = p_payment_id;

  return jsonb_build_object(
    'id', payment_row.id,
    'receiptNumber', payment_row.receipt_number,
    'amount', payment_row.amount,
    'currencyCode', payment_row.currency_code,
    'paymentMethod', payment_row.payment_method,
    'status', payment_row.status,
    'payerName', payment_row.payer_name,
    'reference', payment_row.reference,
    'notes', payment_row.notes,
    'paidAt', payment_row.paid_at,
    'recordedAt', payment_row.created_at,
    'recordedBy', coalesce(recorded_by_name, 'School finance team'),
    'reversedAt', payment_row.reversed_at,
    'reversalReason', payment_row.reversal_reason,
    'allocations', allocations
  );
end;
$function$;

create or replace function public.reverse_fee_payment(
  p_school_id uuid,
  p_payment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  reversal_time timestamptz := now();
  reason_text text := nullif(btrim(p_reason), '');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to reverse fee payments';
  end if;
  if reason_text is null or length(reason_text) < 3 or length(reason_text) > 500 then
    raise exception 'Provide a reversal reason between 3 and 500 characters';
  end if;

  select * into payment_row
  from public.fee_payments p
  where p.id = p_payment_id and p.school_id = p_school_id
  for update;
  if payment_row.id is null then
    raise exception 'Payment was not found in this school';
  end if;
  if payment_row.status <> 'confirmed' then
    raise exception 'Only confirmed fee payments can be reversed';
  end if;

  update public.fee_payments
  set status = 'reversed',
      reversed_by = actor_user_id,
      reversed_at = reversal_time,
      reversal_reason = reason_text
  where id = p_payment_id and school_id = p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (
    p_school_id,actor_user_id,'finance.fee_payment.reversed','fee_payment',p_payment_id,
    jsonb_build_object(
      'receipt_number',payment_row.receipt_number,
      'amount',payment_row.amount,
      'currency_code',payment_row.currency_code,
      'reason',reason_text
    )
  );

  return jsonb_build_object(
    'paymentId',p_payment_id,
    'receiptNumber',payment_row.receipt_number,
    'status','reversed',
    'reversedAt',reversal_time,
    'reversalReason',reason_text
  );
end;
$function$;

revoke all on function public.get_fee_payment_receipt(uuid,uuid) from public, anon;
revoke all on function public.reverse_fee_payment(uuid,uuid,text) from public, anon;
grant execute on function public.get_fee_payment_receipt(uuid,uuid) to authenticated;
grant execute on function public.reverse_fee_payment(uuid,uuid,text) to authenticated;

comment on function public.reverse_fee_payment(uuid,uuid,text) is
  'Reverses a manually recorded fee receipt in the school ledger. This is not a cash refund or payment-provider reversal.';
