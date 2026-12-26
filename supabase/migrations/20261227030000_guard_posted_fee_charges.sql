-- A posted charge cannot be silently edited or deleted. Corrections require
-- an accounting adjustment, not a mutation of the original charge.
create or replace function private.guard_posted_student_fee_charge()
returns trigger language plpgsql security definer
set search_path=public,private,pg_temp
as $function$
begin
  if exists(select 1 from public.school_finance_journal_entries j
    where j.school_id=old.school_id and j.source_type='fee_charge'
      and j.source_id=old.id and j.status='posted') then
    if tg_op='DELETE' then raise exception 'Posted fee charges require an accounting adjustment'; end if;
    if new.school_id is distinct from old.school_id or new.id is distinct from old.id
      or new.student_id is distinct from old.student_id
      or new.academic_year_id is distinct from old.academic_year_id
      or new.category_id is distinct from old.category_id
      or new.amount is distinct from old.amount
      or new.currency_code is distinct from old.currency_code then
      raise exception 'Posted fee charges require an accounting adjustment';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$function$;
revoke all on function private.guard_posted_student_fee_charge() from public,anon,authenticated;
create trigger guard_posted_student_fee_charge
  before update or delete on public.student_fee_charges
  for each row execute function private.guard_posted_student_fee_charge();
