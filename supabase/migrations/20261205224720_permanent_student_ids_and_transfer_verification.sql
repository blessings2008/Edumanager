-- Permanent stage/school/student identifiers and verified transfer handoff.
create sequence if not exists public.school_number_seq as bigint start with 1;

alter table public.schools add column if not exists school_number text;
with numbered as (
  select id, row_number() over (order by created_at, id) as seq
  from public.schools where school_number is null
)
update public.schools s
set school_number = lpad(numbered.seq::text, 3, '0')
from numbered where numbered.id = s.id;

select setval(
  'public.school_number_seq',
  greatest(coalesce((select max(school_number::bigint) from public.schools where school_number ~ '^[0-9]+$'), 0), 1),
  true
);

create unique index if not exists schools_school_number_unique on public.schools(school_number);
alter table public.schools alter column school_number set not null;

alter table public.students
  add column if not exists original_stage_code text;

create table if not exists public.student_stage_counters (
  school_id uuid not null references public.schools(id) on delete cascade,
  stage_code text not null check (stage_code in ('E','P','S')),
  last_value bigint not null default 0 check (last_value >= 0),
  primary key (school_id, stage_code)
);
revoke all on public.student_stage_counters from public, anon, authenticated, service_role;

-- Preserve each student's stage at first registration. Existing records are
-- classified from their first known class; unknown legacy records default to P.
with first_class as (
  select distinct on (ce.student_id)
    ce.student_id, lower(coalesce(sc.level_code,'') || ' ' || sc.name) as class_label
  from public.class_enrolments ce
  join public.school_classes sc on sc.id = ce.class_id and sc.school_id = ce.school_id
  order by ce.student_id, ce.start_date nulls last, ce.created_at nulls last
)
update public.students s
set original_stage_code = case
  when fc.class_label ~ '(nursery|kindergarten|pre.?school|early.?child|ecd|reception)' then 'E'
  when fc.class_label ~ '(secondary|high.?school|form[[:space:]]*[1-6]|senior)' then 'S'
  else 'P'
end
from first_class fc
where fc.student_id = s.id and s.original_stage_code is null;

update public.students set original_stage_code = 'P' where original_stage_code is null;
alter table public.students alter column original_stage_code set default 'P';
alter table public.students alter column original_stage_code set not null;
alter table public.students add constraint students_original_stage_code_check
  check (original_stage_code in ('E','P','S'));

-- Reserve counters above all already-issued IDs, grouped by the student's
-- permanent original stage and the school's immutable public number.
with existing as (
  select school_id, original_stage_code, count(*)::bigint as total
  from public.students group by school_id, original_stage_code
)
insert into public.student_stage_counters(school_id, stage_code, last_value)
select school_id, original_stage_code, total from existing
on conflict (school_id, stage_code) do update
set last_value = greatest(public.student_stage_counters.last_value, excluded.last_value);

-- Replace the global EDU ID with the short permanent MANEB-inspired format.
create or replace function public.assign_student_identifiers()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_admission_number bigint;
  next_student_number bigint;
  school_code text;
  stage_code text;
  candidate_admission text;
begin
  select s.school_number into school_code
  from public.schools s where s.id = new.school_id;
  if school_code is null then
    raise exception 'A valid school number is required before student registration';
  end if;

  stage_code := coalesce(nullif(upper(btrim(new.original_stage_code)), ''), 'P');
  if stage_code not in ('E','P','S') then
    raise exception 'Student stage must be E, P or S';
  end if;

  insert into public.student_stage_counters(school_id, stage_code, last_value)
  values(new.school_id, stage_code, 1)
  on conflict(school_id, stage_code) do update
    set last_value = public.student_stage_counters.last_value + 1
  returning last_value into next_student_number;

  new.original_stage_code := stage_code;
  new.student_id_number := stage_code || '/' || school_code || '/' || lpad(next_student_number::text, 3, '0');

  insert into public.student_number_counters(school_id, last_value)
  values(new.school_id, 1)
  on conflict(school_id) do update
    set last_value = public.student_number_counters.last_value + 1
  returning last_value into next_admission_number;

  candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');
  while exists (
    select 1 from public.students s
    where s.school_id = new.school_id and s.admission_number = candidate_admission
  ) loop
    insert into public.student_number_counters(school_id, last_value)
    values(new.school_id, 1)
    on conflict(school_id) do update
      set last_value = public.student_number_counters.last_value + 1
    returning last_value into next_admission_number;
    candidate_admission := 'ADM-' || to_char(coalesce(new.admission_date, current_date), 'YYYY') || '-' || lpad(next_admission_number::text, 6, '0');
  end loop;

  new.admission_number := candidate_admission;
  return new;
end;
$$;
revoke all on function public.assign_student_identifiers() from public, anon, authenticated, service_role;

-- A transfer is a two-school consent workflow. The permanent student record
-- remains owned by its current school until a dedicated records-import step.
create table if not exists public.student_transfer_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  source_school_id uuid not null references public.schools(id) on delete restrict,
  destination_school_id uuid not null references public.schools(id) on delete restrict,
  transfer_code text not null unique,
  status text not null default 'pending' check (status in ('pending','accepted','declined','expired','cancelled')),
  requested_by uuid not null references public.users(id) on delete restrict,
  accepted_by uuid references public.users(id) on delete restrict,
  declined_by uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  accepted_at timestamptz,
  declined_at timestamptz,
  check (source_school_id <> destination_school_id)
);
create index if not exists student_transfer_requests_destination_status_idx
  on public.student_transfer_requests(destination_school_id, status, expires_at);
create index if not exists student_transfer_requests_student_idx
  on public.student_transfer_requests(student_id, created_at desc);
alter table public.student_transfer_requests enable row level security;
revoke all on public.student_transfer_requests from public, anon, authenticated, service_role;

create or replace function public.initiate_student_transfer(
  p_student_id_number text,
  p_destination_school_number text
)
returns table(transfer_code text, expires_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_profile_id uuid;
  source_id uuid;
  destination_id uuid;
  student_record_id uuid;
  new_code text;
  expiry timestamptz := now() + interval '14 days';
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select s.id, s.school_id into student_record_id, source_id
  from public.students s
  where upper(btrim(s.student_id_number)) = upper(btrim(p_student_id_number));

  if student_record_id is null then raise exception 'Student ID was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = source_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) then raise exception 'Only the source school owner or administrator can initiate a transfer'; end if;

  select id into destination_id from public.schools
  where school_number = btrim(p_destination_school_number) and status = 'active';
  if destination_id is null then raise exception 'Destination school number was not found'; end if;
  if destination_id = source_id then raise exception 'The destination must be a different school'; end if;

  update public.student_transfer_requests r
  set status = 'cancelled'
  where r.student_id = student_record_id and r.status = 'pending';

  new_code := 'TR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into public.student_transfer_requests(
    student_id, source_school_id, destination_school_id, transfer_code, requested_by, expires_at
  ) values(student_record_id, source_id, destination_id, new_code, actor_profile_id, expiry);

  return query select new_code, expiry;
end;
$$;

create or replace function public.accept_student_transfer(p_transfer_code text)
returns table(student_id_number text, student_name text, source_school_name text, transfer_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select * into request_row
  from public.student_transfer_requests r
  where r.transfer_code = upper(btrim(p_transfer_code))
  for update;

  if request_row.id is null then raise exception 'Transfer reference was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = request_row.destination_school_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) then raise exception 'Only the destination school owner or administrator can accept this transfer'; end if;
  if request_row.status <> 'pending' then raise exception 'This transfer request is no longer pending'; end if;
  if request_row.expires_at <= now() then
    update public.student_transfer_requests set status = 'expired' where id = request_row.id;
    raise exception 'This transfer reference has expired';
  end if;

  update public.student_transfer_requests
  set status = 'accepted', accepted_by = actor_profile_id, accepted_at = now()
  where id = request_row.id;

  return query
  select s.student_id_number,
         concat_ws(' ', s.first_name, s.other_names, s.last_name),
         source.name,
         'accepted'::text
  from public.students s
  join public.schools source on source.id = request_row.source_school_id
  where s.id = request_row.student_id;
end;
$$;

create or replace function public.decline_student_transfer(p_transfer_code text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
begin
  select u.id into actor_profile_id from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;
  select * into request_row from public.student_transfer_requests
  where transfer_code = upper(btrim(p_transfer_code)) for update;
  if request_row.id is null then raise exception 'Transfer reference was not found'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id and m.school_id = request_row.destination_school_id
      and m.status = 'active' and m.role in ('school_owner','school_admin')
  ) then raise exception 'Only the destination school owner or administrator can decline this transfer'; end if;
  if request_row.status <> 'pending' then raise exception 'This transfer request is no longer pending'; end if;
  update public.student_transfer_requests set status='declined', declined_by=actor_profile_id, declined_at=now()
  where id=request_row.id;
  return true;
end;
$$;

revoke all on function public.initiate_student_transfer(text,text) from public,anon,authenticated,service_role;
revoke all on function public.accept_student_transfer(text) from public,anon,authenticated,service_role;
revoke all on function public.decline_student_transfer(text) from public,anon,authenticated,service_role;
grant execute on function public.initiate_student_transfer(text,text) to authenticated;
grant execute on function public.accept_student_transfer(text) to authenticated;
grant execute on function public.decline_student_transfer(text) to authenticated;
