-- Keep manual journal posting restricted to finance:write while allowing
-- approved expenses to post through a private, narrowly-scoped accounting path.
create or replace function private.post_school_finance_expense_journal(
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
set search_path = pg_catalog,public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  period_row public.school_financial_periods%rowtype;
  line_item jsonb;
  line_account_id uuid;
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
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You do not have permission to post approved expense journals';
  end if;
  if p_source_type is distinct from 'expense' or p_source_id is null then
    raise exception 'The internal expense posting path only accepts expense sources';
  end if;
  if not exists (
    select 1 from public.school_finance_expenses e
    where e.id=p_source_id and e.school_id=p_school_id
      and e.status='pending_approval'
  ) then
    raise exception 'Only a pending expense can be posted through the approval workflow';
  end if;
  if p_entry_date is null or length(btrim(coalesce(p_description,''))) not between 3 and 500 then
    raise exception 'A valid entry date and description are required';
  end if;
  if p_source_type not in ('manual','fee_payment','fee_adjustment','expense','payroll','bank_transfer','opening_balance','reversal','other') then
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
      school_id,journal_entry_id,line_number,account_id,description,debit,credit
    ) values (
      p_school_id,entry_id,line_count,(line_item->>'accountId')::uuid,
      left(btrim(coalesce(line_item->>'description','')),200),
      (line_item->>'debit')::numeric(16,2),(line_item->>'credit')::numeric(16,2)
    );
  end loop;

  return jsonb_build_object('id',entry_id,'entryNumber',entry_number,'status','posted',
    'totalDebit',debit_total,'totalCredit',credit_total,'alreadyPosted',false);
end;
$function$;


revoke all on function private.post_school_finance_expense_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  from public,anon,authenticated,service_role;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You do not have permission to approve or reject expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=private.post_school_finance_expense_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;

revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;
