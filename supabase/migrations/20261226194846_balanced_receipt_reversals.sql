-- Reversals are new, opposite journals. Original entries remain posted so
-- reports include both sides and preserve the full audit trail.
create unique index school_finance_one_reversal_per_journal
  on public.school_finance_journal_entries(school_id,reversal_of_id)
  where reversal_of_id is not null;

create or replace function private.reverse_school_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  original public.school_finance_journal_entries%rowtype;
  lines jsonb;
  result jsonb;
  reversal_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A reversal reason is required';
  end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.status<>'posted' or original.source_type='reversal'
    or original.reversal_of_id is not null then
    raise exception 'A posted original journal is required';
  end if;
  if exists(select 1 from public.school_finance_journal_entries
    where school_id=p_school_id and reversal_of_id=p_journal_id) then
    raise exception 'This journal has already been reversed';
  end if;
  select jsonb_agg(jsonb_build_object('accountId',l.account_id,'debit',l.credit,
    'credit',l.debit,'description','Reversal') order by l.line_number)
    into lines from public.school_finance_journal_lines l
    where l.school_id=p_school_id and l.journal_entry_id=p_journal_id;
  result := public.post_school_finance_journal(p_school_id,p_period_id,p_entry_date,
    'Reversal: '||btrim(p_reason),'reversal',p_journal_id,'journal-reversal:'||p_journal_id::text,lines);
  reversal_id := (result->>'id')::uuid;
  update public.school_finance_journal_entries set reversal_of_id=p_journal_id
    where school_id=p_school_id and id=reversal_id;
  return result;
end;
$function$;
revoke all on function private.reverse_school_finance_journal(uuid,uuid,uuid,date,text)
  from public,anon,authenticated;

-- Replace the receipt guard with an atomic reversal: if a posted receipt is
-- reversed, an open period and opposite journal are required in the same transaction.
create or replace function private.guard_posted_fee_receipt_reversal()
returns trigger language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  journal_id uuid;
  period_id uuid;
begin
  if old.status='confirmed' and new.status<>'confirmed' then
    select j.id into journal_id from public.school_finance_journal_entries j
      where j.school_id=old.school_id and j.source_type='fee_payment'
        and j.source_id=old.id and j.status='posted';
    if journal_id is not null then
      if new.status<>'reversed' then raise exception 'Use the receipt reversal workflow'; end if;
      select p.id into period_id from public.school_financial_periods p
        where p.school_id=old.school_id and p.status='open'
          and current_date between p.period_start and p.period_end;
      if period_id is null then raise exception 'An open financial period is required for reversal'; end if;
      perform private.reverse_school_finance_journal(old.school_id,journal_id,period_id,current_date,new.reversal_reason);
    end if;
  end if;
  return new;
end;
$function$;
