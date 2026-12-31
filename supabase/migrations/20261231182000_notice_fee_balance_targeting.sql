-- Add reliable parent notice targeting from the live fee ledger.
-- "overdue" is intentionally not offered: the current balance view aggregates
-- charges and allocations by student/year and cannot prove charge-level arrears.

alter table public.school_notices
  add column if not exists fee_target text not null default 'all_parents';

alter table public.school_notices
  drop constraint if exists school_notices_fee_target_check;

alter table public.school_notices
  add constraint school_notices_fee_target_check
  check (fee_target in ('all_parents', 'outstanding_balance', 'paid_up'));

-- Rebuild the reader because its TABLE return contract gains fee_target.
drop function if exists public.get_school_notices(uuid,text,text,text,integer);

create function public.get_school_notices(
  p_school_id uuid,
  p_status text default 'all',
  p_category text default null,
  p_search text default null,
  p_limit integer default 100
)
returns table(
  notice_id uuid,
  title text,
  body text,
  category text,
  audience text,
  notice_status text,
  pinned boolean,
  published_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  author_name text,
  fee_target text
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:read') then
    raise exception 'You do not have permission to view school notices';
  end if;
  if p_status is null or p_status not in ('all','draft','published','archived') then
    raise exception 'Select a valid notice status';
  end if;
  if p_category is not null and p_category not in ('academic','events','administration','urgent') then
    raise exception 'Select a valid notice category';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'Notice page size must be between 1 and 200';
  end if;

  return query
  select n.id,n.title,n.body,n.category,n.audience,n.status,n.pinned,
    n.published_at,n.archived_at,n.created_at,n.updated_at,
    coalesce(u.full_name,'School member'),n.fee_target
  from public.school_notices n
  join public.schools s on s.id=n.school_id and s.status='active'
  left join public.users u on u.id=n.updated_by
  where n.school_id=p_school_id
    and (p_status='all' or n.status=p_status)
    and (p_category is null or n.category=p_category)
    and (private.has_school_permission(p_school_id,'notices:write') or n.status='published')
    and (nullif(btrim(p_search),'') is null
      or n.title ilike '%'||btrim(p_search)||'%'
      or n.body ilike '%'||btrim(p_search)||'%')
  order by n.pinned desc,n.created_at desc
  limit p_limit;
end;
$function$;

revoke all on function public.get_school_notices(uuid,text,text,text,integer) from public, anon;
grant execute on function public.get_school_notices(uuid,text,text,text,integer) to authenticated;

-- Replace the save RPC with a fee-target-aware version.
drop function if exists public.save_school_notice(uuid,uuid,text,text,text,text,text,boolean);

create function public.save_school_notice(
  p_school_id uuid,
  p_notice_id uuid,
  p_title text,
  p_body text,
  p_category text,
  p_audience text,
  p_status text,
  p_pinned boolean default false,
  p_fee_target text default 'all_parents'
)
returns uuid
language plpgsql
security definer
set search_path = public, private, pg_temp
as $function$
declare
  actor_id uuid;
  saved_id uuid;
  clean_title text := btrim(coalesce(p_title,''));
  clean_body text := btrim(coalesce(p_body,''));
  clean_fee_target text := coalesce(p_fee_target,'all_parents');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'notices:write') then
    raise exception 'You do not have permission to create or update school notices';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;

  if length(clean_title)<3 or length(clean_title)>120 then
    raise exception 'Notice title must be between 3 and 120 characters';
  end if;
  if length(clean_body)<10 or length(clean_body)>5000 then
    raise exception 'Notice message must be between 10 and 5000 characters';
  end if;
  if p_category is null or p_category not in ('academic','events','administration','urgent') then
    raise exception 'Select a valid notice category';
  end if;
  if p_audience is null or p_audience not in ('all_school','students','teaching_staff','parents_guardians','all_staff') then
    raise exception 'Select a valid notice audience';
  end if;
  if p_status is null or p_status not in ('draft','published','archived') then
    raise exception 'Select a valid notice status';
  end if;
  if clean_fee_target not in ('all_parents','outstanding_balance','paid_up') then
    raise exception 'Select a valid parent fee-balance audience';
  end if;
  if clean_fee_target <> 'all_parents' and p_audience not in ('all_school','parents_guardians') then
    raise exception 'Fee-balance targeting is available only for parent-facing notices';
  end if;
  if coalesce(p_pinned,false) and p_status<>'published' then
    raise exception 'Only published notices can be pinned';
  end if;

  if p_notice_id is null then
    insert into public.school_notices(
      school_id,title,body,category,audience,status,pinned,created_by,updated_by,
      published_at,archived_at,fee_target
    ) values (
      p_school_id,clean_title,clean_body,p_category,p_audience,p_status,
      coalesce(p_pinned,false),actor_id,actor_id,
      case when p_status='published' then now() else null end,
      case when p_status='archived' then now() else null end,
      clean_fee_target
    ) returning id into saved_id;
  else
    update public.school_notices n
    set title=clean_title,body=clean_body,category=p_category,audience=p_audience,
      status=p_status,pinned=coalesce(p_pinned,false),updated_by=actor_id,
      fee_target=clean_fee_target,
      published_at=case when p_status='published' then coalesce(n.published_at,now()) else null end,
      archived_at=case when p_status='archived' then coalesce(n.archived_at,now()) else null end
    where n.id=p_notice_id and n.school_id=p_school_id
    returning n.id into saved_id;
    if saved_id is null then raise exception 'Notice not found in this school'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (
    p_school_id,actor_id,
    case when p_notice_id is null then 'school.notice.created' else 'school.notice.updated' end,
    'school_notice',saved_id,
    jsonb_build_object('status',p_status,'category',p_category,'audience',p_audience,
      'pinned',coalesce(p_pinned,false),'fee_target',clean_fee_target)
  );
  return saved_id;
end;
$function$;

revoke all on function public.save_school_notice(uuid,uuid,text,text,text,text,text,boolean,text) from public, anon;
grant execute on function public.save_school_notice(uuid,uuid,text,text,text,text,text,boolean,text) to authenticated;

-- Queue only guardians with at least one active student matching the selected
-- fee target. Existing sent/delivered records are retained as immutable history.
create or replace function private.queue_school_notice_sms()
returns trigger
language plpgsql
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if new.status='published' and new.audience in ('all_school','parents_guardians') then
    insert into public.school_notice_deliveries(school_id,notice_id,guardian_id,channel,status)
    select new.school_id,new.id,sg.guardian_id,'sms','awaiting_provider'
    from public.student_guardians sg
    join public.guardians g on g.id=sg.guardian_id and g.school_id=sg.school_id
    join public.students st on st.id=sg.student_id and st.school_id=sg.school_id and st.status='active'
    where sg.school_id=new.school_id
      and sg.can_receive_sms is true
      and nullif(btrim(g.phone),'') is not null
      and (
        new.fee_target='all_parents'
        or (new.fee_target='outstanding_balance' and exists (
          select 1 from public.student_fee_account_balances b
          where b.school_id=new.school_id and b.student_id=st.id
            and b.outstanding_balance>0
        ))
        or (new.fee_target='paid_up'
          and exists (select 1 from public.student_fee_account_balances b
            where b.school_id=new.school_id and b.student_id=st.id)
          and not exists (select 1 from public.student_fee_account_balances b
            where b.school_id=new.school_id and b.student_id=st.id
              and b.outstanding_balance>0))
      )
    group by sg.guardian_id
    on conflict (notice_id,guardian_id,channel) do update
      set status='awaiting_provider',failure_reason=null,attempt_count=0
      where public.school_notice_deliveries.status='cancelled';

    update public.school_notice_deliveries d
    set status='cancelled',failure_reason=null
    where d.notice_id=new.id and d.school_id=new.school_id
      and d.status in ('awaiting_provider','queued')
      and not exists (
        select 1 from public.student_guardians sg
        join public.guardians g on g.id=sg.guardian_id and g.school_id=sg.school_id
        join public.students st on st.id=sg.student_id and st.school_id=sg.school_id and st.status='active'
        where sg.school_id=new.school_id and sg.guardian_id=d.guardian_id
          and sg.can_receive_sms is true and nullif(btrim(g.phone),'') is not null
          and (
            new.fee_target='all_parents'
            or (new.fee_target='outstanding_balance' and exists (
              select 1 from public.student_fee_account_balances b
              where b.school_id=new.school_id and b.student_id=st.id and b.outstanding_balance>0
            ))
            or (new.fee_target='paid_up'
              and exists (select 1 from public.student_fee_account_balances b
                where b.school_id=new.school_id and b.student_id=st.id)
              and not exists (select 1 from public.student_fee_account_balances b
                where b.school_id=new.school_id and b.student_id=st.id and b.outstanding_balance>0))
          )
      );
  else
    update public.school_notice_deliveries
    set status='cancelled',failure_reason=null
    where notice_id=new.id and school_id=new.school_id
      and status in ('awaiting_provider','queued');
  end if;
  return new;
end;
$function$;

-- Parent portal visibility uses the same ledger-based target as SMS.
create or replace function public.get_parent_portal_session(p_session_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  session_row record;
  published_results jsonb;
  fees_snapshot jsonb;
  parent_notices jsonb;
begin
  if p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  select ps.id as session_id,ps.school_id,ps.student_id,st.student_id_number,
    concat_ws(' ',nullif(st.first_name,''),nullif(st.other_names,''),nullif(st.last_name,'')) as full_name,
    sc.name as school_name
  into session_row
  from public.parent_portal_sessions ps
  join public.parent_access_codes pac on pac.id=ps.access_code_id and pac.status='active'
    and pac.school_id=ps.school_id and pac.student_id=ps.student_id and pac.guardian_id=ps.guardian_id
  join public.students st on st.id=ps.student_id and st.school_id=ps.school_id and st.status in ('active','transferred')
  join public.student_guardians sg on sg.student_id=st.id and sg.guardian_id=ps.guardian_id and sg.school_id=ps.school_id
  join public.guardians g on g.id=sg.guardian_id and g.school_id=sg.school_id
  join public.schools sc on sc.id=ps.school_id and sc.status='active'
  where ps.token_hash=p_session_hash and ps.revoked_at is null and ps.expires_at>now()
  limit 1;
  if session_row.session_id is null then return null; end if;
  update public.parent_portal_sessions set last_seen_at=now() where id=session_row.session_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'examination',a.title,'academicYear',y.name,'publishedAt',a.published_at,
    'subjects',jsonb_build_array(jsonb_build_object('subject',s.name,
      'score',case when sc.score_status='scored' then round((sc.marks/a.total_marks)*100,1) else null end,
      'grade',case when sc.grade_snapshot_recorded then sc.grade_code_snapshot else grade.grade_code end,
      'remark',case when sc.score_status='absent' then 'Absent' when sc.score_status='exempt' then 'Exempt' else sc.remarks end))
    ) order by a.assessment_date desc,a.published_at desc,a.created_at desc),'[]'::jsonb)
  into published_results
  from public.school_assessment_scores sc
  join public.school_assessments a on a.id=sc.assessment_id and a.school_id=sc.school_id and a.status='published'
  join public.academic_years y on y.id=a.academic_year_id and y.school_id=a.school_id
  join public.school_subjects s on s.id=a.subject_id and s.school_id=a.school_id
  left join lateral (
    select b.grade_code from public.school_grade_bands b
    where b.school_id=sc.school_id and sc.score_status='scored'
      and round((sc.marks/a.total_marks)*100,1) between b.min_percentage and b.max_percentage
    order by b.sort_order limit 1
  ) grade on true
  where sc.school_id=session_row.school_id and sc.student_id=session_row.student_id;

  fees_snapshot:=private.parent_finance_snapshot(session_row.school_id,session_row.student_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'title',n.title,'body',n.body,'category',n.category,'pinned',n.pinned,'publishedAt',n.published_at
    ) order by n.pinned desc,n.published_at desc,n.created_at desc),'[]'::jsonb)
  into parent_notices
  from public.school_notices n
  where n.school_id=session_row.school_id and n.status='published'
    and n.audience in ('all_school','parents_guardians')
    and (
      n.fee_target='all_parents'
      or (n.fee_target='outstanding_balance' and exists (
        select 1 from public.student_fee_account_balances b
        where b.school_id=session_row.school_id and b.student_id=session_row.student_id
          and b.outstanding_balance>0
      ))
      or (n.fee_target='paid_up'
        and exists (select 1 from public.student_fee_account_balances b
          where b.school_id=session_row.school_id and b.student_id=session_row.student_id)
        and not exists (select 1 from public.student_fee_account_balances b
          where b.school_id=session_row.school_id and b.student_id=session_row.student_id
            and b.outstanding_balance>0))
    );

  return jsonb_build_object(
    'student',jsonb_build_object('name',session_row.full_name,
      'studentIdNumber',session_row.student_id_number,'schoolName',session_row.school_name),
    'fees',fees_snapshot,'results',published_results,'notices',parent_notices,'resultsAvailable',true
  );
end;
$function$;

revoke all on function public.get_parent_portal_session(text) from public, anon, authenticated;
grant execute on function public.get_parent_portal_session(text) to postgres, service_role;

comment on column public.school_notices.fee_target is
  'Parent notice fee-balance audience: all_parents, outstanding_balance, or paid_up. Uses confirmed ledger allocations.';

-- Re-evaluate recipient eligibility when a published notice's fee filter changes.
drop trigger if exists school_notices_queue_parent_sms on public.school_notices;
create trigger school_notices_queue_parent_sms
after insert or update of status, audience, fee_target on public.school_notices
for each row execute function private.queue_school_notice_sms();
