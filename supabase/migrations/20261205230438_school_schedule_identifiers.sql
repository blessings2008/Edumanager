-- School schedules and their lesson slots have human-readable, immutable IDs.
create table public.school_schedule_counters (
  school_id uuid primary key references public.schools(id) on delete cascade,
  last_value bigint not null default 0 check (last_value >= 0)
);

create table public.school_schedule_entry_counters (
  school_id uuid primary key references public.schools(id) on delete cascade,
  last_value bigint not null default 0 check (last_value >= 0)
);

create table public.school_schedules (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  academic_year_id uuid not null,
  schedule_number text not null unique,
  name text not null,
  schedule_type text not null default 'class_timetable'
    check (schedule_type in ('class_timetable','examination','activities','other')),
  status text not null default 'draft'
    check (status in ('draft','published','archived')),
  effective_from date,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_schedules_school_id_unique unique (school_id,id),
  constraint school_schedules_year_same_school_fk
    foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint school_schedules_name_nonblank check (length(btrim(name)) > 0),
  constraint school_schedules_date_order check (effective_from is null or effective_to is null or effective_to >= effective_from)
);

create table public.schedule_entries (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  schedule_id uuid not null,
  entry_number text not null unique,
  class_id uuid not null,
  day_of_week smallint not null check (day_of_week between 1 and 7),
  start_time time not null,
  end_time time not null,
  subject text not null,
  teacher_name text,
  room text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint schedule_entries_schedule_same_school_fk
    foreign key (school_id,schedule_id)
    references public.school_schedules(school_id,id) on delete cascade,
  constraint schedule_entries_class_same_school_fk
    foreign key (school_id,class_id)
    references public.school_classes(school_id,id) on delete restrict,
  constraint schedule_entries_time_order check (end_time > start_time),
  constraint schedule_entries_subject_nonblank check (length(btrim(subject)) > 0),
  constraint schedule_entries_slot_unique unique (schedule_id,class_id,day_of_week,start_time)
);

create or replace function public.assign_school_schedule_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  school_code text;
  next_number bigint;
begin
  select school_number into school_code
  from public.schools where id = new.school_id;
  if school_code is null then raise exception 'A registered school number is required to create a schedule'; end if;

  insert into public.school_schedule_counters(school_id,last_value)
  values(new.school_id,1)
  on conflict(school_id) do update
    set last_value = public.school_schedule_counters.last_value + 1
  returning last_value into next_number;

  new.schedule_number := 'SCH-' || school_code || '-' || lpad(next_number::text,6,'0');
  return new;
end;
$$;
revoke all on function public.assign_school_schedule_number() from public, anon, authenticated, service_role;

create trigger school_schedules_assign_number
before insert on public.school_schedules
for each row execute function public.assign_school_schedule_number();

create or replace function public.assign_schedule_entry_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  school_code text;
  next_number bigint;
begin
  select school_number into school_code
  from public.schools where id = new.school_id;
  if school_code is null then raise exception 'A registered school number is required to create a schedule entry'; end if;

  insert into public.school_schedule_entry_counters(school_id,last_value)
  values(new.school_id,1)
  on conflict(school_id) do update
    set last_value = public.school_schedule_entry_counters.last_value + 1
  returning last_value into next_number;

  new.entry_number := 'PER-' || school_code || '-' || lpad(next_number::text,6,'0');
  return new;
end;
$$;
revoke all on function public.assign_schedule_entry_number() from public, anon, authenticated, service_role;

create trigger schedule_entries_assign_number
before insert on public.schedule_entries
for each row execute function public.assign_schedule_entry_number();

create or replace function public.prevent_schedule_identifier_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'school_schedules' and new.schedule_number is distinct from old.schedule_number then
    raise exception 'A permanent schedule number cannot be changed';
  end if;
  if tg_table_name = 'schedule_entries' and new.entry_number is distinct from old.entry_number then
    raise exception 'A permanent schedule entry number cannot be changed';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_schedule_identifier_change() from public, anon, authenticated, service_role;

create trigger school_schedules_prevent_number_change
before update of schedule_number on public.school_schedules
for each row execute function public.prevent_schedule_identifier_change();

create trigger schedule_entries_prevent_number_change
before update of entry_number on public.schedule_entries
for each row execute function public.prevent_schedule_identifier_change();

create trigger school_schedules_set_updated_at
before update on public.school_schedules
for each row execute function public.set_updated_at();

create trigger schedule_entries_set_updated_at
before update on public.schedule_entries
for each row execute function public.set_updated_at();

alter table public.school_schedules enable row level security;
alter table public.schedule_entries enable row level security;
alter table public.school_schedule_counters enable row level security;
alter table public.school_schedule_entry_counters enable row level security;

grant select, insert, update, delete on public.school_schedules to authenticated;
grant select, insert, update, delete on public.schedule_entries to authenticated;
revoke all on public.school_schedule_counters from anon, authenticated, service_role;
revoke all on public.school_schedule_entry_counters from anon, authenticated, service_role;

create policy school_schedules_active_member_read
on public.school_schedules for select to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = school_schedules.school_id
      and membership.status = 'active'
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy school_schedules_admin_insert
on public.school_schedules for insert to authenticated
with check (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = school_schedules.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy school_schedules_admin_update
on public.school_schedules for update to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = school_schedules.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = school_schedules.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy school_schedules_admin_delete
on public.school_schedules for delete to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = school_schedules.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy schedule_entries_active_member_read
on public.schedule_entries for select to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = schedule_entries.school_id
      and membership.status = 'active'
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy schedule_entries_admin_insert
on public.schedule_entries for insert to authenticated
with check (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = schedule_entries.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy schedule_entries_admin_update
on public.schedule_entries for update to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = schedule_entries.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = schedule_entries.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);

create policy schedule_entries_admin_delete
on public.schedule_entries for delete to authenticated
using (
  exists (
    select 1
    from public.school_memberships membership
    join public.users app_user on app_user.id = membership.user_id
    where membership.school_id = schedule_entries.school_id
      and membership.status = 'active'
      and membership.role in ('school_owner','school_admin')
      and app_user.status = 'active'
      and app_user.auth_user_id = (select auth.uid())
  )
);
