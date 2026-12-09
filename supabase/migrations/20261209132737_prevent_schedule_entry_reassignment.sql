-- Prevent moving an existing lesson to another schedule or school.
-- This closes a route around the published-schedule protection on its original parent.
create or replace function public.enforce_schedule_entry_integrity()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
declare v_schedule public.school_schedules%rowtype;
begin
  if tg_op = 'DELETE' then
    select * into v_schedule from public.school_schedules
    where id = old.schedule_id and school_id = old.school_id for update;
  else
    if tg_op = 'UPDATE' and (
      new.schedule_id is distinct from old.schedule_id
      or new.school_id is distinct from old.school_id
    ) then
      raise exception 'A lesson cannot be moved to another schedule or school; create a new lesson instead';
    end if;
    select * into v_schedule from public.school_schedules
    where id = new.schedule_id and school_id = new.school_id for update;
  end if;
  if not found then raise exception 'The parent schedule could not be found for this lesson'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_schedule.school_id::text, 0));
  if v_schedule.status <> 'draft' then
    raise exception 'Only draft schedules can have lessons added, changed, or removed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if exists (
    select 1 from public.schedule_entries other_entry
    join public.school_schedules other_schedule
      on other_schedule.id = other_entry.schedule_id and other_schedule.school_id = other_entry.school_id
    where other_entry.school_id = new.school_id
      and other_entry.id is distinct from new.id
      and other_schedule.status <> 'archived'
      and other_entry.day_of_week = new.day_of_week
      and other_entry.start_time < new.end_time and other_entry.end_time > new.start_time
      and (v_schedule.effective_from is null or other_schedule.effective_to is null or v_schedule.effective_from <= other_schedule.effective_to)
      and (other_schedule.effective_from is null or v_schedule.effective_to is null or other_schedule.effective_from <= v_schedule.effective_to)
      and (
        other_entry.class_id = new.class_id
        or (nullif(btrim(new.teacher_name), '') is not null and lower(btrim(other_entry.teacher_name)) = lower(btrim(new.teacher_name)))
        or (nullif(btrim(new.room), '') is not null and lower(btrim(other_entry.room)) = lower(btrim(new.room)))
      )
  ) then
    raise exception 'Timetable conflict: this class, teacher, or room is already assigned during an overlapping time and effective date range'
      using errcode = '23P01';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_schedule_entry_integrity() from public, anon, authenticated;
