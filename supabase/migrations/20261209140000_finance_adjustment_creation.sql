-- Audited creation of pending invoice adjustments.
-- Approval/rejection remains handled by review_fee_adjustment, which checks
-- school finance permissions and prevents credits from exceeding invoice value.

create or replace function public.create_fee_adjustment(
  p_school_id uuid,
  p_invoice_id uuid,
  p_adjustment_type text,
  p_amount numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  invoice_status text;
  adjustment_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;

  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to create fee adjustments';
  end if;

  if p_adjustment_type not in ('scholarship','discount','waiver','credit','debit')
    or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2)
    or length(btrim(coalesce(p_reason,''))) not between 3 and 500 then
    raise exception 'The fee adjustment details are invalid';
  end if;

  select i.status into invoice_status
  from public.student_invoices i
  where i.id=p_invoice_id and i.school_id=p_school_id
  for update;

  if invoice_status is distinct from 'draft' then
    raise exception 'Fee adjustments can only be added to a draft invoice';
  end if;

  insert into public.student_fee_adjustments(
    school_id, invoice_id, adjustment_type, amount, reason, created_by
  ) values (
    p_school_id, p_invoice_id, p_adjustment_type, p_amount, btrim(p_reason), actor_user_id
  ) returning id into adjustment_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_adjustment.created','student_fee_adjustment',adjustment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'adjustment_type',p_adjustment_type,
      'amount',p_amount,'reason',btrim(p_reason)));

  return jsonb_build_object('adjustment_id',adjustment_id,'invoice_id',p_invoice_id,
    'adjustment_type',p_adjustment_type,'amount',p_amount,'reason',btrim(p_reason),'status','pending');
end;
$function$;

revoke all on function public.create_fee_adjustment(uuid,uuid,text,numeric,text) from public, anon;
grant execute on function public.create_fee_adjustment(uuid,uuid,text,numeric,text) to authenticated;


-- An invoice cannot be issued while adjustments are awaiting review.
-- This check is enforced in the database, not only in the user interface.
create or replace function public.issue_fee_invoice(p_school_id uuid, p_invoice_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  line_total numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to issue fee invoices';
  end if;
  perform 1 from public.student_invoices
  where id=p_invoice_id and school_id=p_school_id and status='draft'
  for update;
  if not found then raise exception 'A draft invoice in this school is required'; end if;

  if exists (
    select 1 from public.student_fee_adjustments
    where school_id=p_school_id and invoice_id=p_invoice_id and status='pending'
  ) then
    raise exception 'All pending fee adjustments must be reviewed before issuing this invoice';
  end if;

  select coalesce(sum(l.line_total),0) into line_total
  from public.student_invoice_lines l
  where l.school_id=p_school_id and l.invoice_id=p_invoice_id;
  select line_total + coalesce(sum(case when a.adjustment_type='debit' then a.amount else -a.amount end),0)
    into line_total
  from public.student_fee_adjustments a
  where a.school_id=p_school_id and a.invoice_id=p_invoice_id and a.status='approved';
  if line_total <= 0 then raise exception 'An invoice must have a positive balance after approved adjustments'; end if;
  update public.student_invoices
  set status='issued', issued_at=now(), issued_by=actor_user_id, updated_at=now()
  where id=p_invoice_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_invoice.issued','student_invoice',p_invoice_id,
    jsonb_build_object('total_amount',line_total));
  return true;
end;
$function$;

revoke all on function public.issue_fee_invoice(uuid,uuid) from public, anon;
grant execute on function public.issue_fee_invoice(uuid,uuid) to authenticated;
