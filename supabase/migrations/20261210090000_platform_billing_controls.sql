-- Audited platform billing controls. No school is subscribed by this migration.
alter table public.school_subscription_addons
  add column provider_cost numeric(14,2) check (provider_cost is null or provider_cost >= 0);
alter table public.school_subscription_addons
  drop constraint school_subscription_addons_price_shape;
alter table public.school_subscription_addons
  add constraint school_subscription_addons_price_shape check (
    (unit_amount is not null and markup_percent is null and provider_cost is null)
    or (unit_amount is not null and markup_percent is not null and provider_cost is not null)
  );

create or replace function public.platform_assign_school_subscription(
  p_school_id uuid,
  p_plan_code text,
  p_billing_period text,
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_trial_ends_at timestamptz,
  p_implementation_fee numeric,
  p_waive_implementation_fee boolean,
  p_waiver_reason text,
  p_reason text,
  p_actor_user_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $function$
declare
  v_student_count integer;
  v_band_code text;
  v_plan_id uuid;
  v_plan_version integer;
  v_amount numeric(14,2);
  v_subscription_id uuid;
  v_old_id uuid;
  v_closed_addons integer := 0;
begin
  if p_school_id is null or p_actor_user_id is null or p_plan_code is null
    or p_billing_period is null or p_status is null or p_implementation_fee is null
    or p_reason is null or p_plan_code not in ('basic','standard','premium')
    or p_billing_period not in ('term','annual')
    or p_status not in ('pending','active','trialing')
    or p_starts_at is null
    or (p_ends_at is not null and p_ends_at <= p_starts_at)
    or (p_status = 'trialing' and (p_trial_ends_at is null or p_trial_ends_at <= now()))
    or (p_status <> 'trialing' and p_trial_ends_at is not null)
    or p_implementation_fee < 150000
    or p_implementation_fee > 250000
    or nullif(btrim(p_reason),'') is null
    or length(p_reason) > 500
  then
    raise exception 'Invalid subscription assignment details';
  end if;
  if not exists (select 1 from public.schools s where s.id = p_school_id and s.status = 'active') then
    raise exception 'An active school is required for subscription assignment';
  end if;

  if coalesce(p_waive_implementation_fee,false) then
    -- Serialize the first-five-school allowance check to prevent concurrent
    -- assignments from granting more than five waivers.
    perform pg_advisory_xact_lock(734921860126);
    if not exists (
      select 1 from public.school_subscriptions prior
      where prior.school_id = p_school_id and prior.implementation_fee_waived = true
    )
      and (
        select count(distinct waived.school_id)
        from public.school_subscriptions waived
        where waived.implementation_fee_waived = true
      ) >= 5
    then
      raise exception 'The first-five-school implementation-fee waiver allowance has been used';
    end if;
  end if;
  select count(*)::integer into v_student_count
  from public.students st
  where st.school_id = p_school_id and st.status = 'active';
  if v_student_count < 1 then
    raise exception 'A school must have at least one active student before subscription assignment';
  end if;
  select b.code into v_band_code
  from public.billing_student_bands b
  where v_student_count >= b.min_students
    and (b.max_students is null or v_student_count <= b.max_students)
  limit 1;
  select p.id, p.version into v_plan_id, v_plan_version
  from public.billing_plans p
  where p.code = p_plan_code and p.is_active = true
    and p.effective_from <= current_date
    and (p.effective_to is null or p.effective_to >= current_date)
  order by p.version desc limit 1;
  if v_plan_id is null then raise exception 'Active plan version not found'; end if;
  select pp.amount into v_amount
  from public.billing_plan_prices pp
  where pp.plan_id = v_plan_id and pp.student_band_code = v_band_code;
  if v_amount is null then raise exception 'This student band requires a custom quote'; end if;

  select ss.id into v_old_id
  from public.school_subscriptions ss
  where ss.school_id = p_school_id and ss.status in ('trialing','active','past_due','suspended')
  for update;
  if v_old_id is not null then
    update public.school_subscriptions
      set status = 'cancelled', cancelled_at = now()
      where id = v_old_id;
    update public.school_subscription_addons
      set status = 'cancelled'
      where subscription_id = v_old_id and status in ('pending','active');
    get diagnostics v_closed_addons = row_count;
    insert into public.school_subscription_events(school_id,subscription_id,actor_user_id,event_type,metadata)
      values (p_school_id,v_old_id,p_actor_user_id,'subscription.replaced',
        jsonb_build_object(
          'reason',p_reason,
          'replacement_plan',p_plan_code,
          'closed_addons',v_closed_addons
        ));
  end if;

  insert into public.school_subscriptions(
    school_id,plan_id,plan_code,plan_version,student_band_code,student_count_snapshot,
    base_amount,billing_period,annual_discount_percent,implementation_fee,
    implementation_fee_waived,implementation_fee_waiver_reason,
    implementation_fee_waived_by,implementation_fee_waived_at,
    status,starts_at,ends_at,trial_ends_at,created_by
  ) values (
    p_school_id,v_plan_id,p_plan_code,v_plan_version,v_band_code,v_student_count,
    v_amount,p_billing_period,case when p_billing_period='annual' then 10 else 0 end,p_implementation_fee,
    coalesce(p_waive_implementation_fee,false),
    case when coalesce(p_waive_implementation_fee,false) then nullif(btrim(p_waiver_reason),'') else null end,
    case when coalesce(p_waive_implementation_fee,false) then p_actor_user_id else null end,
    case when coalesce(p_waive_implementation_fee,false) then now() else null end,
    p_status,p_starts_at,
    case when p_status='trialing' then p_ends_at
      else coalesce(p_ends_at,p_starts_at + case when p_billing_period='annual' then interval '1 year' else interval '4 months' end) end,
    p_trial_ends_at,p_actor_user_id
  ) returning id into v_subscription_id;

  insert into public.school_subscription_events(school_id,subscription_id,actor_user_id,event_type,metadata)
    values (p_school_id,v_subscription_id,p_actor_user_id,'subscription.assigned',
      jsonb_build_object(
        'reason',p_reason,'plan_code',p_plan_code,'plan_version',v_plan_version,
        'student_count',v_student_count,'student_band',v_band_code,
        'billing_period',p_billing_period,'base_amount',v_amount,
        'implementation_fee',p_implementation_fee,
        'implementation_fee_waived',coalesce(p_waive_implementation_fee,false)
      ));
  return v_subscription_id;
end;
$function$;

create or replace function public.platform_set_subscription_addon(
  p_subscription_id uuid,
  p_addon_code text,
  p_quantity integer,
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_provider_cost numeric,
  p_reason text,
  p_actor_user_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $function$
declare
  v_school_id uuid;
  v_plan_id uuid;
  v_pricing_model text;
  v_subscription_period text;
  v_annual_discount numeric(5,2) := 0;
  v_amount numeric(14,2);
  v_markup numeric(5,2);
  v_period text;
  v_available text;
  v_addon_id uuid;
begin
  if p_subscription_id is null or p_actor_user_id is null
    or p_addon_code is null or p_quantity is null or p_quantity < 1 or p_quantity > 100
    or p_status is null or p_status not in ('pending','active')
    or p_starts_at is null or (p_ends_at is not null and p_ends_at <= p_starts_at)
    or nullif(btrim(p_reason),'') is null or length(p_reason) > 500
  then raise exception 'Invalid add-on assignment details'; end if;

  select ss.school_id,ss.plan_id,ss.billing_period into v_school_id,v_plan_id,v_subscription_period
  from public.school_subscriptions ss
  where ss.id=p_subscription_id and ss.status in ('pending','active','trialing')
  for update;
  if v_school_id is null then raise exception 'Current subscription not found'; end if;

  select a.pricing_model,a.fixed_amount,a.markup_percent,pa.availability
    into v_pricing_model,v_amount,v_markup,v_available
  from public.billing_addons a
  join public.billing_plan_addons pa on pa.addon_code=a.code and pa.plan_id=v_plan_id
  where a.code=p_addon_code and a.is_active=true;
  if v_available is null then raise exception 'Add-on is not available for this plan'; end if;
  if v_available='included' then raise exception 'This add-on is already included in the selected plan'; end if;

  if v_pricing_model='provider_cost_plus_markup' then
    if p_provider_cost is null or p_provider_cost <= 0 then raise exception 'Verified provider cost is required'; end if;
    v_amount := round(p_provider_cost * (1 + v_markup / 100), 2);
    v_period := 'usage';
  elsif v_pricing_model='fixed_once' then
    v_period := 'once';
  elsif v_subscription_period='annual' then
    v_period := 'annual';
    v_annual_discount := 10;
  else
    v_period := 'term';
  end if;

  insert into public.school_subscription_addons(
    subscription_id,addon_code,quantity,unit_amount,billing_period,annual_discount_percent,markup_percent,provider_cost,
    status,starts_at,ends_at
  ) values (
    p_subscription_id,p_addon_code,p_quantity,v_amount,
    v_period,v_annual_discount,case when v_pricing_model='provider_cost_plus_markup' then v_markup else null end,
    case when v_pricing_model='provider_cost_plus_markup' then p_provider_cost else null end,
    p_status,p_starts_at,p_ends_at
  ) returning id into v_addon_id;

  insert into public.school_subscription_events(school_id,subscription_id,actor_user_id,event_type,metadata)
  values (v_school_id,p_subscription_id,p_actor_user_id,'subscription.addon_assigned',
    jsonb_build_object('addon_id',v_addon_id,'addon_code',p_addon_code,'quantity',p_quantity,
      'unit_amount',v_amount,'provider_cost',p_provider_cost,'markup_percent',v_markup,
      'status',p_status,'reason',p_reason));
  return v_addon_id;
end;
$function$;

revoke all on function public.platform_assign_school_subscription(uuid,text,text,text,timestamptz,timestamptz,timestamptz,numeric,boolean,text,text,uuid) from public,anon,authenticated;
revoke all on function public.platform_set_subscription_addon(uuid,text,integer,text,timestamptz,timestamptz,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.platform_assign_school_subscription(uuid,text,text,text,timestamptz,timestamptz,timestamptz,numeric,boolean,text,text,uuid) to service_role;
grant execute on function public.platform_set_subscription_addon(uuid,text,integer,text,timestamptz,timestamptz,numeric,text,uuid) to service_role;
