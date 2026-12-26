-- Extend fee receipt details for invoice-free student-account payments.
-- Legacy invoice allocations remain visible and unchanged.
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
  legacy_allocations jsonb;
  account_allocations jsonb;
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
    'allocationType', 'invoice',
    'invoiceId', i.id,
    'invoiceNumber', i.invoice_number,
    'studentId', i.student_id,
    'studentName', concat_ws(' ', s.first_name, nullif(s.other_names,''), s.last_name),
    'amount', a.amount
  ) order by i.invoice_number), '[]'::jsonb)
  into legacy_allocations
  from public.fee_payment_allocations a
  join public.student_invoices i
    on i.id = a.invoice_id and i.school_id = a.school_id
  join public.students s
    on s.id = i.student_id and s.school_id = i.school_id
  where a.school_id = p_school_id and a.payment_id = p_payment_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationType', 'student_account',
    'invoiceId', null,
    'invoiceNumber', null,
    'studentId', a.student_id,
    'studentName', concat_ws(' ', s.first_name, nullif(s.other_names,''), s.last_name),
    'academicYearId', a.academic_year_id,
    'amount', a.amount
  ) order by s.last_name,s.first_name), '[]'::jsonb)
  into account_allocations
  from public.fee_payment_account_allocations a
  join public.students s
    on s.id = a.student_id and s.school_id = a.school_id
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
    'allocations', coalesce(legacy_allocations, '[]'::jsonb) || coalesce(account_allocations, '[]'::jsonb)
  );
end;
$function$;
