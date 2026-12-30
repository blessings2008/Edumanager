-- Apply the teacher's class boundary to academic workflows as well as attendance.
-- School owners/admins retain their existing school-wide academic access.

create or replace function public.get_school_assessments(
  p_school_id uuid,
  p_academic_year_id uuid default null,
  p_term_id uuid default null,
  p_class_id uuid default null
)
returns table (
  assessment_id uuid,
  academic_year_id uuid,
  academic_year_name text,
  term_id uuid,
  term_name text,
  class_id uuid,
  class_name text,
  stream text,
  subject_id uuid,
  subject_code text,
  subject_name text,
  title text,
  assessment_type text,
  assessment_date date,
  total_marks numeric,
  assessment_status text,
  published_at timestamptz,
  score_count bigint,
  roster_count bigint
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view school assessments';
  end if;

  return query
  select a.id,a.academic_year_id,y.name,a.term_id,t.name,a.class_id,c.name,c.stream,
    a.subject_id,s.code,s.name,a.title,a.assessment_type,a.assessment_date,a.total_marks,
    a.status,a.published_at,
    (select count(*) from public.school_assessment_scores sc
      where sc.school_id=a.school_id and sc.assessment_id=a.id and sc.score_status<>'pending'),
    (select count(*) from public.class_enrolments e
      join public.students st on st.school_id=e.school_id and st.id=e.student_id
      where e.school_id=a.school_id and e.class_id=a.class_id
        and e.academic_year_id=a.academic_year_id and e.status='active' and st.status='active')
  from public.school_assessments a
  join public.academic_years y on y.school_id=a.school_id and y.id=a.academic_year_id
  join public.academic_terms t on t.school_id=a.school_id and t.id=a.term_id
  join public.school_classes c on c.school_id=a.school_id and c.id=a.class_id
  join public.school_subjects s on s.school_id=a.school_id and s.id=a.subject_id
  where a.school_id=p_school_id
    and (p_academic_year_id is null or a.academic_year_id=p_academic_year_id)
    and (p_term_id is null or a.term_id=p_term_id)
    and (p_class_id is null or a.class_id=p_class_id)
     and (not private.current_user_is_school_teacher(p_school_id)
       or private.current_user_has_class_teacher_assignment(p_school_id,a.class_id))
  order by a.assessment_date desc,a.created_at desc;
end;
$function$;


create or replace function public.save_school_assessment(
  p_school_id uuid,
  p_assessment_id uuid,
  p_academic_year_id uuid,
  p_term_id uuid,
  p_class_id uuid,
  p_subject_id uuid,
  p_title text,
  p_assessment_type text,
  p_assessment_date date,
  p_total_marks numeric
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  assessment_id uuid;
  term_start date;
  term_end date;
  clean_title text:=btrim(coalesce(p_title,''));
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage school assessments';
  end if;
  if private.current_user_is_school_teacher(p_school_id) then
    if not private.current_user_has_class_teacher_assignment(p_school_id,p_class_id) then
      raise exception 'You are not assigned to this class';
    end if;
    if p_assessment_id is not null and exists (
      select 1 from public.school_assessments existing
      where existing.school_id=p_school_id and existing.id=p_assessment_id
        and not private.current_user_has_class_teacher_assignment(p_school_id,existing.class_id)
    ) then
      raise exception 'You are not assigned to the assessment class';
    end if;
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if length(clean_title)<2 or length(clean_title)>120 then
    raise exception 'Assessment title must be between 2 and 120 characters';
  end if;
  if p_assessment_type is null or p_assessment_type not in ('quiz','test','assignment','project','practical','examination') then
    raise exception 'Select a valid assessment type';
  end if;
  if p_assessment_date is null or p_total_marks is null or p_total_marks<=0 or p_total_marks>10000 then
    raise exception 'Enter a valid assessment date and maximum mark';
  end if;

  select t.starts_on,t.ends_on into term_start,term_end
  from public.academic_terms t
  where t.school_id=p_school_id and t.id=p_term_id and t.academic_year_id=p_academic_year_id;
  if term_start is null then raise exception 'Select a term belonging to the selected academic year'; end if;
  if p_assessment_date<term_start or p_assessment_date>term_end then
    raise exception 'Assessment date must fall within the selected academic term';
  end if;
  if not exists (
    select 1 from public.school_classes c
    join public.school_subjects s on s.school_id=c.school_id
    join public.school_class_subjects cs
      on cs.school_id=c.school_id and cs.class_id=c.id
        and cs.academic_year_id=c.academic_year_id and cs.subject_id=s.id
    where c.school_id=p_school_id and c.id=p_class_id
      and c.academic_year_id=p_academic_year_id and c.status='active'
      and s.id=p_subject_id and s.status='active'
  ) then raise exception 'The selected subject must be active and assigned to this class for the academic year'; end if;

  if p_assessment_id is null then
    insert into public.school_assessments(
      school_id,academic_year_id,term_id,class_id,subject_id,title,assessment_type,
      assessment_date,total_marks,created_by,updated_by
    ) values (
      p_school_id,p_academic_year_id,p_term_id,p_class_id,p_subject_id,clean_title,
      p_assessment_type,p_assessment_date,p_total_marks,actor_id,actor_id
    ) returning id into assessment_id;
  else
    update public.school_assessments a
    set academic_year_id=p_academic_year_id,term_id=p_term_id,class_id=p_class_id,
      subject_id=p_subject_id,title=clean_title,assessment_type=p_assessment_type,
      assessment_date=p_assessment_date,total_marks=p_total_marks,updated_by=actor_id
    where a.id=p_assessment_id and a.school_id=p_school_id and a.status='draft'
    returning a.id into assessment_id;
    if assessment_id is null then raise exception 'Draft assessment not found; published assessments are locked'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when p_assessment_id is null then 'school.assessment.created' else 'school.assessment.updated' end,
    'school_assessment',assessment_id,
    jsonb_build_object('class_id',p_class_id,'subject_id',p_subject_id,'term_id',p_term_id,'total_marks',p_total_marks));
  return assessment_id;
end;
$function$;


create or replace function public.get_school_assessment_register(
  p_school_id uuid,
  p_assessment_id uuid
)
returns table (
  student_id uuid,
  student_id_number text,
  admission_number text,
  student_name text,
  score_status text,
  marks numeric,
  remarks text
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
declare
  assessment_row public.school_assessments%rowtype;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view assessment results';
  end if;
  select a.* into assessment_row
  from public.school_assessments a
  where a.id=p_assessment_id and a.school_id=p_school_id;
  if assessment_row.id is null then raise exception 'Assessment not found in this school'; end if;
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,assessment_row.class_id) then
    raise exception 'You are not assigned to this class';
  end if;

  return query
  select st.id,st.student_id_number,st.admission_number,
    concat_ws(' ',st.first_name,st.other_names,st.last_name),
    sc.score_status,sc.marks,sc.remarks
  from public.class_enrolments e
  join public.students st on st.school_id=e.school_id and st.id=e.student_id
  left join public.school_assessment_scores sc
    on sc.school_id=e.school_id and sc.assessment_id=assessment_row.id and sc.student_id=st.id
  where e.school_id=p_school_id and e.class_id=assessment_row.class_id
    and e.academic_year_id=assessment_row.academic_year_id
    and e.status='active' and st.status='active'
  order by st.last_name,st.first_name,st.admission_number;
end;
$function$;


create or replace function public.save_school_assessment_scores(
  p_school_id uuid,
  p_assessment_id uuid,
  p_scores jsonb,
  p_publish boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  assessment_row public.school_assessments%rowtype;
  roster_count bigint;
  score_count bigint;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to enter assessment results';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  select a.* into assessment_row
  from public.school_assessments a
  where a.id=p_assessment_id and a.school_id=p_school_id
  for update;
  if assessment_row.id is null then raise exception 'Assessment not found in this school'; end if;
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,assessment_row.class_id) then
    raise exception 'You are not assigned to this class';
  end if;
  if assessment_row.status<>'draft' then raise exception 'Published assessment results are locked'; end if;
  if p_scores is null or jsonb_typeof(p_scores)<>'array' then raise exception 'Assessment scores must be supplied as a list'; end if;

  if exists (
    select 1 from jsonb_to_recordset(p_scores) as x(student_id uuid,score_status text,marks numeric,remarks text)
    group by x.student_id having count(*)>1
  ) then raise exception 'A student can only appear once in an assessment register'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_scores) as x(student_id uuid,score_status text,marks numeric,remarks text)
    left join public.class_enrolments e
      on e.school_id=p_school_id and e.student_id=x.student_id
        and e.class_id=assessment_row.class_id
        and e.academic_year_id=assessment_row.academic_year_id and e.status='active'
    where e.id is null
  ) then raise exception 'Every result must belong to an active student in this class and academic year'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_scores) as x(student_id uuid,score_status text,marks numeric,remarks text)
    where x.score_status not in ('pending','scored','absent','exempt')
      or (x.score_status='scored' and (x.marks is null or x.marks<0 or x.marks>assessment_row.total_marks))
      or (x.score_status in ('pending','absent','exempt') and x.marks is not null)
      or (x.remarks is not null and length(x.remarks)>500)
  ) then raise exception 'Enter valid marks, absence or exemption details for each student'; end if;

  insert into public.school_assessment_scores(
    school_id,assessment_id,student_id,score_status,marks,remarks,entered_by
  )
  select p_school_id,p_assessment_id,x.student_id,x.score_status,x.marks,
    nullif(btrim(coalesce(x.remarks,'')),''),actor_id
  from jsonb_to_recordset(p_scores) as x(student_id uuid,score_status text,marks numeric,remarks text)
  on conflict (school_id,assessment_id,student_id) do update set
    score_status=excluded.score_status,marks=excluded.marks,
    remarks=excluded.remarks,entered_by=actor_id,updated_at=now();

  select count(*) into roster_count
  from public.class_enrolments e
  join public.students st on st.school_id=e.school_id and st.id=e.student_id
  where e.school_id=p_school_id and e.class_id=assessment_row.class_id
    and e.academic_year_id=assessment_row.academic_year_id
    and e.status='active' and st.status='active';
  select count(*) into score_count
  from public.school_assessment_scores sc
  where sc.school_id=p_school_id and sc.assessment_id=p_assessment_id;

  if p_publish then
    if roster_count=0 or score_count<>roster_count
      or exists (
        select 1 from public.school_assessment_scores sc
        where sc.school_id=p_school_id and sc.assessment_id=p_assessment_id and sc.score_status='pending'
      )
      or exists (
      select 1
      from public.class_enrolments e
      join public.students st on st.school_id=e.school_id and st.id=e.student_id
      left join public.school_assessment_scores sc
        on sc.school_id=e.school_id and sc.assessment_id=p_assessment_id and sc.student_id=e.student_id
      where e.school_id=p_school_id and e.class_id=assessment_row.class_id
        and e.academic_year_id=assessment_row.academic_year_id
        and e.status='active' and st.status='active' and sc.id is null
    ) then
      raise exception 'Complete every active student result as scored, absent or exempt before publishing';
    end if;
    update public.school_assessments
    set status='published',published_at=now(),updated_by=actor_id,updated_at=now()
    where id=p_assessment_id and school_id=p_school_id;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when p_publish then 'school.assessment.results.published' else 'school.assessment.scores.saved' end,
    'school_assessment',p_assessment_id,
    jsonb_build_object('score_count',score_count,'roster_count',roster_count,'published',coalesce(p_publish,false)));
  return jsonb_build_object('assessment_id',p_assessment_id,'score_count',score_count,'roster_count',roster_count,'published',coalesce(p_publish,false));
end;
$function$;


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
  if not private.current_user_can_read_student(p_school_id,p_student_id) then
    raise exception 'Student was not found in this school or is outside your assigned classes';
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


create or replace function public.get_school_class_subjects(
  p_school_id uuid,
  p_academic_year_id uuid default null
)
returns table (
  assignment_id uuid,
  academic_year_id uuid,
  academic_year_name text,
  class_id uuid,
  class_name text,
  stream text,
  subject_id uuid,
  subject_code text,
  subject_name text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:read') then
    raise exception 'You do not have permission to view class subject assignments';
  end if;
  if p_academic_year_id is not null and not exists (
    select 1 from public.academic_years y
    where y.school_id=p_school_id and y.id=p_academic_year_id
  ) then raise exception 'Academic year not found in this school'; end if;

  return query
  select a.id,a.academic_year_id,y.name,c.id,c.name,c.stream,s.id,s.code,s.name,a.created_at
  from public.school_class_subjects a
  join public.academic_years y on y.school_id=a.school_id and y.id=a.academic_year_id
  join public.school_classes c on c.school_id=a.school_id and c.id=a.class_id and c.academic_year_id=a.academic_year_id
  join public.school_subjects s on s.school_id=a.school_id and s.id=a.subject_id
  where a.school_id=p_school_id
    and (p_academic_year_id is null or a.academic_year_id=p_academic_year_id)
    and (not private.current_user_is_school_teacher(p_school_id)
      or private.current_user_has_class_teacher_assignment(p_school_id,a.class_id))
  order by y.starts_on desc,c.name,c.stream,s.name;
end;
$function$;


create or replace function public.save_school_subject(
  p_school_id uuid,
  p_subject_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_status text
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  saved_id uuid;
  clean_code text:=upper(btrim(coalesce(p_code,'')));
  clean_name text:=btrim(coalesce(p_name,''));
  clean_description text:=nullif(btrim(coalesce(p_description,'')),'');
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write')
    or not private.current_user_is_school_admin(p_school_id) then
    raise exception 'You do not have permission to manage school subjects';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if clean_code !~ '^[A-Z0-9][A-Z0-9_-]{1,19}$' then
    raise exception 'Subject code must be 2–20 characters using letters, numbers, hyphens or underscores';
  end if;
  if length(clean_name)<2 or length(clean_name)>100 then
    raise exception 'Subject name must be between 2 and 100 characters';
  end if;
  if clean_description is not null and length(clean_description)>500 then
    raise exception 'Subject description cannot exceed 500 characters';
  end if;
  if p_status is null or p_status not in ('active','archived') then
    raise exception 'Select a valid subject status';
  end if;

  if p_subject_id is null then
    insert into public.school_subjects(school_id,code,name,description,status,created_by,updated_by)
    values(p_school_id,clean_code,clean_name,clean_description,p_status,actor_id,actor_id)
    returning id into saved_id;
  else
    update public.school_subjects s
    set code=clean_code,name=clean_name,description=clean_description,status=p_status,updated_by=actor_id
    where s.id=p_subject_id and s.school_id=p_school_id
    returning s.id into saved_id;
    if saved_id is null then raise exception 'Subject not found in this school'; end if;
  end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,
    case when p_subject_id is null then 'school.subject.created' else 'school.subject.updated' end,
    'school_subject',saved_id,jsonb_build_object('code',clean_code,'status',p_status));
  return saved_id;
exception
  when unique_violation then raise exception 'A subject with this code already exists in this school';
end;
$function$;


create or replace function public.set_school_class_subject(
  p_school_id uuid,
  p_academic_year_id uuid,
  p_class_id uuid,
  p_subject_id uuid,
  p_assigned boolean
)
returns jsonb
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  assignment_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'academics:write') then
    raise exception 'You do not have permission to manage class subject assignments';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if private.current_user_is_school_teacher(p_school_id)
    and not private.current_user_has_class_teacher_assignment(p_school_id,p_class_id) then
    raise exception 'You are not assigned to this class';
  end if;

  if p_assigned then
    if not exists (
      select 1 from public.academic_years y
      join public.school_classes c on c.school_id=y.school_id and c.academic_year_id=y.id
      join public.school_subjects s on s.school_id=y.school_id
      where y.school_id=p_school_id and y.id=p_academic_year_id
        and c.id=p_class_id and c.status='active'
        and s.id=p_subject_id and s.status='active'
    ) then raise exception 'Select an active subject and a class belonging to the selected academic year'; end if;

    insert into public.school_class_subjects(school_id,academic_year_id,class_id,subject_id,created_by)
    values(p_school_id,p_academic_year_id,p_class_id,p_subject_id,actor_id)
    on conflict (school_id,academic_year_id,class_id,subject_id) do nothing
    returning id into assignment_id;

    if assignment_id is not null then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,'school.class_subject.assigned','school_class_subject',assignment_id,
        jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,'subject_id',p_subject_id));
    end if;
  else
    delete from public.school_class_subjects a
    where a.school_id=p_school_id and a.academic_year_id=p_academic_year_id
      and a.class_id=p_class_id and a.subject_id=p_subject_id
    returning a.id into assignment_id;

    if assignment_id is not null then
      insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_id,'school.class_subject.unassigned','school_class_subject',assignment_id,
        jsonb_build_object('academic_year_id',p_academic_year_id,'class_id',p_class_id,'subject_id',p_subject_id));
    end if;
  end if;

  return jsonb_build_object('assigned',coalesce(p_assigned,false),'assignment_id',assignment_id);
end;
$function$;


