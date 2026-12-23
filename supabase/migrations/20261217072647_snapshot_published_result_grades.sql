-- Preserve the grade awarded at the moment results are published.
-- Reopening an assessment and publishing it again deliberately refreshes the snapshot.
alter table public.school_assessment_scores
  add column grade_code_snapshot text,
  add column grade_snapshot_recorded boolean not null default false;

create or replace function private.snapshot_published_assessment_grades()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if new.status = 'published' and old.status is distinct from 'published' then
    update public.school_assessment_scores sc
    set grade_snapshot_recorded = true,
        grade_code_snapshot = (
      select b.grade_code
      from public.school_grade_bands b
      where b.school_id = sc.school_id
        and sc.score_status = 'scored'
        and round((sc.marks / new.total_marks) * 100, 1)
          between b.min_percentage and b.max_percentage
      order by b.sort_order
      limit 1
    )
    where sc.school_id = new.school_id
      and sc.assessment_id = new.id;
  end if;
  return new;
end;
$function$;

create trigger school_assessments_snapshot_published_grades
  after update of status on public.school_assessments
  for each row
  when (new.status = 'published' and old.status is distinct from 'published')
  execute function private.snapshot_published_assessment_grades();

-- Existing published results receive a one-time baseline snapshot using the
-- grading scale currently configured by the school. Original historical bands
-- cannot be reconstructed if they were edited before this migration.
update public.school_assessment_scores sc
set grade_snapshot_recorded = true,
    grade_code_snapshot = (
  select b.grade_code
  from public.school_grade_bands b
  join public.school_assessments a
    on a.school_id = b.school_id
  where a.school_id = sc.school_id
    and a.id = sc.assessment_id
    and a.status = 'published'
    and sc.score_status = 'scored'
    and round((sc.marks / a.total_marks) * 100, 1)
      between b.min_percentage and b.max_percentage
  order by b.sort_order
  limit 1
)
where exists (
  select 1 from public.school_assessments a
  where a.school_id = sc.school_id
    and a.id = sc.assessment_id and a.status = 'published'
);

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
  join public.students st on st.id=ps.student_id and st.school_id=ps.school_id and st.status='active'
  join public.student_guardians sg on sg.student_id=st.id and sg.guardian_id=ps.guardian_id and sg.school_id=ps.school_id
  join public.guardians g on g.id=sg.guardian_id and g.school_id=sg.school_id
  join public.schools sc on sc.id=ps.school_id and sc.status='active'
  where ps.token_hash=p_session_hash
    and ps.revoked_at is null and ps.expires_at>now()
  limit 1;

  if session_row.session_id is null then return null; end if;

  update public.parent_portal_sessions
  set last_seen_at=now()
  where id=session_row.session_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'examination',a.title,
        'academicYear',y.name,
        'publishedAt',a.published_at,
        'subjects',jsonb_build_array(
          jsonb_build_object(
            'subject',s.name,
            'score',case when sc.score_status='scored'
              then round((sc.marks/a.total_marks)*100,1) else null end,
            'grade',case when sc.grade_snapshot_recorded then sc.grade_code_snapshot else grade.grade_code end,
            'remark',case
              when sc.score_status='absent' then 'Absent'
              when sc.score_status='exempt' then 'Exempt'
              else sc.remarks
            end
          )
        )
      )
      order by a.assessment_date desc,a.published_at desc,a.created_at desc
    ),
    '[]'::jsonb
  )
  into published_results
  from public.school_assessment_scores sc
  join public.school_assessments a
    on a.id=sc.assessment_id and a.school_id=sc.school_id and a.status='published'
  join public.academic_years y
    on y.id=a.academic_year_id and y.school_id=a.school_id
  join public.school_subjects s
    on s.id=a.subject_id and s.school_id=a.school_id
  left join lateral (
    select b.grade_code
    from public.school_grade_bands b
    where b.school_id=sc.school_id and sc.score_status='scored'
      and round((sc.marks/a.total_marks)*100,1) between b.min_percentage and b.max_percentage
    order by b.sort_order
    limit 1
  ) grade on true
  where sc.school_id=session_row.school_id
    and sc.student_id=session_row.student_id;

  fees_snapshot := private.parent_finance_snapshot(session_row.school_id,session_row.student_id);

  -- Parent-facing notices are read only from this school and only when the
  -- publisher explicitly targets parents/guardians or the whole school.
  select coalesce(jsonb_agg(jsonb_build_object(
    'title',n.title,
    'body',n.body,
    'category',n.category,
    'pinned',n.pinned,
    'publishedAt',n.published_at
  ) order by n.pinned desc,n.published_at desc,n.created_at desc),'[]'::jsonb)
  into parent_notices
  from public.school_notices n
  where n.school_id=session_row.school_id
    and n.status='published'
    and n.audience in ('all_school','parents_guardians');

  return jsonb_build_object(
    'student',jsonb_build_object(
      'name',session_row.full_name,
      'studentIdNumber',session_row.student_id_number,
      'schoolName',session_row.school_name
    ),
    'fees',fees_snapshot,
    'results',published_results,
    'notices',parent_notices,
    'resultsAvailable',true
  );
end;
$function$;

revoke all on function private.snapshot_published_assessment_grades() from public, anon, authenticated;
