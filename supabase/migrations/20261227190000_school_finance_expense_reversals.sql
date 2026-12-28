-- Audited expense voiding: reverse the expense recognition and, when paid,
-- the settlement journal in the open period covering the reversal date.
-- Original journals are retained unchanged for historical reporting.
alter table public.school_finance_expenses
  add column reversed_at timestamptz,
  add column reversed_by uuid references public.users(id) on delete restrict,
  add column reversal_reason text,
  add column reversal_journal_entry_id uuid,
  add column payment_reversal_journal_entry_id uuid,
  add column payment_reversal_cash_effect_confirmed boolean not null default false;

alter table public.school_finance_expenses
  add constraint school_finance_expense_reversal_journal_fk
    foreign key (school_id,reversal_journal_entry_id)
    references public.school_finance_journal_entries(school_id,id) on delete restrict,
  add constraint school_finance_expense_payment_reversal_journal_fk
    foreign key (school_id,payment_reversal_journal_entry_id)
    references public.school_finance_journal_entries(school_id,id) on delete restrict,
  add constraint school_finance_expense_reversal_metadata_check check (
    (reversed_at is null and reversed_by is null and reversal_reason is null
      and reversal_journal_entry_id is null and payment_reversal_journal_entry_id is null
      and payment_reversal_cash_effect_confirmed=false)
    or
    (reversed_at is not null and reversed_by is not null
      and char_length(btrim(coalesce(reversal_reason,''))) between 3 and 400
      and reversal_journal_entry_id is not null
      and ((payment_journal_entry_id is null and payment_reversal_journal_entry_id is null
          and payment_reversal_cash_effect_confirmed=false)
        or (payment_journal_entry_id is not null and payment_reversal_journal_entry_id is not null
          and payment_reversal_cash_effect_confirmed=true)))
  );

create unique index school_finance_expense_one_reversal
  on public.school_finance_expenses(school_id,reversal_journal_entry_id)
  where reversal_journal_entry_id is not null;

create or replace function public.reverse_school_finance_expense(
  p_school_id uuid,
  p_expense_id uuid,
  p_reversal_date date,
  p_reason text,
  p_cash_effect_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype;
  expense_reversal jsonb;
  payment_reversal jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to reverse expenses';
  end if;
  if p_reversal_date is null
    or char_length(btrim(coalesce(p_reason,''))) not between 3 and 400 then
    raise exception 'A valid reversal date and reason are required';
  end if;

  select * into expense_row from public.school_finance_expenses
    where school_id=p_school_id and id=p_expense_id for update;
  if not found then raise exception 'Expense not found'; end if;
  if expense_row.reversed_at is not null then
    return jsonb_build_object(
      'id',expense_row.id,'expenseNumber',expense_row.expense_number,
      'status','void','alreadyReversed',true,
      'reversalJournalEntryId',expense_row.reversal_journal_entry_id,
      'paymentReversalJournalEntryId',expense_row.payment_reversal_journal_entry_id,
      'cashEffectConfirmed',expense_row.payment_reversal_cash_effect_confirmed
    );
  end if;
  if expense_row.status not in ('approved','paid') then
    raise exception 'Only approved or paid expenses can be reversed';
  end if;
  if expense_row.journal_entry_id is null then
    raise exception 'The expense recognition journal is missing; reversal is blocked';
  end if;
  if expense_row.status='paid' and expense_row.payment_journal_entry_id is null then
    raise exception 'The expense payment journal is missing; reversal is blocked';
  end if;
  if expense_row.status='paid' and p_cash_effect_confirmed is distinct from true then
    raise exception 'Confirm that no payment was made for this expense or that the supplier returned the funds before reversing it';
  end if;
  if p_reversal_date < greatest(
    (select j.entry_date from public.school_finance_journal_entries j
      where j.school_id=p_school_id and j.id=expense_row.journal_entry_id),
    (select j.entry_date from public.school_finance_journal_entries j
      where j.school_id=p_school_id and j.id=expense_row.payment_journal_entry_id)
  ) then
    raise exception 'The reversal date cannot precede the original expense or payment journal date';
  end if;

  select * into period_row from public.school_financial_periods
    where school_id=p_school_id and status='open'
      and p_reversal_date between period_start and period_end
    order by period_start desc limit 1 for update;
  if not found then
    raise exception 'An open financial period covering the reversal date is required';
  end if;

  -- Reverse settlement first, then the original expense accrual. Both entries
  -- are posted in the same reversal period and remain separately auditable.
  if expense_row.status='paid' then
    payment_reversal:=private.reverse_school_finance_journal(
      p_school_id,expense_row.payment_journal_entry_id,period_row.id,p_reversal_date,
      'Expense payment reversal '||expense_row.expense_number||': '||btrim(p_reason)
    );
  end if;

  expense_reversal:=private.reverse_school_finance_journal(
    p_school_id,expense_row.journal_entry_id,period_row.id,p_reversal_date,
    'Expense reversal '||expense_row.expense_number||': '||btrim(p_reason)
  );

  update public.school_finance_expenses
    set status='void',
      reversed_at=now(),
      reversed_by=actor_user_id,
      reversal_reason=btrim(p_reason),
      reversal_journal_entry_id=(expense_reversal->>'id')::uuid,
      payment_reversal_journal_entry_id=case
        when payment_reversal is null then null
        else (payment_reversal->>'id')::uuid
      end,
      payment_reversal_cash_effect_confirmed=(expense_row.status='paid'),
      updated_at=now()
    where school_id=p_school_id and id=p_expense_id;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.expense.reversed','school_finance_expense',p_expense_id,
    jsonb_build_object('expense_number',expense_row.expense_number,'reason',btrim(p_reason),
      'reversal_date',p_reversal_date,'previous_status',expense_row.status,
      'cash_effect_confirmed',(expense_row.status='paid'),
      'payment_reversal_journal_entry_id',payment_reversal->>'id'));

  return jsonb_build_object(
    'id',expense_row.id,'expenseNumber',expense_row.expense_number,
    'status','void','alreadyReversed',false,
    'reversalJournalEntryId',expense_reversal->>'id',
    'paymentReversalJournalEntryId',payment_reversal->>'id',
    'cashEffectConfirmed',(expense_row.status='paid')
  );
end;
$function$;

revoke all on function public.reverse_school_finance_expense(uuid,uuid,date,text,boolean) from public,anon;
grant execute on function public.reverse_school_finance_expense(uuid,uuid,date,text,boolean) to authenticated;
