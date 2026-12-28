-- Enforce one accounting currency across all school finance documents.
-- Fee schedules and invoices already use this invariant; expenses, income and
-- bank reconciliation statements must follow the same configured currency.

create or replace function private.guard_school_finance_document_currency()
returns trigger
language plpgsql
security definer
set search_path=public,private,pg_temp
as $function$
declare
  configured_currency char(3);
begin
  select s.currency_code into configured_currency
  from public.schools s
  where s.id=new.school_id;

  if configured_currency is null then
    raise exception 'The configured school currency could not be found';
  end if;

  if new.currency_code is null then
    new.currency_code:=configured_currency;
  end if;

  if new.currency_code is distinct from configured_currency then
    raise exception 'School finance documents must use the configured school currency (%)',configured_currency;
  end if;

  return new;
end;
$function$;

drop trigger if exists school_finance_expenses_currency on public.school_finance_expenses;
create trigger school_finance_expenses_currency
before insert or update of school_id,currency_code on public.school_finance_expenses
for each row execute function private.guard_school_finance_document_currency();

drop trigger if exists school_finance_income_records_currency on public.school_finance_income_records;
create trigger school_finance_income_records_currency
before insert or update of school_id,currency_code on public.school_finance_income_records
for each row execute function private.guard_school_finance_document_currency();

drop trigger if exists school_finance_reconciliations_currency on public.school_finance_reconciliations;
create trigger school_finance_reconciliations_currency
before insert or update of school_id,currency_code on public.school_finance_reconciliations
for each row execute function private.guard_school_finance_document_currency();

revoke all on function private.guard_school_finance_document_currency() from public,anon,authenticated,service_role;
