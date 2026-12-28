-- Reversal journals must remain possible when an account on the original
-- journal has since been deactivated. This private path copies only the exact
-- opposite lines from a locked, posted original journal and does not permit
-- arbitrary postings to inactive accounts.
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
    raise exception 'This journal has already been reversed with different reversal details';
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


-- Retire the legacy manual journal reversal RPC and require cash-effect confirmation.
drop function if exists public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text);
create or replace function public.reverse_manual_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,
  p_reason text,p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  original public.school_finance_journal_entries%rowtype;
  reversal_result jsonb;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if p_entry_date is null or reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;
  if p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that the opposite journal and any cash, bank or mobile-money movement are correct';
  end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.source_type<>'manual' or original.status<>'posted' then
    raise exception 'Only posted manual journals can be reversed here';
  end if;
  if p_entry_date<original.entry_date then
    raise exception 'The reversal date cannot precede the original journal date';
  end if;
  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,p_journal_id,p_period_id,p_entry_date,reason_text
  );
  if not exists(select 1 from public.audit_events e
    where e.school_id=p_school_id and e.action='finance.manual_journal.reversed'
      and e.entity_type='school_finance_journal_entry' and e.entity_id=p_journal_id
      and e.metadata->>'reversal_journal_entry_id'=reversal_result->>'id') then
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.manual_journal.reversed','school_finance_journal_entry',p_journal_id,
      jsonb_build_object('reversal_journal_entry_id',reversal_result->>'id',
        'reversal_date',p_entry_date,'reason',reason_text,'cash_effect_confirmed',true));
  end if;
  return reversal_result||jsonb_build_object('cashEffectConfirmed',true);
end;
$function$;

revoke all on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text,boolean) to authenticated;
