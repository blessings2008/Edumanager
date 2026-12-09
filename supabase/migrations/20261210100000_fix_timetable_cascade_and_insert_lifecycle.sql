-- Close timetable lifecycle edge cases found during review.
-- A cascading child DELETE runs after its parent schedule row has been removed.
-- In that specific case, allow the FK cascade to finish; the parent DELETE
-- trigger already guarantees that only draft schedules can be deleted.
create or replace function public.enforce_schedule_entry_integrity()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
declare v_schedule public.school_schedules%rowtype;
begin
  if tg_op = 'DELETE' then
    select * into v_schedule from public.school_schedules
    where id = old.schedule_id and school_id = old.school_id for update;
    if not found then
      -- The parent is absent only during ON DELETE CASCADE (the FK prevents
      -- an independently-created orphan). Permit the cascade to complete.
      return old;
    end if;
  else
    if tg_op = 'UPDATE' and (
      new.schedule_id is distinct from old.schedule_id
      or new.school_id is distinct from old.school_id
    ) then
      raise exception 'A lesson cannot be moved to another schedule or school; create a new lesson instead';
    end if;
    select * into v_schedule from public.school_schedules
    where id = new.schedule_id and school_id = new.school_id for update;
    if not found then
      raise exception 'The parent schedule could not be found for this lesson';
    end if;
  end if;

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

create or replace function public.protect_school_schedule_lifecycle()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.status is distinct from 'draft' then
      raise exception 'New schedules must start as drafts';
    end if;
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(old.school_id::text, 0));
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Only draft schedules can be deleted; published schedules must be archived';
    end if;
    return old;
  end if;

  if old.status = 'archived' then
    raise exception 'Archived schedules are immutable';
  end if;
  if old.status = 'published' then
    if new.status not in ('published', 'archived') then
      raise exception 'A published schedule cannot be returned to draft';
    end if;
    if new.name is distinct from old.name or new.schedule_type is distinct from old.schedule_type
      or new.academic_year_id is distinct from old.academic_year_id
      or new.effective_from is distinct from old.effective_from or new.effective_to is distinct from old.effective_to then
      raise exception 'A published schedule cannot be edited; create a new draft schedule instead';
    end if;
    return new;
  end if;

  if new.status = 'published' then
    if not exists (
      select 1 from public.schedule_entries e
      where e.school_id = new.school_id and e.schedule_id = new.id
    ) then
      raise exception 'Add at least one lesson before publishing a schedule';
    end if;
    if exists (
      select 1 from public.schedule_entries e
      join public.school_schedules other_schedule
        on other_schedule.school_id = e.school_id and other_schedule.id <> new.id
      join public.schedule_entries other_entry
        on other_entry.school_id = e.school_id
        and other_entry.day_of_week = e.day_of_week
        and other_entry.start_time < e.end_time and other_entry.end_time > e.start_time
      where e.school_id = new.school_id and e.schedule_id = new.id and other_entry.id <> e.id
        and other_schedule.id = other_entry.schedule_id and other_schedule.status <> 'archived'
        and (new.effective_from is null or other_schedule.effective_to is null or new.effective_from <= other_schedule.effective_to)
        and (other_schedule.effective_from is null or new.effective_to is null or other_schedule.effective_from <= new.effective_to)
        and (
          e.class_id = other_entry.class_id
          or (nullif(btrim(e.teacher_name), '') is not null and lower(btrim(other_entry.teacher_name)) = lower(btrim(e.teacher_name)))
          or (nullif(btrim(e.room), '') is not null and lower(btrim(other_entry.room)) = lower(btrim(e.room)))
        )
    ) then
      raise exception 'Cannot publish: a class, teacher, or room has a conflict with another schedule covering overlapping dates'
        using errcode = '23P01';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists school_schedules_protect_lifecycle on public.school_schedules;
create trigger school_schedules_protect_lifecycle
before insert or update or delete on public.school_schedules
for each row execute function public.protect_school_schedule_lifecycle();

revoke all on function public.enforce_schedule_entry_integrity() from public, anon, authenticated;
revoke all on function public.protect_school_schedule_lifecycle() from public, anon, authenticated;
