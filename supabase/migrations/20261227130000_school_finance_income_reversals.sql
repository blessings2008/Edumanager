-- Audited reversals for non-fee income receipts.
-- Reversal posts an opposite journal in an explicitly selected open period;
-- the original receipt and journal remain intact for audit and reporting.
alter table public.school_finance_income_records
  add column reversed_at timestamptz,
  add column reversed_by uuid references public.users(id) on delete restrict,
  add column reversal_journal_entry_id uuid,
  add column reversal_reason text;

alter table public.school_finance_income_records
  add constraint school_finance_income_reversal_journal_fk
  foreign key (school_id,reversal_journal_entry_id)
  references public.school_finance_journal_entries(school_id,id) on delete restrict;

create unique index school_finance_income_one_reversal
  on public.school_finance_income_records(school_id,reversal_journal_entry_id)
  where reversal_journal_entry_id is not null;

alter table public.school_finance_income_records
  add constraint school_finance_income_reversal_state_check check (
    (reversed_at is null and reversed_by is null and reversal_journal_entry_id is null and reversal_reason is null)
    or
    (reversed_at is not null and reversed_by is not null and reversal_journal_entry_id is not null
      and reversal_reason is not null and char_length(btrim(reversal_reason)) between 3 and 400)
  );

create or replace function public.reverse_school_finance_income(
  p_school_id uuid,
  p_income_id uuid,
  p_period_id uuid,
  p_reversal_date date,
  p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  income_row public.school_finance_income_records%rowtype;
  period_row public.school_financial_periods%rowtype;
  reversal_result jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to reverse income';
  end if;
  if p_reversal_date is null or char_length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;

  select * into income_row from public.school_finance_income_records
    where school_id=p_school_id and id=p_income_id for update;
  if not found then raise exception 'Income receipt not found'; end if;
  if income_row.reversal_journal_entry_id is not null then
    return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
      'status','reversed','reversalJournalEntryId',income_row.reversal_journal_entry_id,
      'alreadyReversed',true);
  end if;

  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and id=p_period_id for update;
  if not found or period_row.status<>'open'
    or p_reversal_date<period_row.period_start or p_reversal_date>period_row.period_end then
    raise exception 'Choose an open financial period covering the reversal date';
  end if;

  reversal_result:=private.reverse_school_finance_journal(
    p_school_id,income_row.journal_entry_id,p_period_id,p_reversal_date,
    'Income '||income_row.income_number||': '||btrim(p_reason)
  );

  update public.school_finance_income_records
    set reversed_at=now(),reversed_by=actor_user_id,
      reversal_journal_entry_id=(reversal_result->>'id')::uuid,
      reversal_reason=btrim(p_reason)
    where school_id=p_school_id and id=p_income_id;

  return jsonb_build_object('id',income_row.id,'incomeNumber',income_row.income_number,
    'status','reversed','reversalJournalEntryId',reversal_result->>'id',
    'alreadyReversed',false);
end;
$function$;

revoke all on function public.reverse_school_finance_income(uuid,uuid,uuid,date,text) from public,anon;
grant execute on function public.reverse_school_finance_income(uuid,uuid,uuid,date,text) to authenticated;
