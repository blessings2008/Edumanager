-- Global platform administrators are separate from school memberships and roles.
-- No administrator is seeded here: access must be explicitly provisioned after identity verification.

create table public.platform_administrators (
  user_id uuid primary key references public.users(id) on delete restrict,
  status text not null default 'active' check (status in ('active','revoked')),
  granted_by uuid references public.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_by uuid references public.users(id) on delete set null,
  revoked_at timestamptz,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  constraint platform_administrators_revocation_shape check (
    (status = 'active' and revoked_by is null and revoked_at is null)
    or (status = 'revoked' and revoked_at is not null)
  )
);

create index platform_administrators_active_idx
  on public.platform_administrators(user_id)
  where status = 'active';

create table public.platform_administrator_events (
  id uuid primary key default gen_random_uuid(),
  subject_user_id uuid not null references public.users(id) on delete restrict,
  actor_user_id uuid references public.users(id) on delete set null,
  event_type text not null check (event_type in ('granted','revoked')),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  created_at timestamptz not null default now()
);

create index platform_administrator_events_subject_idx
  on public.platform_administrator_events(subject_user_id, created_at desc);

alter table public.platform_administrators enable row level security;
alter table public.platform_administrator_events enable row level security;

revoke all on table public.platform_administrators, public.platform_administrator_events
  from public, anon, authenticated, service_role;

grant select, insert, update on table public.platform_administrators to service_role;
grant select, insert on table public.platform_administrator_events to service_role;

create or replace function public.prevent_platform_administrator_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'Platform administrator audit events are immutable';
end;
$function$;

revoke all on function public.prevent_platform_administrator_event_mutation()
  from public, anon, authenticated, service_role;

create trigger platform_administrator_events_immutable
before update or delete on public.platform_administrator_events
for each row execute function public.prevent_platform_administrator_event_mutation();

comment on table public.platform_administrators is
  'Global Tambala platform administrators. Independent of all school memberships and roles; server-only access.';
comment on table public.platform_administrator_events is
  'Append-only audit history for platform administrator grants and revocations.';

create or replace function public.log_platform_administrator_change()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if TG_OP = 'INSERT' then
    insert into public.platform_administrator_events(subject_user_id, actor_user_id, event_type, reason)
    values (NEW.user_id, NEW.granted_by, 'granted', NEW.reason);
  elsif OLD.status is distinct from NEW.status then
    insert into public.platform_administrator_events(subject_user_id, actor_user_id, event_type, reason)
    values (
      NEW.user_id,
      case when NEW.status = 'revoked' then NEW.revoked_by else NEW.granted_by end,
      case when NEW.status = 'revoked' then 'revoked' else 'granted' end,
      NEW.reason
    );
  end if;
  return NEW;
end;
$function$;

revoke all on function public.log_platform_administrator_change()
  from public, anon, authenticated, service_role;

create trigger platform_administrators_audit
after insert or update of status on public.platform_administrators
for each row execute function public.log_platform_administrator_change();
