-- Manual journal corrections preserve the original and post an opposite entry.
create or replace function public.reverse_manual_finance_journal(
  p_school_id uuid,p_journal_id uuid,p_period_id uuid,p_entry_date date,p_reason text
) returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  original public.school_finance_journal_entries%rowtype;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  select * into original from public.school_finance_journal_entries
    where school_id=p_school_id and id=p_journal_id for update;
  if not found or original.source_type <> 'manual' or original.status <> 'posted' then
    raise exception 'Only posted manual journals can be reversed here';
  end if;
  return private.reverse_school_finance_journal(p_school_id,p_journal_id,p_period_id,p_entry_date,p_reason);
end;
$function$;
revoke all on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text) from public,anon;
grant execute on function public.reverse_manual_finance_journal(uuid,uuid,uuid,date,text) to authenticated;
