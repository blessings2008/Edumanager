-- Allow finance teams to close abandoned reconciliation sessions without
-- modifying statement lines or posted ledger entries.
create or replace function public.cancel_school_finance_reconciliation(
  p_school_id uuid,p_reconciliation_id uuid,p_reason text
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  reconciliation_row public.school_finance_reconciliations%rowtype;
  reason_text text:=nullif(btrim(p_reason),'');
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission required';
  end if;
  if reason_text is null or length(reason_text) not between 3 and 400 then
    raise exception 'Provide a cancellation reason between 3 and 400 characters';
  end if;

  select * into reconciliation_row
  from public.school_finance_reconciliations r
  where r.school_id=p_school_id and r.id=p_reconciliation_id
  for update;
  if not found then raise exception 'Reconciliation not found in this school'; end if;
  if reconciliation_row.status='cancelled' then
    return jsonb_build_object('id',p_reconciliation_id,'status','cancelled','alreadyCancelled',true);
  end if;
  if reconciliation_row.status<>'in_progress' then
    raise exception 'Only an in-progress reconciliation can be cancelled';
  end if;

  update public.school_finance_reconciliations
    set status='cancelled',updated_at=now()
    where school_id=p_school_id and id=p_reconciliation_id;

  insert into public.school_finance_reconciliation_events(
    school_id,reconciliation_id,actor_user_id,event_type,reason,details
  ) values (
    p_school_id,p_reconciliation_id,actor_user_id,'cancelled',reason_text,
    jsonb_build_object('statementStart',reconciliation_row.statement_start,
      'statementEnd',reconciliation_row.statement_end,
      'statementLineCount',(select count(*) from public.school_finance_reconciliation_lines
        where school_id=p_school_id and reconciliation_id=p_reconciliation_id))
  );

  return jsonb_build_object('id',p_reconciliation_id,'status','cancelled','alreadyCancelled',false);
end;
$function$;

revoke all on function public.cancel_school_finance_reconciliation(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.cancel_school_finance_reconciliation(uuid,uuid,text) to authenticated;
