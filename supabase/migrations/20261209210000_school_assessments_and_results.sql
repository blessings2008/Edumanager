-- Term-based assessments and controlled results publication.
alter table public.academic_terms
  add constraint academic_terms_school_id_year_unique unique (school_id,id,academic_year_id);

create table public.school_assessments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  academic_year_id uuid not null,
  term_id uuid not null,
  class_id uuid not null,
  subject_id uuid not null,
  title text not null check (length(btrim(title)) between 2 and 120),
  assessment_type text not null check (assessment_type in ('quiz','test','assignment','project','practical','examination')),
  assessment_date date not null,
  total_marks numeric(8,2) not null check (total_marks>0 and total_marks<=10000),
  status text not null default 'draft' check (status in ('draft','published')),
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_assessments_school_id_unique unique (school_id,id),
  constraint school_assessments_publication_state check (
    (status='published' and published_at is not null) or (status='draft' and published_at is null)
  ),
  constraint school_assessments_year_same_school_fk
    foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint school_assessments_term_same_school_year_fk
    foreign key (school_id,term_id,academic_year_id)
    references public.academic_terms(school_id,id,academic_year_id) on delete restrict,
  constraint school_assessments_class_same_school_year_fk
    foreign key (school_id,class_id,academic_year_id)
    references public.school_classes(school_id,id,academic_year_id) on delete restrict,
  constraint school_assessments_subject_same_school_fk
    foreign key (school_id,subject_id)
    references public.school_subjects(school_id,id) on delete restrict
);
create index school_assessments_school_year_term_idx
  on public.school_assessments(school_id,academic_year_id,term_id,status,assessment_date desc);
create index school_assessments_school_class_subject_idx
  on public.school_assessments(school_id,class_id,subject_id);

create table public.school_assessment_scores (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  assessment_id uuid not null,
  student_id uuid not null,
  score_status text not null default 'pending' check (score_status in ('pending','scored','absent','exempt')),
  marks numeric(8,2),
  remarks text check (remarks is null or length(remarks)<=500),
  entered_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint school_assessment_scores_school_id_unique unique (school_id,id),
  constraint school_assessment_scores_assessment_student_unique unique (school_id,assessment_id,student_id),
  constraint school_assessment_scores_marks_state check (
    (score_status='scored' and marks is not null and marks>=0)
    or (score_status in ('pending','absent','exempt') and marks is null)
  ),
  constraint school_assessment_scores_assessment_same_school_fk
    foreign key (school_id,assessment_id)
    references public.school_assessments(school_id,id) on delete restrict,
  constraint school_assessment_scores_student_same_school_fk
    foreign key (school_id,student_id)
    references public.students(school_id,id) on delete restrict
);
create index school_assessment_scores_school_assessment_idx
  on public.school_assessment_scores(school_id,assessment_id);

alter table public.school_assessments enable row level security;
alter table public.school_assessment_scores enable row level security;
revoke all on public.school_assessments,public.school_assessment_scores from public,anon,authenticated,service_role;

create trigger school_assessments_set_updated_at
  before update on public.school_assessments
  for each row execute function public.set_updated_at();
create trigger school_assessment_scores_set_updated_at
  before update on public.school_assessment_scores
  for each row execute function public.set_updated_at();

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

create or replace function public.reopen_school_assessment(
  p_school_id uuid,
  p_assessment_id uuid
)
returns void
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'Only school management can reopen published results';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  update public.school_assessments
  set status='draft',published_at=null,updated_by=actor_id,updated_at=now()
  where id=p_assessment_id and school_id=p_school_id and status='published';
  if not found then raise exception 'Published assessment not found'; end if;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.assessment.results.reopened','school_assessment',p_assessment_id,'{}'::jsonb);
end;
$function$;

revoke all on function public.get_school_assessments(uuid,uuid,uuid,uuid) from public,anon;
revoke all on function public.save_school_assessment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,date,numeric) from public,anon;
revoke all on function public.get_school_assessment_register(uuid,uuid) from public,anon;
revoke all on function public.save_school_assessment_scores(uuid,uuid,jsonb,boolean) from public,anon;
revoke all on function public.reopen_school_assessment(uuid,uuid) from public,anon;
grant execute on function public.get_school_assessments(uuid,uuid,uuid,uuid) to authenticated;
grant execute on function public.save_school_assessment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,date,numeric) to authenticated;
grant execute on function public.get_school_assessment_register(uuid,uuid) to authenticated;
grant execute on function public.save_school_assessment_scores(uuid,uuid,jsonb,boolean) to authenticated;
grant execute on function public.reopen_school_assessment(uuid,uuid) to authenticated;
