-- Manual journal requests: only independent reviewers may post them.
-- Existing system workflows call the general posting function from SECURITY DEFINER RPCs.
revoke all on function public.post_school_finance_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  from public,anon,authenticated,service_role;

create or replace function private.post_approved_manual_journal(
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
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You do not have permission to post school journal entries';
  end if;
  if p_entry_date is null or length(btrim(coalesce(p_description,''))) not between 3 and 500 then
    raise exception 'A valid entry date and description are required';
  end if;
  if p_source_type is null or p_source_type not in ('manual','reversal') or p_source_id is null then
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
      'status',existing_entry.status,'totalDebit',existing_entry.total_debit,'totalCredit',existing_entry.total_credit,'alreadyPosted',true);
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

revoke all on function private.post_approved_manual_journal(uuid,uuid,date,text,text,uuid,text,jsonb)
  from public,anon,authenticated,service_role;

create table private.school_manual_journal_requests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  period_id uuid not null,
  reversal_of_id uuid references public.school_finance_journal_entries(id) on delete restrict,
  entry_date date not null,
  description text not null check (length(btrim(description)) between 3 and 500),
  lines jsonb not null check (jsonb_typeof(lines)='array' and jsonb_array_length(lines) between 2 and 100),
  idempotency_key text not null check (length(btrim(idempotency_key)) between 8 and 160),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  reviewed_by uuid references public.users(id) on delete restrict,
  reviewed_at timestamptz,
  rejection_reason text,
  journal_id uuid references public.school_finance_journal_entries(id) on delete restrict,
  unique (school_id,idempotency_key),
  foreign key (school_id,period_id) references public.school_financial_periods(school_id,id) on delete restrict,
  check (reviewed_by is null or reviewed_by<>created_by)
);
revoke all on table private.school_manual_journal_requests from public,anon,authenticated,service_role;
create unique index school_manual_journal_reversal_request_unique
  on private.school_manual_journal_requests(school_id,reversal_of_id)
  where reversal_of_id is not null and status in ('pending','approved');
create index school_manual_journal_requests_pending_idx on private.school_manual_journal_requests(school_id,status,created_at);

create or replace function public.submit_school_manual_journal(
  p_school_id uuid,p_period_id uuid,p_entry_date date,p_description text,p_key text,p_lines jsonb
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare actor uuid; req private.school_manual_journal_requests%rowtype;
begin
  select id into actor from public.users where auth_user_id=auth.uid() and status='active';
  if actor is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You cannot submit journal entries';
  end if;
  if p_entry_date is null or length(btrim(coalesce(p_description,''))) not between 3 and 500
    or length(btrim(coalesce(p_key,''))) not between 8 and 160
    or p_lines is null or jsonb_typeof(p_lines)<>'array' then
    raise exception 'Invalid journal request';
  end if;
  if jsonb_array_length(p_lines) not between 2 and 100 then raise exception 'Invalid journal lines'; end if;
  if not exists(select 1 from public.school_financial_periods where school_id=p_school_id
    and id=p_period_id and status='open' and p_entry_date between period_start and period_end) then
    raise exception 'An open period covering the entry date is required';
  end if;
  insert into private.school_manual_journal_requests(school_id,period_id,entry_date,description,lines,idempotency_key,created_by)
  values(p_school_id,p_period_id,p_entry_date,btrim(p_description),p_lines,btrim(p_key),actor)
  on conflict (school_id,idempotency_key) do nothing;
  select * into req from private.school_manual_journal_requests
    where school_id=p_school_id and idempotency_key=btrim(p_key);
  if req.created_by<>actor or req.period_id<>p_period_id or req.entry_date<>p_entry_date
    or req.description<>btrim(p_description) or req.lines<>p_lines then
    raise exception 'This request key has already been used';
  end if;
  return jsonb_build_object('id',req.id,'status',req.status);
end;
$function$;

-- A reversal is also a request; the original entry is never edited or deleted.
create or replace function public.submit_school_manual_reversal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,p_reason text,p_key text
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare original public.school_finance_journal_entries%rowtype; lines jsonb; result jsonb; req_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You cannot submit journal reversals';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then raise exception 'A reversal reason is required'; end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.source_type<>'manual' or original.status<>'posted' or original.reversal_of_id is not null then
    raise exception 'Only posted manual journals can be reversed here';
  end if;
  if exists(select 1 from public.school_finance_journal_entries where school_id=p_school_id and reversal_of_id=p_journal_id) then
    raise exception 'This journal has already been reversed';
  end if;
  select jsonb_agg(jsonb_build_object('accountId',l.account_id,'costCentreId',l.cost_centre_id,
    'debit',l.credit,'credit',l.debit,'description','Reversal') order by l.line_number)
    into lines from public.school_finance_journal_lines l
    where l.school_id=p_school_id and l.journal_entry_id=p_journal_id;
  result:=public.submit_school_manual_journal(p_school_id,p_period_id,p_entry_date,'Reversal: '||btrim(p_reason),p_key,lines);
  req_id:=(result->>'id')::uuid;
  if exists(select 1 from private.school_manual_journal_requests
    where school_id=p_school_id and id=req_id and reversal_of_id=p_journal_id) then
    return result;
  end if;
  update private.school_manual_journal_requests set reversal_of_id=p_journal_id
    where school_id=p_school_id and id=req_id and status='pending' and reversal_of_id is null;
  if not found then raise exception 'This request key cannot be used for this reversal'; end if;
  return result;
end;
$function$;

create or replace function public.list_school_manual_journal_requests(p_school_id uuid)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'You cannot view journal requests';
  end if;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]'::jsonb) into result
  from (select * from private.school_manual_journal_requests where school_id=p_school_id
    order by created_at desc limit 100) q;
  return result;
end;
$function$;

create or replace function public.review_school_manual_journal(
  p_school_id uuid,p_request_id uuid,p_decision text,p_reason text default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare actor uuid; req private.school_manual_journal_requests%rowtype; posted jsonb;
  member_role text; member_id uuid; approval_limit numeric(16,2); approval_currency text; school_currency text;
begin
  select id into actor from public.users where auth_user_id=auth.uid() and status='active';
  if actor is null or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You cannot review journal requests';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Invalid decision'; end if;
  select * into req from private.school_manual_journal_requests
    where school_id=p_school_id and id=p_request_id for update;
  if not found or req.status<>'pending' then raise exception 'Request is not pending'; end if;
  if req.created_by=actor then raise exception 'You cannot review your own journal request'; end if;
  if p_decision='reject' then
    if length(btrim(coalesce(p_reason,''))) not between 3 and 500 then raise exception 'A rejection reason is required'; end if;
    update private.school_manual_journal_requests set status='rejected',reviewed_by=actor,reviewed_at=now(),
      rejection_reason=btrim(p_reason) where id=req.id and school_id=p_school_id;
    return jsonb_build_object('id',req.id,'status','rejected');
  end if;
  select m.id,m.role into member_id,member_role from public.school_memberships m
    where m.school_id=p_school_id and m.user_id=actor and m.status='active';
  if member_role is distinct from 'school_owner' then
    select l.max_approval_amount,l.currency_code into approval_limit,approval_currency
      from private.school_finance_approval_limits l where l.school_id=p_school_id and l.membership_id=member_id;
    if not found then raise exception 'The school owner must assign an approval limit before this member can approve journals'; end if;
    select s.currency_code::text into school_currency from public.schools s where s.id=p_school_id;
    if approval_currency is distinct from school_currency then raise exception 'Approval limit currency does not match school currency'; end if;
  end if;
  if req.reversal_of_id is not null then
    perform 1 from public.school_finance_journal_entries j where j.school_id=p_school_id
      and j.id=req.reversal_of_id and j.source_type='manual' and j.status='posted'
      and j.reversal_of_id is null for update;
    if not found or exists(select 1 from public.school_finance_journal_entries j
      where j.school_id=p_school_id and j.reversal_of_id=req.reversal_of_id) then
      raise exception 'Original journal is unavailable or already reversed';
    end if;
  end if;
  posted:=private.post_approved_manual_journal(p_school_id,req.period_id,req.entry_date,req.description,
    case when req.reversal_of_id is null then 'manual' else 'reversal' end,
    coalesce(req.reversal_of_id,req.id),'manual-request:'||req.id::text,req.lines);
  if req.reversal_of_id is not null then
    update public.school_finance_journal_entries set reversal_of_id=req.reversal_of_id
      where school_id=p_school_id and id=(posted->>'id')::uuid;
  end if;
  if member_role is distinct from 'school_owner' and (posted->>'totalDebit')::numeric > approval_limit then
    raise exception 'This journal exceeds your approval limit';
  end if;
  update private.school_manual_journal_requests set status='approved',reviewed_by=actor,reviewed_at=now(),
    journal_id=(posted->>'id')::uuid where id=req.id and school_id=p_school_id;
  return jsonb_build_object('id',req.id,'status','approved','journalId',posted->>'id');
end;
$function$;

revoke all on function public.submit_school_manual_journal(uuid,uuid,date,text,text,jsonb) from public,anon;
revoke all on function public.list_school_manual_journal_requests(uuid) from public,anon;
revoke all on function public.review_school_manual_journal(uuid,uuid,text,text) from public,anon;
grant execute on function public.submit_school_manual_journal(uuid,uuid,date,text,text,jsonb) to authenticated;
grant execute on function public.list_school_manual_journal_requests(uuid) to authenticated;
grant execute on function public.review_school_manual_journal(uuid,uuid,text,text) to authenticated;

-- Direct manual reversals must not bypass independent review.
revoke all on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text)
  from public,anon,authenticated,service_role;
revoke all on function public.submit_school_manual_reversal(uuid,uuid,uuid,date,text,text) from public,anon;
grant execute on function public.submit_school_manual_reversal(uuid,uuid,uuid,date,text,text) to authenticated;
