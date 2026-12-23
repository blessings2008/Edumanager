-- Parent-facing SMS delivery queue for published school notices.
-- This migration records eligible recipients; it does not claim to send messages.
create table public.school_notice_deliveries (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  notice_id uuid not null,
  guardian_id uuid not null references public.guardians(id) on delete restrict,
  channel text not null check (channel in ('sms','email','whatsapp')),
  status text not null default 'awaiting_provider'
    check (status in ('awaiting_provider','queued','sent','delivered','failed','cancelled')),
  provider_message_id text,
  failure_reason text,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  constraint school_notice_deliveries_notice_school_fk
    foreign key (notice_id,school_id)
    references public.school_notices(id,school_id) on delete cascade,
  constraint school_notice_deliveries_guardian_channel_unique
    unique (notice_id,guardian_id,channel),
  constraint school_notice_deliveries_sent_state
    check ((status in ('sent','delivered') and sent_at is not null)
      or (status not in ('sent','delivered') and sent_at is null)),
  constraint school_notice_deliveries_delivered_state
    check ((status='delivered' and delivered_at is not null)
      or (status<>'delivered' and delivered_at is null))
);

create index school_notice_deliveries_school_status_created_idx
  on public.school_notice_deliveries(school_id,status,created_at desc);
create index school_notice_deliveries_notice_idx
  on public.school_notice_deliveries(notice_id,created_at desc);

alter table public.school_notice_deliveries enable row level security;
revoke all on public.school_notice_deliveries from public,anon,authenticated,service_role;

create trigger school_notice_deliveries_set_updated_at
  before update on public.school_notice_deliveries
  for each row execute function public.set_updated_at();

create or replace function private.queue_school_notice_sms()
returns trigger
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
begin
  if new.status='published' and new.audience in ('all_school','parents_guardians') then
    -- Snapshot each opted-in guardian once per notice. A guardian linked to
    -- siblings receives one SMS, not one duplicate per student.
    insert into public.school_notice_deliveries(
      school_id,notice_id,guardian_id,channel,status
    )
    select new.school_id,new.id,sg.guardian_id,'sms','awaiting_provider'
    from public.student_guardians sg
    join public.guardians g
      on g.id=sg.guardian_id and g.school_id=sg.school_id
    join public.students st
      on st.id=sg.student_id and st.school_id=sg.school_id and st.status='active'
    where sg.school_id=new.school_id
      and sg.can_receive_sms is true
      and nullif(btrim(g.phone),'') is not null
    group by sg.guardian_id
    on conflict (notice_id,guardian_id,channel) do nothing;
  end if;

  if new.status in ('draft','archived') or new.audience not in ('all_school','parents_guardians') then
    update public.school_notice_deliveries
    set status='cancelled',failure_reason=null
    where notice_id=new.id and school_id=new.school_id
      and status in ('awaiting_provider','queued');
  end if;

  return new;
end;
$function$;

revoke all on function private.queue_school_notice_sms() from public,anon,authenticated,service_role;

create trigger school_notices_queue_parent_sms
  after insert or update of status,audience on public.school_notices
  for each row execute function private.queue_school_notice_sms();

create or replace function public.get_school_notice_delivery_summary(
  p_school_id uuid,
  p_notice_id uuid default null
)
returns table (
  eligible_recipients bigint,
  awaiting_provider bigint,
  queued bigint,
  sent bigint,
  delivered bigint,
  failed bigint,
  cancelled bigint
)
language plpgsql
stable
security definer
set search_path = public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:read') then
    raise exception 'You do not have permission to view school notice delivery status';
  end if;

  return query
  select
    count(*)::bigint,
    count(*) filter (where d.status='awaiting_provider')::bigint,
    count(*) filter (where d.status='queued')::bigint,
    count(*) filter (where d.status='sent')::bigint,
    count(*) filter (where d.status='delivered')::bigint,
    count(*) filter (where d.status='failed')::bigint,
    count(*) filter (where d.status='cancelled')::bigint
  from public.school_notice_deliveries d
  where d.school_id=p_school_id and d.channel='sms'
    and (p_notice_id is null or d.notice_id=p_notice_id);
end;
$function$;

revoke all on function public.get_school_notice_delivery_summary(uuid,uuid) from public,anon;
grant execute on function public.get_school_notice_delivery_summary(uuid,uuid) to authenticated;
