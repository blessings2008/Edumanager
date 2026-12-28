-- Student fee accrual posting uses source_type = 'fee_charge'. Keep the
-- shared journal posting function aligned with that supported workflow.
create or replace function public.post_school_finance_journal(
  p_school_id uuid,
  p_financial_period_id uuid,
  p_entry_date date,
  p_description text,
  p_source_type text,
  p_source_id uuid,
  p_idempotency_key text,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  line_item jsonb;
  line_account_id uuid;
  line_cost_centre_id uuid;
  cost_centre_row public.school_finance_cost_centres%rowtype;
  line_debit numeric(16,2);
  line_credit numeric(16,2);
  line_description text;
  line_count integer := 0;
  debit_total numeric(16,2) := 0;
  credit_total numeric(16,2) := 0;
  entry_id uuid;
  entry_number text;
  existing_entry public.school_finance_journal_entries%rowtype;
  request_fingerprint text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to post school journal entries';
  end if;
  if p_entry_date is null or length(btrim(coalesce(p_description,''))) not between 3 and 500 then
    raise exception 'A valid entry date and description are required';
  end if;
  if p_source_type not in ('manual','fee_charge','fee_payment','fee_adjustment','expense','payroll','bank_transfer','opening_balance','reversal','other') then
    raise exception 'Invalid journal source type';
  end if;
  if p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 8 and 160 then
    raise exception 'A valid idempotency key is required';
  end if;
  if p_lines is null or jsonb_typeof(p_lines)<>'array'
    or jsonb_array_length(p_lines)<2 or jsonb_array_length(p_lines)>100 then
    raise exception 'A journal entry must contain between 2 and 100 lines';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_idempotency_key,0));
  request_fingerprint := md5(jsonb_build_object(
    'periodId',p_financial_period_id,'entryDate',p_entry_date,'description',btrim(p_description),
    'sourceType',p_source_type,'sourceId',p_source_id,'lines',p_lines
  )::text);
  select * into existing_entry from public.school_finance_journal_entries j
    where j.school_id=p_school_id and j.idempotency_key=p_idempotency_key;
  if found then
    if existing_entry.request_fingerprint<>request_fingerprint then
      raise exception 'The idempotency key has already been used for a different journal entry';
    end if;
    return jsonb_build_object('id',existing_entry.id,'entryNumber',existing_entry.entry_number,
      'status',existing_entry.status,'alreadyPosted',true);
  end if;

  select * into period_row from public.school_financial_periods p
    where p.id=p_financial_period_id and p.school_id=p_school_id for update;
  if not found or period_row.status<>'open'
    or p_entry_date < period_row.period_start or p_entry_date > period_row.period_end then
    raise exception 'The entry date must fall within an open financial period';
  end if;

  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(line_item)<>'object'
      or coalesce(line_item->>'accountId','') !~* '^[0-9a-f-]{36}$'
      or coalesce(line_item->>'debit','') !~ '^([0-9]+)([.][0-9]{1,2})?$'
      or coalesce(line_item->>'credit','') !~ '^([0-9]+)([.][0-9]{1,2})?$' then
      raise exception 'A journal line contains invalid account or amount values';
    end if;
    line_account_id := (line_item->>'accountId')::uuid;
    line_cost_centre_id := nullif(line_item->>'costCentreId','')::uuid;
    if line_cost_centre_id is not null then
      select * into cost_centre_row from public.school_finance_cost_centres
        where school_id=p_school_id and id=line_cost_centre_id and is_active;
      if not found then raise exception 'A journal line references an inactive or unavailable cost centre'; end if;
    end if;
    line_debit := (line_item->>'debit')::numeric(16,2);
    line_credit := (line_item->>'credit')::numeric(16,2);
    line_description := left(btrim(coalesce(line_item->>'description','')),200);
    if (line_debit>0 and line_credit>0) or (line_debit=0 and line_credit=0)
      or line_debit<0 or line_credit<0 then
      raise exception 'Each journal line must contain either a debit or a credit';
    end if;
    if not exists(select 1 from public.school_chart_of_accounts a
      where a.id=line_account_id and a.school_id=p_school_id
        and a.is_active and a.allow_posting) then
      raise exception 'A journal line references an inactive or unavailable account';
    end if;
    debit_total := debit_total + line_debit;
    credit_total := credit_total + line_credit;
    line_count := line_count + 1;
  end loop;

  if line_count<2 or debit_total<=0 or debit_total<>credit_total then
    raise exception 'Journal entries must have equal, non-zero debit and credit totals';
  end if;

  entry_id := gen_random_uuid();
  entry_number := 'JRN-' || to_char(p_entry_date,'YYYYMMDD') || '-' || upper(substr(replace(entry_id::text,'-',''),1,8));
  insert into public.school_finance_journal_entries(
    id,school_id,financial_period_id,entry_number,entry_date,description,source_type,source_id,
    idempotency_key,request_fingerprint,status,total_debit,total_credit,created_by,posted_by,posted_at
  ) values (
    entry_id,p_school_id,p_financial_period_id,entry_number,p_entry_date,btrim(p_description),p_source_type,
    p_source_id,p_idempotency_key,request_fingerprint,'posted',debit_total,credit_total,actor_user_id,actor_user_id,now()
  );

  line_count := 0;
  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    line_count := line_count + 1;
    insert into public.school_finance_journal_lines(
      school_id,journal_entry_id,line_number,account_id,cost_centre_id,description,debit,credit
    ) values (
      p_school_id,entry_id,line_count,(line_item->>'accountId')::uuid,nullif(line_item->>'costCentreId','')::uuid,
      left(btrim(coalesce(line_item->>'description','')),200),
      (line_item->>'debit')::numeric(16,2),(line_item->>'credit')::numeric(16,2)
    );
  end loop;

  return jsonb_build_object('id',entry_id,'entryNumber',entry_number,'status','posted',
    'totalDebit',debit_total,'totalCredit',credit_total,'alreadyPosted',false);
end;
$function$;

revoke all on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  from public,anon;
grant execute on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  to authenticated;
