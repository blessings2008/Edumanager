-- Secure, atomic claim and result recording for TumaSend SMS dispatch.
-- All recipient reads and status changes are permission-checked server RPCs.
create or replace function public.claim_school_notice_sms_recipients(
  p_school_id uuid,
  p_notice_id uuid
)
returns table (
  delivery_id uuid,
  guardian_id uuid,
  phone text,
  notice_title text,
  notice_body text
)
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to send school notices';
  end if;
  if not exists (
    select 1 from public.school_notices n
    where n.id=p_notice_id and n.school_id=p_school_id
      and n.status='published' and n.audience in ('all_school','parents_guardians')
  ) then
    raise exception 'Only published parent-facing notices can be sent';
  end if;

  return query
  with claimed as (
    update public.school_notice_deliveries d
    set status='queued',attempt_count=d.attempt_count+1,
        failure_reason=null,provider_message_id=null,sent_at=null,delivered_at=null
    where d.school_id=p_school_id and d.notice_id=p_notice_id
      and d.channel='sms' and d.status in ('awaiting_provider','failed')
    returning d.id,d.guardian_id
  )
  select c.id,c.guardian_id,g.phone,n.title,n.body
  from claimed c
  join public.guardians g on g.id=c.guardian_id and g.school_id=p_school_id
  join public.school_notices n on n.id=p_notice_id and n.school_id=p_school_id
  where nullif(btrim(g.phone),'') is not null;
end;
$function$;

create or replace function public.record_school_notice_sms_batch(
  p_school_id uuid,
  p_notice_id uuid,
  p_delivery_ids uuid[],
  p_status text,
  p_batch_id text default null,
  p_failure_reason text default null
)
returns integer
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  changed_count integer;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to update school notice delivery';
  end if;
  if p_status is null or p_status not in ('sent','failed') or p_delivery_ids is null
    or cardinality(p_delivery_ids)<1 or cardinality(p_delivery_ids)>1000
    or (p_status='sent' and nullif(btrim(p_batch_id),'') is null) then
    raise exception 'Invalid SMS batch result';
  end if;

  update public.school_notice_deliveries d
  set status=p_status,
      provider_message_id=case when p_status='sent' then left(p_batch_id,160) else null end,
      failure_reason=case when p_status='failed' then left(coalesce(p_failure_reason,'TumaSend rejected the batch'),500) else null end,
      sent_at=case when p_status='sent' then now() else null end,
      delivered_at=null
  where d.school_id=p_school_id and d.notice_id=p_notice_id
    and d.channel='sms' and d.status='queued'
    and d.id=any(p_delivery_ids);

  get diagnostics changed_count=row_count;
  return changed_count;
end;
$function$;

revoke all on function public.claim_school_notice_sms_recipients(uuid,uuid) from public,anon;
revoke all on function public.record_school_notice_sms_batch(uuid,uuid,uuid[],text,text,text) from public,anon;
grant execute on function public.claim_school_notice_sms_recipients(uuid,uuid) to authenticated;
grant execute on function public.record_school_notice_sms_batch(uuid,uuid,uuid[],text,text,text) to authenticated;


-- TumaSend delivery webhooks are verified by the API before this service-role
-- only RPC is called. Recipient numbers are matched against the linked guardian.
create or replace function public.apply_tumasend_sms_delivery_event(
  p_batch_id text,
  p_recipient text,
  p_status text
)
returns integer
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  changed_count integer;
  incoming_digits text;
  incoming_e164 text;
begin
  if nullif(btrim(p_batch_id),'') is null or length(p_batch_id)>160
    or p_status is null or p_status not in ('delivered','failed') then
    raise exception 'Invalid TumaSend delivery event';
  end if;

  incoming_digits := regexp_replace(coalesce(p_recipient,''),'[^0-9]','','g');
  incoming_e164 := case
    when left(incoming_digits,1)='0' and length(incoming_digits)=10 then '+265'||substr(incoming_digits,2)
    when left(incoming_digits,3)='265' and length(incoming_digits)=12 then '+'||incoming_digits
    else null
  end;
  if incoming_e164 is null then return 0; end if;

  update public.school_notice_deliveries d
  set status=p_status,
      sent_at=case when p_status='failed' then null else d.sent_at end,
      delivered_at=case when p_status='delivered' then now() else null end,
      failure_reason=case when p_status='failed' then 'TumaSend reported delivery failure' else null end
  from public.guardians g
  where d.guardian_id=g.id and d.school_id=g.school_id
    and d.channel='sms' and d.provider_message_id=p_batch_id
    and (
      (p_status='delivered' and d.status in ('sent','delivered'))
      or (p_status='failed' and d.status in ('sent','failed'))
    )
    and case
      when left(regexp_replace(coalesce(g.phone,''),'[^0-9]','','g'),1)='0'
        and length(regexp_replace(coalesce(g.phone,''),'[^0-9]','','g'))=10
        then '+265'||substr(regexp_replace(coalesce(g.phone,''),'[^0-9]','','g'),2)
      when left(regexp_replace(coalesce(g.phone,''),'[^0-9]','','g'),3)='265'
        and length(regexp_replace(coalesce(g.phone,''),'[^0-9]','','g'))=12
        then '+'||regexp_replace(coalesce(g.phone,''),'[^0-9]','','g')
      else null
    end=incoming_e164;

  get diagnostics changed_count=row_count;
  return changed_count;
end;
$function$;

revoke all on function public.apply_tumasend_sms_delivery_event(text,text,text) from public,anon,authenticated;
grant execute on function public.apply_tumasend_sms_delivery_event(text,text,text) to service_role;
