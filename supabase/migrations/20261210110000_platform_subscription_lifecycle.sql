-- Audited school subscription lifecycle operations. This migration changes no existing school subscription.
-- All operations are server-only and append immutable lifecycle events.
create or replace function public.platform_transition_school_subscription(
  p_subscription_id uuid,
  p_action text,
  p_reason text,
  p_actor_user_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $function$
declare
  v_subscription public.school_subscriptions%rowtype;
  v_new_end timestamptz;
  v_event_type text;
begin
  if p_subscription_id is null or p_actor_user_id is null
    or p_action not in ('suspend','resume','cancel','renew')
    or nullif(btrim(p_reason),'') is null
    or length(p_reason) > 500
  then
    raise exception 'Invalid subscription lifecycle request';
  end if;

  select * into v_subscription
  from public.school_subscriptions
  where id = p_subscription_id
  for update;

  if not found then raise exception 'Subscription not found'; end if;

  if p_action = 'suspend' then
    if v_subscription.status not in ('active','trialing','past_due') then
      raise exception 'Only active, trialing or past-due subscriptions can be suspended';
    end if;
    update public.school_subscriptions set status='suspended' where id=p_subscription_id;
    update public.school_subscription_addons
      set status='pending'
      where subscription_id=p_subscription_id and status='active';
    v_event_type := 'subscription.suspended';

  elsif p_action = 'resume' then
    if v_subscription.status <> 'suspended' then
      raise exception 'Only suspended subscriptions can be resumed';
    end if;
    if v_subscription.ends_at is not null and v_subscription.ends_at <= now() then
      raise exception 'An expired subscription must be renewed, not resumed';
    end if;
    update public.school_subscriptions
      set status='active'
      where id=p_subscription_id;
    update public.school_subscription_addons
      set status='active'
      where subscription_id=p_subscription_id and status='pending'
        and starts_at <= now() and (ends_at is null or ends_at > now());
    v_event_type := 'subscription.resumed';

  elsif p_action = 'cancel' then
    if v_subscription.status not in ('pending','trialing','active','past_due','suspended') then
      raise exception 'This subscription cannot be cancelled from its current status';
    end if;
    update public.school_subscriptions
      set status='cancelled', cancelled_at=now()
      where id=p_subscription_id;
    update public.school_subscription_addons
      set status='cancelled'
      where subscription_id=p_subscription_id and status in ('pending','active');
    v_event_type := 'subscription.cancelled';

  else
    if v_subscription.status not in ('active','past_due','expired') then
      raise exception 'Only active, past-due or expired subscriptions can be renewed';
    end if;
    if v_subscription.status='active'
      and v_subscription.ends_at is not null
      and v_subscription.ends_at > now()
    then
      raise exception 'The current subscription period has not ended';
    end if;
    v_new_end := greatest(coalesce(v_subscription.ends_at, now()), now())
      + case when v_subscription.billing_period='annual' then interval '1 year' else interval '4 months' end;
    update public.school_subscriptions
      set status='active', starts_at=coalesce(ends_at,now()), ends_at=v_new_end,
          trial_ends_at=null, cancelled_at=null
      where id=p_subscription_id;
    v_event_type := 'subscription.renewed';
  end if;

  insert into public.school_subscription_events(
    school_id,subscription_id,actor_user_id,event_type,metadata
  ) values (
    v_subscription.school_id,p_subscription_id,p_actor_user_id,v_event_type,
    jsonb_build_object(
      'action',p_action,
      'reason',btrim(p_reason),
      'previous_status',v_subscription.status,
      'new_status',case when p_action in ('suspend') then 'suspended'
        when p_action in ('resume','renew') then 'active'
        when p_action='cancel' then 'cancelled' end,
      'previous_ends_at',v_subscription.ends_at,
      'new_ends_at',case when p_action='renew' then v_new_end else v_subscription.ends_at end,
      'billing_period',v_subscription.billing_period
    )
  );
  return p_subscription_id;
end;
$function$;

revoke all on function public.platform_transition_school_subscription(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.platform_transition_school_subscription(uuid,text,text,uuid) to service_role;
