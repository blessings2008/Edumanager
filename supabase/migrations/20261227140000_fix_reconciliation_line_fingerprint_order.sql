-- Fix reconciliation line fingerprint generation.
-- The next line number must be calculated before it is included in the fingerprint.
-- The reconciliation row is locked FOR UPDATE, serializing line additions per reconciliation.

create or replace function public.add_school_finance_reconciliation_line(
  p_school_id uuid,
  p_reconciliation_id uuid,
  p_transaction_date date,
  p_description text,
  p_signed_amount numeric,
  p_external_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  next_line_number integer;
  line_fingerprint text;
  line_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to add statement lines';
  end if;
  if p_transaction_date is null
    or length(btrim(coalesce(p_description,''))) not between 1 and 500
    or p_signed_amount is null or p_signed_amount=0
    or abs(p_signed_amount)>=100000000000000 or round(p_signed_amount,2)<>p_signed_amount then
    raise exception 'Enter a valid transaction date, description and non-zero amount';
  end if;
  if length(btrim(coalesce(p_external_reference,'')))>160 then
    raise exception 'The external reference is too long';
  end if;

  select * into reconciliation_row from public.school_finance_reconciliations r
    where r.id=p_reconciliation_id and r.school_id=p_school_id
    for update;
  if not found or reconciliation_row.status<>'in_progress' then
    raise exception 'The reconciliation is not open for statement lines';
  end if;
  if p_transaction_date<reconciliation_row.statement_start
    or p_transaction_date>reconciliation_row.statement_end then
    raise exception 'The transaction date is outside the statement range';
  end if;

  select coalesce(max(l.line_number),0)+1 into next_line_number
    from public.school_finance_reconciliation_lines l
    where l.reconciliation_id=p_reconciliation_id;

  line_fingerprint := md5(jsonb_build_object(
    'date',p_transaction_date,
    'description',btrim(p_description),
    'amount',round(p_signed_amount,2),
    'reference',nullif(btrim(coalesce(p_external_reference,'')),''),
    'lineNumber',case when nullif(btrim(coalesce(p_external_reference,'')),'') is null
      then next_line_number else null end
  )::text);

  insert into public.school_finance_reconciliation_lines(
    school_id,reconciliation_id,line_number,transaction_date,description,
    external_reference,signed_amount,fingerprint
  ) values (
    p_school_id,p_reconciliation_id,next_line_number,p_transaction_date,btrim(p_description),
    nullif(btrim(coalesce(p_external_reference,'')),''),round(p_signed_amount,2),line_fingerprint
  ) returning id into line_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,line_id,actor_user_id,event_type,details
  ) values (p_school_id,p_reconciliation_id,line_id,actor_user_id,'line_added',
    jsonb_build_object('transactionDate',p_transaction_date,'signedAmount',round(p_signed_amount,2),
      'externalReference',nullif(btrim(coalesce(p_external_reference,'')),'')));

  return jsonb_build_object('id',line_id,'lineNumber',next_line_number);
end;
$function$;
