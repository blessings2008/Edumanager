-- Audited school subscription lifecycle operations. This migration changes no existing school subscription.
-- All operations are server-only and append immutable lifecycle events.
alter table public.school_subscriptions
  add column suspended_from_status text
  check (suspended_from_status is null or suspended_from_status in ('active','trialing','past_due'));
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
  v_restore_status text;
begin
  if p_subscription_id is null or p_actor_user_id is null or p_action is null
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
    update public.school_subscriptions
      set suspended_from_status=v_subscription.status, status='suspended'
      where id=p_subscription_id;
    v_event_type := 'subscription.suspended';

  elsif p_action = 'resume' then
    if v_subscription.status <> 'suspended' then
      raise exception 'Only suspended subscriptions can be resumed';
    end if;
    v_restore_status := coalesce(v_subscription.suspended_from_status,'active');
    if (v_subscription.ends_at is not null and v_subscription.ends_at <= now())
      or (v_restore_status='trialing' and v_subscription.trial_ends_at is not null and v_subscription.trial_ends_at <= now()) then
      raise exception 'An expired subscription must be renewed or reassigned, not resumed';
    end if;
    update public.school_subscriptions
      set status=v_restore_status, suspended_from_status=null
      where id=p_subscription_id;
    v_event_type := 'subscription.resumed';

  elsif p_action = 'cancel' then
    if v_subscription.status not in ('pending','trialing','active','past_due','suspended') then
      raise exception 'This subscription cannot be cancelled from its current status';
    end if;
    update public.school_subscriptions
      set status='cancelled', cancelled_at=now(), suspended_from_status=null
      where id=p_subscription_id;
    update public.school_subscription_addons
      set status='cancelled'
      where subscription_id=p_subscription_id and status in ('pending','active');
    v_event_type := 'subscription.cancelled';

  else
    if v_subscription.status not in ('active','past_due','expired','suspended') then
      raise exception 'Only active, past-due, expired or period-ended suspended subscriptions can be renewed';
    end if;
    if v_subscription.status='suspended' and (
      (v_subscription.suspended_from_status='trialing'
        and (v_subscription.trial_ends_at is null or v_subscription.trial_ends_at > now()))
      or (v_subscription.suspended_from_status is distinct from 'trialing'
        and (v_subscription.ends_at is null or v_subscription.ends_at > now()))
    ) then
      raise exception 'A suspended subscription can only be renewed after its paid or trial period ends';
    end if;
    if v_subscription.status='active'
      and v_subscription.ends_at is not null
      and v_subscription.ends_at > now()
    then
      raise exception 'The current subscription period has not ended';
    end if;
    if exists (
      select 1 from public.school_subscriptions other
      where other.school_id=v_subscription.school_id and other.id<>p_subscription_id
        and other.status in ('pending','trialing','active','past_due','suspended')
    ) then raise exception 'Another current subscription already exists for this school'; end if;
    v_new_end := greatest(coalesce(v_subscription.ends_at, now()), now())
      + case when v_subscription.billing_period='annual' then interval '1 year' else interval '4 months' end;
    update public.school_subscriptions
      set status='active', starts_at=least(coalesce(ends_at,now()),now()), ends_at=v_new_end,
          trial_ends_at=null, cancelled_at=null, suspended_from_status=null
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
        when p_action='resume' then coalesce(v_subscription.suspended_from_status,'active')
        when p_action='renew' then 'active'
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
