-- Support concurrent active price tiers for the agreed student brackets and billing cycles.
-- The original one-active-version-per-plan index prevented the 18-version catalogue from being active at once.
drop index if exists private.platform_subscription_one_active_plan_version;
create unique index platform_subscription_one_active_price_tier
  on private.platform_subscription_plan_versions(
    plan_id, billing_interval, coalesce(limits->>'maxStudents','__none__')
  ) where status='active';

create or replace function public.platform_admin_activate_subscription_plan_version(
  p_actor_auth_user_id uuid,
  p_request_id uuid,
  p_plan_version_id uuid,
  p_effective_from timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  ignored_app_user_id uuid;
  prior_actor uuid;
  prior_action text;
  prior_result jsonb;
  target private.platform_subscription_plan_versions%rowtype;
  response_payload jsonb;
begin
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  if p_request_id is null or p_plan_version_id is null or p_effective_from is null then
    raise exception 'A request identifier, plan version and effective date are required';
  end if;
  insert into private.platform_subscription_admin_requests(request_id,actor_auth_user_id,action)
  values(p_request_id,p_actor_auth_user_id,'plan.version.activate')
  on conflict(request_id) do nothing;
  if not found then
    select actor_auth_user_id,action,result into prior_actor,prior_action,prior_result
    from private.platform_subscription_admin_requests where request_id=p_request_id;
    if prior_actor<>p_actor_auth_user_id or prior_action<>'plan.version.activate' then
      raise exception 'Request identifier has already been used for another operation';
    end if;
    if prior_result is not null then return prior_result; end if;
    raise exception 'The original request is still being processed';
  end if;

  select * into target from private.platform_subscription_plan_versions
    where id=p_plan_version_id for update;
  if target.id is null or target.status<>'draft' or target.amount is null then
    raise exception 'Only a draft plan version with an explicitly configured price can be activated';
  end if;

  update private.platform_subscription_plan_versions
    set status='retired'
    where plan_id=target.plan_id and status='active'
      and billing_interval=target.billing_interval
      and coalesce(limits->>'maxStudents','__none__')=coalesce(target.limits->>'maxStudents','__none__');
  update private.platform_subscription_plan_versions
    set status='active',effective_from=p_effective_from
    where id=target.id;
  update private.platform_subscription_plans set status='active' where id=target.plan_id;

  response_payload := jsonb_build_object(
    'id',target.id,'planId',target.plan_id,'version',target.version,
    'currency',target.currency,'amount',target.amount,
    'billingInterval',target.billing_interval,'status','active',
    'effectiveFrom',p_effective_from
  );
  update private.platform_subscription_admin_requests set result=response_payload where request_id=p_request_id;
  insert into private.platform_subscription_events(
    action,actor_auth_user_id,reason,after_state,request_id
  ) values (
    'platform.plan.version.activated',p_actor_auth_user_id,
    'Plan price tier and terms explicitly activated',response_payload,p_request_id
  );
  return response_payload;
end;
$fn$;

-- Seed only the agreed platform catalogue; this does not create schools, subscriptions or payments.
do $seed$
declare
  plan_row record;
  tier_row record;
  target_plan_id uuid;
  target_entitlements jsonb;
  existing_version_id uuid;
  next_version integer;
begin
  for plan_row in
    select * from (values
      ('basic','Basic','Core school management for schools with up to 1,000 students.'),
      ('standard','Standard','Expanded school management including finance and parent communications.'),
      ('premium','Premium','Full EduManager feature set for schools with up to 1,000 students.')
    ) as p(code,display_name,description)
  loop
    insert into private.platform_subscription_plans(code,display_name,description,status)
      values(plan_row.code,plan_row.display_name,plan_row.description,'active')
      on conflict(code) do update set
        display_name=excluded.display_name,description=excluded.description,status='active'
      returning id into target_plan_id;

    target_entitlements := case plan_row.code
      when 'basic' then '{"students":true,"academics":true,"attendance":true}'::jsonb
      when 'standard' then '{"students":true,"academics":true,"attendance":true,"finance":true,"communications":true,"parent_portal":true}'::jsonb
      else '{"students":true,"academics":true,"attendance":true,"finance":true,"communications":true,"parent_portal":true,"mobile_money":true,"multi_campus":true,"priority_support":true}'::jsonb
    end;

    for tier_row in
      select * from (values
        ('termly',200,150000::numeric),('termly',500,280000::numeric),('termly',1000,450000::numeric),
        ('annual',200,405000::numeric),('annual',500,756000::numeric),('annual',1000,1215000::numeric)
      ) as t(billing_interval,max_students,basic_amount)
    loop
      -- Plan-specific amounts follow the approved termly catalogue; annual prices are 3 terms less 10%.
      declare target_amount numeric;
      begin
        target_amount := case plan_row.code
          when 'basic' then tier_row.basic_amount
          when 'standard' then case tier_row.max_students
            when 200 then case tier_row.billing_interval when 'termly' then 220000 else 594000 end
            when 500 then case tier_row.billing_interval when 'termly' then 400000 else 1080000 end
            else case tier_row.billing_interval when 'termly' then 650000 else 1755000 end end
          else case tier_row.max_students
            when 200 then case tier_row.billing_interval when 'termly' then 300000 else 810000 end
            when 500 then case tier_row.billing_interval when 'termly' then 550000 else 1485000 end
            else case tier_row.billing_interval when 'termly' then 900000 else 2430000 end end
        end;

        select id into existing_version_id
        from private.platform_subscription_plan_versions
        where plan_id=target_plan_id and currency='MWK'
          and billing_interval=tier_row.billing_interval and amount=target_amount
          and entitlements=target_entitlements
          and limits=jsonb_build_object('maxStudents',tier_row.max_students)
        order by version desc limit 1;

        update private.platform_subscription_plan_versions
          set status='retired'
          where plan_id=target_plan_id and status='active'
            and billing_interval=tier_row.billing_interval
            and coalesce(limits->>'maxStudents','__none__')=tier_row.max_students::text;

        if existing_version_id is not null then
          update private.platform_subscription_plan_versions
            set status='active',effective_from=coalesce(effective_from,now())
            where id=existing_version_id;
        else
          select coalesce(max(version),0)+1 into next_version
            from private.platform_subscription_plan_versions where plan_id=target_plan_id;
          insert into private.platform_subscription_plan_versions(
            plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
          ) values (
            target_plan_id,next_version,'MWK',target_amount,tier_row.billing_interval,
            target_entitlements,jsonb_build_object('maxStudents',tier_row.max_students),
            'active',now()
          );
        end if;
        existing_version_id := null;
      end;
    end loop;
  end loop;
end;
$seed$;
