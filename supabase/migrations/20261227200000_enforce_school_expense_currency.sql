-- Expense postings use the school's single accounting currency.
-- Foreign-currency expenses require a future exchange-rate and multi-currency ledger.
create or replace function private.guard_school_expense_currency()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
declare
  school_currency text;
begin
  select s.currency_code::text into school_currency
  from public.schools s
  where s.id=new.school_id;
  if not found then
    raise exception 'The school accounting currency is unavailable';
  end if;
  if upper(btrim(new.currency_code))<>upper(btrim(school_currency)) then
    raise exception 'Expense currency must match the school accounting currency (%)',school_currency;
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_school_expense_currency() from public,anon,authenticated;

drop trigger if exists guard_school_finance_expense_currency on public.school_finance_expenses;
create trigger guard_school_finance_expense_currency
before insert or update of school_id,currency_code
on public.school_finance_expenses
for each row execute function private.guard_school_expense_currency();
