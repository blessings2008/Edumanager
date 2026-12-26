-- School-scoped supplier and expense management with approval and ledger posting.
create table public.school_finance_suppliers (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  supplier_name text not null check (char_length(btrim(supplier_name)) between 2 and 160),
  contact_name text,
  email text,
  phone text,
  tax_reference text,
  notes text,
  status text not null default 'active' check (status in ('active','inactive')),
  created_by uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id,id)
);
create index school_finance_suppliers_name_idx
  on public.school_finance_suppliers(school_id,lower(supplier_name));

create table public.school_finance_expenses (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  expense_number text not null,
  supplier_id uuid,
  description text not null check (char_length(btrim(description)) between 3 and 500),
  expense_date date not null,
  due_date date,
  amount numeric(16,2) not null check (amount > 0),
  currency_code text not null default 'MWK' check (currency_code ~ '^[A-Z]{3}$'),
  expense_account_id uuid not null,
  status text not null default 'pending_approval'
    check (status in ('pending_approval','approved','rejected','paid','void')),
  reference text,
  notes text,
  rejection_reason text,
  journal_entry_id uuid,
  payment_journal_entry_id uuid,
  payment_account_id uuid,
  payment_method text,
  payment_reference text,
  paid_at timestamptz,
  requested_by uuid references public.users(id) on delete restrict,
  reviewed_by uuid references public.users(id) on delete restrict,
  reviewed_at timestamptz,
  paid_by uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id,id),
  unique (school_id,expense_number),
  foreign key (school_id,supplier_id) references public.school_finance_suppliers(school_id,id) on delete restrict,
  foreign key (school_id,expense_account_id) references public.school_chart_of_accounts(school_id,id) on delete restrict,
  foreign key (school_id,journal_entry_id) references public.school_finance_journal_entries(school_id,id) on delete restrict,
  foreign key (school_id,payment_journal_entry_id) references public.school_finance_journal_entries(school_id,id) on delete restrict,
  foreign key (school_id,payment_account_id) references public.school_chart_of_accounts(school_id,id) on delete restrict,
  check (due_date is null or due_date >= expense_date)
);
create index school_finance_expenses_register_idx
  on public.school_finance_expenses(school_id,expense_date desc,created_at desc);
create index school_finance_expenses_status_idx
  on public.school_finance_expenses(school_id,status,expense_date desc);

alter table public.school_finance_suppliers enable row level security;
alter table public.school_finance_expenses enable row level security;
create policy school_finance_suppliers_read on public.school_finance_suppliers
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy school_finance_expenses_read on public.school_finance_expenses
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
revoke all on public.school_finance_suppliers,public.school_finance_expenses from public,anon,authenticated,service_role;
grant select on public.school_finance_suppliers,public.school_finance_expenses to authenticated;

create or replace function public.create_school_finance_supplier(
  p_school_id uuid,p_supplier_name text,p_contact_name text default null,
  p_email text default null,p_phone text default null,p_tax_reference text default null,p_notes text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; result_row public.school_finance_suppliers%rowtype;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to manage suppliers';
  end if;
  if char_length(btrim(coalesce(p_supplier_name,''))) not between 2 and 160 then
    raise exception 'Supplier name must be between 2 and 160 characters';
  end if;
  insert into public.school_finance_suppliers(
    school_id,supplier_name,contact_name,email,phone,tax_reference,notes,created_by
  ) values (
    p_school_id,btrim(p_supplier_name),nullif(btrim(p_contact_name),''),nullif(btrim(p_email),''),
    nullif(btrim(p_phone),''),nullif(btrim(p_tax_reference),''),nullif(btrim(p_notes),''),actor_user_id
  ) returning * into result_row;
  return jsonb_build_object('id',result_row.id,'supplierName',result_row.supplier_name,'status',result_row.status);
end;
$function$;

create or replace function public.create_school_finance_expense(
  p_school_id uuid,p_supplier_id uuid,p_description text,p_expense_date date,p_due_date date,
  p_amount numeric,p_currency_code text,p_expense_account_id uuid,p_reference text default null,p_notes text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; account_row public.school_chart_of_accounts%rowtype;
  supplier_row public.school_finance_suppliers%rowtype; expense_id uuid; expense_number text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expenses';
  end if;
  if char_length(btrim(coalesce(p_description,''))) not between 3 and 500
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(p_currency_code,'') !~ '^[A-Z]{3}$' then
    raise exception 'Provide a valid expense description, date, amount and currency';
  end if;
  select * into account_row from public.school_chart_of_accounts a
    where a.id=p_expense_account_id and a.school_id=p_school_id and a.account_type='expense'
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active expense account'; end if;
  if p_supplier_id is not null then
    select * into supplier_row from public.school_finance_suppliers s
      where s.id=p_supplier_id and s.school_id=p_school_id and s.status='active';
    if not found then raise exception 'The selected supplier is unavailable'; end if;
  end if;
  perform 1 from public.schools s where s.id=p_school_id for update;
  expense_id:=gen_random_uuid();
  expense_number:='EXP-'||to_char(p_expense_date,'YYYYMMDD')||'-'||upper(substr(replace(expense_id::text,'-',''),1,8));
  insert into public.school_finance_expenses(
    id,school_id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,
    expense_account_id,reference,notes,requested_by
  ) values (
    expense_id,p_school_id,expense_number,p_supplier_id,btrim(p_description),p_expense_date,p_due_date,
    p_amount,p_currency_code,p_expense_account_id,nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),actor_user_id
  );
  return jsonb_build_object('id',expense_id,'expenseNumber',expense_number,'status','pending_approval');
end;
$function$;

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
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review expenses';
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
  journal_result:=public.post_school_finance_journal(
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

create or replace function public.pay_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_payment_account_id uuid,p_payment_method text,
  p_paid_at date,p_payment_reference text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; payment_account public.school_chart_of_accounts%rowtype;
  journal_result jsonb;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record expense payments';
  end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'approved' then
    raise exception 'Only approved expenses can be paid';
  end if;
  if p_paid_at is null or p_payment_method is null or p_payment_method not in ('cash','bank_transfer','airtel_money','mpamba','cheque','other') then
    raise exception 'Provide a valid payment date and method';
  end if;
  select * into payment_account from public.school_chart_of_accounts a
    where a.id=p_payment_account_id and a.school_id=p_school_id and a.account_type='asset'
      and a.system_key in ('cash_on_hand','bank_accounts','mobile_money_clearing')
      and a.is_active and a.allow_posting;
  if not found then raise exception 'Choose an active cash, bank or mobile-money account'; end if;
  if (p_payment_method='cash' and payment_account.system_key<>'cash_on_hand')
    or (p_payment_method in ('bank_transfer','cheque') and payment_account.system_key<>'bank_accounts')
    or (p_payment_method in ('airtel_money','mpamba') and payment_account.system_key<>'mobile_money_clearing') then
    raise exception 'The selected payment method does not match the cash, bank or mobile-money account';
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and p_paid_at between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the payment date'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
    p_school_id,period_row.id,p_paid_at,'Payment of expense '||expense_row.expense_number,
    'other',null,'expense-payment-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',payable_account_id,'description','Settle payable · '||expense_row.expense_number,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payment_account.id,'description',expense_row.description,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_expenses set status='paid',payment_journal_entry_id=(journal_result->>'id')::uuid,
    payment_account_id=p_payment_account_id,payment_method=p_payment_method,
    payment_reference=nullif(btrim(p_payment_reference),''),paid_at=p_paid_at,paid_by=actor_user_id,updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','paid','paymentJournalEntryId',journal_result->>'id');
end;
$function$;

revoke all on function public.create_school_finance_supplier(uuid,text,text,text,text,text,text) from public,anon;
revoke all on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text) from public,anon;
revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
revoke all on function public.pay_school_finance_expense(uuid,uuid,uuid,text,date,text) from public,anon;
grant execute on function public.create_school_finance_supplier(uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.create_school_finance_expense(uuid,uuid,text,date,date,numeric,text,uuid,text,text) to authenticated;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;
grant execute on function public.pay_school_finance_expense(uuid,uuid,uuid,text,date,text) to authenticated;
