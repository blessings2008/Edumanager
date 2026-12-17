-- Consolidated, read-only transcript of a student's published assessment results.
-- This deliberately does not calculate a term average or class position: schools
-- have not configured an assessment-weighting policy in the current product.

create or replace function public.get_student_academic_transcript(
  p_school_id uuid,
  p_student_id uuid,
  p_academic_year_id uuid default null,
  p_term_id uuid default null
)
returns table (
  academic_year_id uuid,
  academic_year_name text,
  academic_year_start date,
  term_id uuid,
  term_name text,
  term_start date,
  term_end date,
  class_id uuid,
  class_name text,
  stream text,
  subject_id uuid,
  subject_code text,
  subject_name text,
  assessment_id uuid,
  assessment_title text,
  assessment_type text,
  assessment_date date,
  total_marks numeric,
  score_status text,
  marks numeric,
  percentage numeric,
  grade_code text,
  remarks text,
  published_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view academic transcripts';
  end if;
  if not exists (
    select 1 from public.students st
    where st.school_id=p_school_id and st.id=p_student_id
  ) then
    raise exception 'Student was not found in this school';
  end if;

  return query
  select
    y.id,y.name,y.starts_on,
    t.id,t.name,t.starts_on,t.ends_on,
    c.id,c.name,c.stream,
    s.id,s.code,s.name,
    a.id,a.title,a.assessment_type,a.assessment_date,a.total_marks,
    sc.score_status,sc.marks,
    case when sc.score_status='scored' then round((sc.marks/a.total_marks)*100,1) else null end,
    case
      when sc.grade_snapshot_recorded then sc.grade_code_snapshot
      else grade.grade_code
    end,
    sc.remarks,a.published_at
  from public.school_assessment_scores sc
  join public.school_assessments a
    on a.id=sc.assessment_id and a.school_id=sc.school_id and a.status='published'
  join public.students st
    on st.id=sc.student_id and st.school_id=sc.school_id
  join public.academic_years y
    on y.id=a.academic_year_id and y.school_id=a.school_id
  join public.academic_terms t
    on t.id=a.term_id and t.school_id=a.school_id and t.academic_year_id=a.academic_year_id
  join public.school_classes c
    on c.id=a.class_id and c.school_id=a.school_id
  join public.school_subjects s
    on s.id=a.subject_id and s.school_id=a.school_id
  left join lateral (
    select b.grade_code
    from public.school_grade_bands b
    where b.school_id=sc.school_id
      and sc.score_status='scored'
      and round((sc.marks/a.total_marks)*100,1) between b.min_percentage and b.max_percentage
    order by b.sort_order
    limit 1
  ) grade on true
  where sc.school_id=p_school_id
    and sc.student_id=p_student_id
    and (p_academic_year_id is null or a.academic_year_id=p_academic_year_id)
    and (p_term_id is null or a.term_id=p_term_id)
  order by y.starts_on desc,t.starts_on desc,a.assessment_date desc,s.name,a.title;
end;
$function$;

revoke all on function public.get_student_academic_transcript(uuid,uuid,uuid,uuid) from public, anon;
grant execute on function public.get_student_academic_transcript(uuid,uuid,uuid,uuid) to authenticated;

comment on function public.get_student_academic_transcript(uuid,uuid,uuid,uuid) is
  'Returns a school-scoped, read-only transcript of published assessment results. No unconfigured term weighting or class ranking is inferred.';
