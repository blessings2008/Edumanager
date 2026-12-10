-- Idempotent subscription expiry processor. It records contractual expiry, never payment status.
create or replace function public.platform_expire_due_school_subscriptions()
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  v_subscription public.school_subscriptions%rowtype;
  v_expired_count integer := 0;
begin
  for v_subscription in
    select *
    from public.school_subscriptions
    where (status='trialing' and coalesce(trial_ends_at,ends_at) is not null
      and coalesce(trial_ends_at,ends_at) <= now())
      or (status in ('active','past_due') and ends_at is not null and ends_at <= now())
      or (status='suspended' and (
        (suspended_from_status='trialing' and coalesce(trial_ends_at,ends_at) is not null
          and coalesce(trial_ends_at,ends_at) <= now())
        or (suspended_from_status is distinct from 'trialing' and ends_at is not null and ends_at <= now())
      ))
    order by ends_at asc nulls last
    for update skip locked
  loop
    update public.school_subscriptions
      set status='expired', suspended_from_status=null
      where id=v_subscription.id;

    update public.school_subscription_addons
      set status='expired'
      where subscription_id=v_subscription.id and status in ('pending','active');

    insert into public.school_subscription_events(
      school_id,subscription_id,actor_user_id,event_type,metadata
    ) values (
      v_subscription.school_id,v_subscription.id,null,'subscription.expired',
      jsonb_build_object(
        'reason','Subscription or trial period reached its end date.',
        'previous_status',v_subscription.status,
        'new_status','expired',
        'previous_ends_at',v_subscription.ends_at,
        'trial_ends_at',v_subscription.trial_ends_at,
        'expired_at',now(),
        'source','system_expiry_processor'
      )
    );
    v_expired_count := v_expired_count + 1;
  end loop;
  return v_expired_count;
end;
$function$;

revoke all on function public.platform_expire_due_school_subscriptions() from public,anon,authenticated;
grant execute on function public.platform_expire_due_school_subscriptions() to service_role;

-- Supabase projects with pg_cron installed process expiry daily. The API also exposes
-- an administrator-triggered idempotent run for projects without pg_cron.
do $schedule$
begin
  if exists (select 1 from pg_extension where extname='pg_cron') then
    execute $sql$
      select cron.schedule(
        'edumanager-expire-school-subscriptions',
        '15 0 * * *',
        'select public.platform_expire_due_school_subscriptions();'
      )
    $sql$;
  end if;
end
$schedule$;
