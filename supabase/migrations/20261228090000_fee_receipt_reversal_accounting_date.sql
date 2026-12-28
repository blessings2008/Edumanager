-- Fee receipt reversals must use an explicit school-selected accounting date.
-- The reversal is a new opposite journal; the original receipt and journal remain intact.

alter table public.fee_payments
  add column if not exists reversal_entry_date date,
  add column if not exists reversal_cash_effect_confirmed boolean not null default false;

alter table public.fee_payments
  drop constraint if exists fee_payments_reversal_cash_effect_check;
alter table public.fee_payments
  add constraint fee_payments_reversal_cash_effect_check
  check (status='reversed' or reversal_cash_effect_confirmed=false);

-- Preserve a useful accounting date for receipts reversed by the previous
-- current_date-based workflow.
update public.fee_payments p
set reversal_entry_date = coalesce(
  (
    select r.entry_date
    from public.school_finance_journal_entries original
    join public.school_finance_journal_entries r
      on r.school_id=original.school_id and r.reversal_of_id=original.id
    where original.school_id=p.school_id
      and original.source_type='fee_payment'
      and original.source_id=p.id
    order by r.created_at desc
    limit 1
  ),
  (p.reversed_at at time zone 'Africa/Blantyre')::date,
  (p.paid_at at time zone 'Africa/Blantyre')::date
)
where p.status='reversed' and p.reversal_entry_date is null;

update public.fee_payments p
set reversal_cash_effect_confirmed=true
where p.status='reversed'
  and exists(
    select 1 from public.school_finance_journal_entries original
    join public.school_finance_journal_entries reversal
      on reversal.school_id=original.school_id and reversal.reversal_of_id=original.id
    where original.school_id=p.school_id and original.source_type='fee_payment'
      and original.source_id=p.id
  );

-- Use the explicit date for receipt reversals. This private implementation
-- also permits reversing historical journals that contain accounts which
-- have since been deactivated; it only copies the exact opposite of the
-- locked original journal.
create or replace function private.reverse_school_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  original public.school_finance_journal_entries%rowtype;
  period_row public.school_financial_periods%rowtype;
  reversal_id uuid;
  reversal_number text;
  request_fingerprint text;
  existing_reversal public.school_finance_journal_entries%rowtype;
  original_line_count integer;
  reversal_debit numeric(16,2);
  reversal_credit numeric(16,2);
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null then raise exception 'An active user account is required'; end if;
  if p_entry_date is null or length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;

  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.status<>'posted' or original.source_type='reversal'
    or original.reversal_of_id is not null then
    raise exception 'A posted original journal is required';
  end if;
  if p_entry_date < original.entry_date then
    raise exception 'The reversal date cannot precede the original journal date';
  end if;

  request_fingerprint:=md5(jsonb_build_object(
    'originalJournalId',p_journal_id,'periodId',p_period_id,
    'entryDate',p_entry_date,'reason',btrim(p_reason)
  )::text);
  perform pg_advisory_xact_lock(hashtextextended(
    p_school_id::text||':journal-reversal:'||p_journal_id::text,0
  ));
  select * into existing_reversal from public.school_finance_journal_entries
    where school_id=p_school_id and idempotency_key='journal-reversal:'||p_journal_id::text;
  if found then
    if existing_reversal.reversal_of_id is distinct from p_journal_id
      or existing_reversal.request_fingerprint<>request_fingerprint then
      raise exception 'A conflicting reversal already exists for this journal';
    end if;
    return jsonb_build_object('id',existing_reversal.id,
      'entryNumber',existing_reversal.entry_number,
      'status',existing_reversal.status,'alreadyPosted',true);
  end if;

  if exists(select 1 from public.school_finance_journal_entries
    where school_id=p_school_id and reversal_of_id=p_journal_id) then
    raise exception 'This journal has already been reversed';
  end if;

  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and id=p_period_id for update;
  if not found or period_row.status<>'open'
    or p_entry_date < period_row.period_start or p_entry_date > period_row.period_end then
    raise exception 'The reversal date must fall within an open financial period';
  end if;

  select count(*),coalesce(sum(l.credit),0),coalesce(sum(l.debit),0)
    into original_line_count,reversal_debit,reversal_credit
    from public.school_finance_journal_lines l
    where l.school_id=p_school_id and l.journal_entry_id=p_journal_id;
  if original_line_count<2 or reversal_debit<=0 or reversal_debit<>reversal_credit then
    raise exception 'The original journal lines are incomplete or unbalanced';
  end if;

  reversal_id:=gen_random_uuid();
  reversal_number:='JRN-'||to_char(p_entry_date,'YYYYMMDD')||'-'||
    upper(substr(replace(reversal_id::text,'-',''),1,8));

  insert into public.school_finance_journal_entries(
    id,school_id,financial_period_id,entry_number,entry_date,description,
    source_type,source_id,idempotency_key,request_fingerprint,status,
    total_debit,total_credit,created_by,posted_by,posted_at,reversal_of_id
  ) values (
    reversal_id,p_school_id,p_period_id,reversal_number,p_entry_date,
    'Reversal: '||btrim(p_reason),'reversal',p_journal_id,
    'journal-reversal:'||p_journal_id::text,request_fingerprint,'posted',
    reversal_debit,reversal_credit,actor_user_id,actor_user_id,now(),p_journal_id
  );

  insert into public.school_finance_journal_lines(
    school_id,journal_entry_id,line_number,account_id,cost_centre_id,description,debit,credit
  )
  select p_school_id,reversal_id,l.line_number,l.account_id,l.cost_centre_id,'Reversal',
    l.credit,l.debit
  from public.school_finance_journal_lines l
  where l.school_id=p_school_id and l.journal_entry_id=p_journal_id
  order by l.line_number;

  return jsonb_build_object('id',reversal_id,'entryNumber',reversal_number,
    'status','posted','totalDebit',reversal_debit,
    'totalCredit',reversal_credit,'alreadyPosted',false);
end;
$function$;

revoke all on function private.reverse_school_finance_journal(uuid,uuid,uuid,date,text)
  from public,anon,authenticated;

create or replace function private.guard_posted_fee_receipt_reversal()
returns trigger
language plpgsql
security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  journal_id uuid;
  period_id uuid;
begin
  if old.status='confirmed' and new.status<>'confirmed' then
    if new.status<>'reversed' then
      raise exception 'Use the receipt reversal workflow';
    end if;
    if new.reversal_entry_date is null then
      raise exception 'An explicit accounting reversal date is required';
    end if;
    if new.reversal_entry_date < (coalesce(old.paid_at,old.created_at) at time zone 'Africa/Blantyre')::date then
      raise exception 'The reversal date cannot precede the original receipt date';
    end if;
    if new.reversal_cash_effect_confirmed is distinct from true then
      raise exception 'Confirm that no funds were received for this receipt or that the funds were returned before reversing it';
    end if;

    select j.id into journal_id
    from public.school_finance_journal_entries j
    where j.school_id=old.school_id
      and j.source_type='fee_payment'
      and j.source_id=old.id
      and j.status='posted';

    if journal_id is not null then
      select p.id into period_id
      from public.school_financial_periods p
      where p.school_id=old.school_id
        and p.status='open'
        and new.reversal_entry_date between p.period_start and p.period_end;
      if period_id is null then
        raise exception 'An open financial period covering the reversal date is required';
      end if;
      perform private.reverse_school_finance_journal(
        old.school_id,journal_id,period_id,new.reversal_entry_date,new.reversal_reason
      );
    end if;
  end if;
  return new;
end;
$function$;

create or replace function public.get_fee_payment_receipt(
  p_school_id uuid,p_payment_id uuid
) returns jsonb
language plpgsql stable security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  recorded_by_name text;
  legacy_allocations jsonb;
  account_allocations jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'You do not have permission to view fee receipts';
  end if;

  select * into payment_row from public.fee_payments p
  where p.id=p_payment_id and p.school_id=p_school_id;
  if payment_row.id is null then raise exception 'Payment receipt was not found in this school'; end if;

  select u.full_name into recorded_by_name from public.users u where u.id=payment_row.recorded_by;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationType','invoice','invoiceId',i.id,'invoiceNumber',i.invoice_number,
    'studentId',i.student_id,
    'studentName',concat_ws(' ',s.first_name,nullif(s.other_names,''),s.last_name),
    'amount',a.amount
  ) order by i.invoice_number),'[]'::jsonb)
  into legacy_allocations
  from public.fee_payment_allocations a
  join public.student_invoices i on i.id=a.invoice_id and i.school_id=a.school_id
  join public.students s on s.id=i.student_id and s.school_id=i.school_id
  where a.school_id=p_school_id and a.payment_id=p_payment_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationType','student_account','invoiceId',null,'invoiceNumber',null,
    'studentId',a.student_id,
    'studentName',concat_ws(' ',s.first_name,nullif(s.other_names,''),s.last_name),
    'academicYearId',a.academic_year_id,'amount',a.amount
  ) order by s.last_name,s.first_name),'[]'::jsonb)
  into account_allocations
  from public.fee_payment_account_allocations a
  join public.students s on s.id=a.student_id and s.school_id=a.school_id
  where a.school_id=p_school_id and a.payment_id=p_payment_id;

  return jsonb_build_object(
    'id',payment_row.id,'receiptNumber',payment_row.receipt_number,'amount',payment_row.amount,
    'currencyCode',payment_row.currency_code,'paymentMethod',payment_row.payment_method,
    'status',payment_row.status,'payerName',payment_row.payer_name,
    'reference',payment_row.reference,'notes',payment_row.notes,'paidAt',payment_row.paid_at,
    'recordedAt',payment_row.created_at,'recordedBy',coalesce(recorded_by_name,'School finance team'),
    'reversedAt',payment_row.reversed_at,'reversalReason',payment_row.reversal_reason,
    'reversalDate',payment_row.reversal_entry_date,
    'allocations',coalesce(legacy_allocations,'[]'::jsonb)||coalesce(account_allocations,'[]'::jsonb)
  );
end;
$function$;

drop function public.reverse_fee_payment(uuid,uuid,text);

create function public.reverse_fee_payment(
  p_school_id uuid,p_payment_id uuid,p_reversal_date date,p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql
security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  payment_row public.fee_payments%rowtype;
  reversal_time timestamptz := now();
  reason_text text := nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to reverse fee payments';
  end if;
  if p_reversal_date is null then raise exception 'A reversal accounting date is required'; end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that no funds were received for this receipt or that the funds were returned before reversing it';
  end if;
  if reason_text is null or length(reason_text) not between 3 and 500 then
    raise exception 'Provide a reversal reason between 3 and 500 characters';
  end if;

  select * into payment_row from public.fee_payments p
  where p.id=p_payment_id and p.school_id=p_school_id for update;
  if payment_row.id is null then raise exception 'Payment was not found in this school'; end if;
  if payment_row.status<>'confirmed' then raise exception 'Only confirmed fee payments can be reversed'; end if;
  if p_reversal_date < (coalesce(payment_row.paid_at,payment_row.created_at) at time zone 'Africa/Blantyre')::date then
    raise exception 'The reversal date cannot precede the original receipt date';
  end if;

  update public.fee_payments
  set status='reversed',reversed_by=actor_user_id,reversed_at=reversal_time,
      reversal_reason=reason_text,reversal_entry_date=p_reversal_date,
      reversal_cash_effect_confirmed=true
  where id=p_payment_id and school_id=p_school_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (p_school_id,actor_user_id,'finance.fee_payment.reversed','fee_payment',p_payment_id,
    jsonb_build_object('receipt_number',payment_row.receipt_number,'amount',payment_row.amount,
      'currency_code',payment_row.currency_code,'reason',reason_text,'reversal_date',p_reversal_date,
      'cash_effect_confirmed',true));

  return jsonb_build_object('paymentId',p_payment_id,'receiptNumber',payment_row.receipt_number,
    'status','reversed','reversedAt',reversal_time,'reversalDate',p_reversal_date,
    'reversalReason',reason_text,'cashEffectConfirmed',true);
end;
$function$;

revoke all on function public.get_fee_payment_receipt(uuid,uuid) from public,anon;
revoke all on function public.reverse_fee_payment(uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.get_fee_payment_receipt(uuid,uuid) to authenticated;
grant execute on function public.reverse_fee_payment(uuid,uuid,date,text,boolean) to authenticated;


-- Receipts can now originate from legacy invoice allocations or the newer
-- student-account workflow. Return both without double-counting charge detail.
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
  charge_allocations jsonb;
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

  select coalesce(jsonb_agg(x.item order by x.sort_order,x.sort_key), '[]'::jsonb)
  into allocations
  from (
    select jsonb_build_object(
      'allocationType','invoice',
      'invoiceId',i.id,
      'invoiceNumber',i.invoice_number,
      'studentId',i.student_id,
      'studentName',concat_ws(' ',s.first_name,nullif(s.other_names,''),s.last_name),
      'amount',a.amount
    ) as item,0 as sort_order,i.invoice_number as sort_key
    from public.fee_payment_allocations a
    join public.student_invoices i on i.id=a.invoice_id and i.school_id=a.school_id
    join public.students s on s.id=i.student_id and s.school_id=i.school_id
    where a.school_id=p_school_id and a.payment_id=p_payment_id

    union all

    select jsonb_build_object(
      'allocationType','student_account',
      'studentId',a.student_id,
      'studentName',concat_ws(' ',s.first_name,nullif(s.other_names,''),s.last_name),
      'academicYearId',a.academic_year_id,
      'academicYearName',y.name,
      'amount',a.amount
    ) as item,1 as sort_order,y.name as sort_key
    from public.fee_payment_account_allocations a
    join public.students s on s.id=a.student_id and s.school_id=a.school_id
    join public.academic_years y on y.id=a.academic_year_id and y.school_id=a.school_id
    where a.school_id=p_school_id and a.payment_id=p_payment_id
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
    'chargeId',c.id,
    'description',c.description,
    'academicYearId',c.academic_year_id,
    'amount',a.amount
  ) order by c.due_date,c.description), '[]'::jsonb)
  into charge_allocations
  from public.fee_payment_charge_allocations a
  join public.student_fee_charges c
    on c.id=a.charge_id and c.school_id=a.school_id
  where a.school_id=p_school_id and a.payment_id=p_payment_id;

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
    'reversalEntryDate', payment_row.reversal_entry_date,
    'reversalCashEffectConfirmed', payment_row.reversal_cash_effect_confirmed,
    'allocations', allocations,
    'chargeAllocations', charge_allocations
  );
end;
$function$;
