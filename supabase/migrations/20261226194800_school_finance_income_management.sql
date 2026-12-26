-- Record non-fee income and post it to the double-entry ledger atomically.
create table public.school_finance_income_records (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  income_number text not null,
  income_source text not null check (income_source in ('grant','donation','rental','investment','other')),
  description text not null check (char_length(btrim(description)) between 3 and 500),
  income_date date not null,
  amount numeric(16,2) not null check (amount>0),
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  income_account_id uuid not null,
  deposit_account_id uuid not null,
  payment_method text not null check (payment_method in ('cash','bank_transfer','airtel_money','mpamba','cheque','other')),
  reference text,
  notes text,
  journal_entry_id uuid not null,
  recorded_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (school_id,id),
  unique (school_id,income_number),
  foreign key (school_id,income_account_id) references public.school_chart_of_accounts(school_id,id) on delete restrict,
  foreign key (school_id,deposit_account_id) references public.school_chart_of_accounts(school_id,id) on delete restrict,
  foreign key (school_id,journal_entry_id) references public.school_finance_journal_entries(school_id,id) on delete restrict
);
create index school_finance_income_date_idx
  on public.school_finance_income_records(school_id,income_date desc,created_at desc);
create index school_finance_income_source_idx
  on public.school_finance_income_records(school_id,income_source,income_date desc);

alter table public.school_finance_income_records enable row level security;
create policy school_finance_income_records_read on public.school_finance_income_records
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_finance_income_records from public,anon,authenticated,service_role;
grant select on public.school_finance_income_records to authenticated;

create or replace function public.record_school_finance_income(
  p_school_id uuid,p_income_source text,p_description text,p_income_date date,p_amount numeric,
  p_currency_code text,p_income_account_id uuid,p_deposit_account_id uuid,p_payment_method text,
  p_reference text default null,p_notes text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; income_id uuid; income_number text;
  period_row public.school_financial_periods%rowtype;
  income_account public.school_chart_of_accounts%rowtype;
  deposit_account public.school_chart_of_accounts%rowtype;
  journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record income';
  end if;
  if p_income_source is null or p_income_source not in ('grant','donation','rental','investment','other')
    or char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_income_date is null or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$'
    or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid income source, description, date, amount, currency and payment method';
  end if;
  select * into income_account from public.school_chart_of_accounts a
    where a.id=p_income_account_id and a.school_id=p_school_id and a.account_type='income'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active income account'; end if;
  select * into deposit_account from public.school_chart_of_accounts a
    where a.id=p_deposit_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and deposit_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and deposit_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and deposit_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_income_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the income date'; end if;

  income_id:=gen_random_uuid();
  income_number:='INC-'||to_char(p_income_date,'YYYYMMDD')||'-'||upper(substr(replace(income_id::text,'-',''),1,8));
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_income_date,'Income received: '||income_number,
    'other',null,'income-record-'||income_id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',deposit_account.id,'description',btrim(p_description),'debit',p_amount,'credit',0),
      jsonb_build_object('accountId',income_account.id,'description',btrim(p_description),'debit',0,'credit',p_amount)
    )
  );
  insert into public.school_finance_income_records(
    id,school_id,income_number,income_source,description,income_date,amount,currency_code,
    income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by
  ) values (
    income_id,p_school_id,income_number,p_income_source,btrim(p_description),p_income_date,p_amount,p_currency_code,
    p_income_account_id,p_deposit_account_id,p_payment_method,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    (journal_result->>'id')::uuid,actor_user_id
  );
  return jsonb_build_object('id',income_id,'incomeNumber',income_number,'status','posted',
    'journalEntryId',journal_result->>'id');
end;
$function$;

revoke all on function public.record_school_finance_income(uuid,text,text,date,numeric,text,uuid,uuid,text,text,text) from public,anon;
grant execute on function public.record_school_finance_income(uuid,text,text,date,numeric,text,uuid,uuid,text,text,text) to authenticated;
