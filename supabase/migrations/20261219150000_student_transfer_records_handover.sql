-- Complete accepted student transfers as a destination-side, audited records handover.
-- The source student and all source financial records remain in the source school.
-- A new destination student is created with a fresh school-specific ID and enrolment.
-- Academic history is preserved as a read-only JSON snapshot attached to the transfer.

alter table public.student_transfer_requests
  add column if not exists destination_student_id uuid,
  add column if not exists handed_over_at timestamptz,
  add column if not exists handed_over_by uuid references public.users(id) on delete restrict,
  add column if not exists destination_class_id uuid,
  add column if not exists destination_academic_year_id uuid,
  add column if not exists academic_history_snapshot jsonb not null default '{}'::jsonb,
  add column if not exists guardian_snapshot jsonb not null default '[]'::jsonb;

alter table public.student_transfer_requests
  drop constraint if exists student_transfer_requests_status_check;
alter table public.student_transfer_requests
  add constraint student_transfer_requests_status_check
  check (status in ('pending','accepted','completed','declined','expired','cancelled'));

alter table public.student_transfer_requests
  add constraint student_transfer_destination_student_fk
  foreign key (destination_school_id, destination_student_id)
  references public.students(school_id, id) on delete restrict;

alter table public.student_transfer_requests
  add constraint student_transfer_destination_class_fk
  foreign key (destination_school_id, destination_class_id)
  references public.school_classes(school_id, id) on delete restrict;

alter table public.student_transfer_requests
  add constraint student_transfer_destination_year_fk
  foreign key (destination_school_id, destination_academic_year_id)
  references public.academic_years(school_id, id) on delete restrict;

create unique index if not exists student_transfer_destination_student_unique
  on public.student_transfer_requests(destination_student_id)
  where destination_student_id is not null;

create or replace function public.complete_student_transfer(
  p_transfer_code text,
  p_destination_class_id uuid,
  p_destination_academic_year_id uuid
)
returns table(
  transfer_status text,
  destination_student_id uuid,
  destination_student_id_number text,
  destination_admission_number text,
  academic_records_count integer,
  attendance_records_count integer,
  guardian_count integer
)
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
  source_student public.students%rowtype;
  source_school_name text;
  new_student_id uuid;
  academic_snapshot jsonb;
  attendance_snapshot jsonb;
  enrolment_snapshot jsonb;
  guardians_snapshot jsonb;
  academic_count integer := 0;
  attendance_count integer := 0;
  guardian_total integer := 0;
  guardian_row record;
  new_guardian_id uuid;
  new_student_number text;
  new_admission_number text;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required';
  end if;

  select u.id into actor_profile_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_profile_id is null then
    raise exception 'An active EduManager profile is required';
  end if;

  select * into request_row
  from public.student_transfer_requests r
  where r.transfer_code = upper(btrim(p_transfer_code))
  for update;

  if request_row.id is null then
    raise exception 'Transfer reference was not found';
  end if;

  if not exists (
    select 1 from public.school_memberships m
    where m.user_id = actor_profile_id
      and m.school_id = request_row.destination_school_id
      and m.status = 'active'
      and m.role in ('school_owner','school_admin')
  ) or not private.has_school_permission(request_row.destination_school_id, 'students:write') then
    raise exception 'Only an authorised destination school administrator can complete this handover';
  end if;

  if request_row.status = 'completed' then
    select s.student_id_number, s.admission_number
      into new_student_number, new_admission_number
    from public.students s
    where s.id = request_row.destination_student_id
      and s.school_id = request_row.destination_school_id;
    return query select 'completed'::text, request_row.destination_student_id,
      new_student_number, new_admission_number,
      coalesce(jsonb_array_length(request_row.academic_history_snapshot->'assessments'),0),
      coalesce(jsonb_array_length(request_row.academic_history_snapshot->'attendance'),0),
      coalesce(jsonb_array_length(request_row.guardian_snapshot),0);
    return;
  end if;

  if request_row.status <> 'accepted' then
    raise exception 'The receiving school must accept the transfer before records can be handed over';
  end if;

  if request_row.expires_at <= now() then
    raise exception 'This transfer reference has expired';
  end if;

  select * into source_student
  from public.students s
  where s.id = request_row.student_id
    and s.school_id = request_row.source_school_id
  for update;

  if source_student.id is null or source_student.status not in ('active','transferred') then
    raise exception 'The source student record is not available for transfer';
  end if;

  if not exists (
    select 1 from public.schools sc
    where sc.id = request_row.destination_school_id and sc.status = 'active'
  ) then
    raise exception 'The destination school is not active';
  end if;

  if not exists (
    select 1 from public.school_classes c
    join public.academic_years y
      on y.id = c.academic_year_id and y.school_id = c.school_id
    where c.id = p_destination_class_id
      and c.school_id = request_row.destination_school_id
      and c.academic_year_id = p_destination_academic_year_id
      and c.status = 'active'
      and y.id = p_destination_academic_year_id
      and y.school_id = request_row.destination_school_id
      and y.status in ('active','planned')
  ) then
    raise exception 'Choose an active destination class and its academic year';
  end if;

  if exists (
    select 1 from public.student_transfer_requests r
    where r.student_id = request_row.student_id
      and r.destination_school_id = request_row.destination_school_id
      and r.status = 'completed'
  ) then
    raise exception 'This student has already been handed over to this school';
  end if;

  select name into source_school_name
  from public.schools where id = request_row.source_school_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'assessment',a.title,
    'assessmentType',a.assessment_type,
    'assessmentDate',a.assessment_date,
    'academicYear',y.name,
    'subject',sub.name,
    'totalMarks',a.total_marks,
    'scoreStatus',sc.score_status,
    'marks',sc.marks,
    'grade',sc.grade_code_snapshot,
    'remarks',sc.remarks,
    'publishedAt',a.published_at
  ) order by a.assessment_date,a.title,sub.name),'[]'::jsonb)
  into academic_snapshot
  from public.school_assessment_scores sc
  join public.school_assessments a
    on a.id=sc.assessment_id and a.school_id=sc.school_id
  join public.school_subjects sub
    on sub.id=a.subject_id and sub.school_id=a.school_id
  join public.academic_years y
    on y.id=a.academic_year_id and y.school_id=a.school_id
  where sc.school_id=request_row.source_school_id
    and sc.student_id=request_row.student_id
    and a.status='published';

  select coalesce(jsonb_agg(jsonb_build_object(
    'date',ses.attendance_date,
    'status',ar.status,
    'remarks',ar.remarks,
    'class',c.name,
    'stream',c.stream
  ) order by ses.attendance_date),'[]'::jsonb)
  into attendance_snapshot
  from public.attendance_records ar
  join public.attendance_sessions ses
    on ses.id=ar.session_id and ses.school_id=ar.school_id
  join public.school_classes c
    on c.id=ses.class_id and c.school_id=ses.school_id
  where ar.school_id=request_row.source_school_id
    and ar.student_id=request_row.student_id
    and ses.submitted_at is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'class',c.name,'stream',c.stream,'academicYear',y.name,
    'startDate',ce.start_date,'endDate',ce.end_date,'status',ce.status
  ) order by ce.start_date),'[]'::jsonb)
  into enrolment_snapshot
  from public.class_enrolments ce
  join public.school_classes c
    on c.id=ce.class_id and c.school_id=ce.school_id
  join public.academic_years y
    on y.id=ce.academic_year_id and y.school_id=ce.school_id
  where ce.school_id=request_row.source_school_id
    and ce.student_id=request_row.student_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'fullName',g.full_name,'phone',g.phone,'email',g.email,
    'relationship',sg.relationship,'isPrimary',sg.is_primary
  ) order by sg.is_primary desc,g.full_name),'[]'::jsonb)
  into guardians_snapshot
  from public.student_guardians sg
  join public.guardians g
    on g.id=sg.guardian_id and g.school_id=sg.school_id
  where sg.school_id=request_row.source_school_id
    and sg.student_id=request_row.student_id;

  academic_count := jsonb_array_length(academic_snapshot);
  attendance_count := jsonb_array_length(attendance_snapshot);
  guardian_total := jsonb_array_length(guardians_snapshot);

  -- Create a new tenant-owned student. The normal insert trigger allocates a
  -- fresh permanent student ID and admission number for the destination school.
  insert into public.students(
    school_id,first_name,last_name,other_names,date_of_birth,admission_date,status,
    sex,nationality,district,traditional_authority,village,residential_address,
    student_phone,student_email,previous_school,original_stage_code
  ) values (
    request_row.destination_school_id,
    source_student.first_name,source_student.last_name,source_student.other_names,
    source_student.date_of_birth,current_date,'active',
    source_student.sex,source_student.nationality,source_student.district,
    source_student.traditional_authority,source_student.village,
    source_student.residential_address,source_student.student_phone,
    source_student.student_email,
    case when nullif(btrim(source_student.previous_school),'') is null
      then source_school_name
      else source_student.previous_school || ' | ' || source_school_name end,
    source_student.original_stage_code
  ) returning id,student_id_number,admission_number
    into new_student_id,new_student_number,new_admission_number;

  -- Re-create guardian links inside the destination tenant. Guardian consent
  -- and parent portal credentials are not carried across schools.
  for guardian_row in
    select g.full_name,g.phone,g.email,sg.relationship,sg.is_primary
    from public.student_guardians sg
    join public.guardians g
      on g.id=sg.guardian_id and g.school_id=sg.school_id
    where sg.school_id=request_row.source_school_id
      and sg.student_id=request_row.student_id
  loop
    insert into public.guardians(school_id,user_id,full_name,phone,email)
    values(request_row.destination_school_id,null,guardian_row.full_name,guardian_row.phone,guardian_row.email)
    returning id into new_guardian_id;

    insert into public.student_guardians(
      school_id,student_id,guardian_id,relationship,is_primary,can_receive_sms,verified_at
    ) values (
      request_row.destination_school_id,new_student_id,new_guardian_id,
      guardian_row.relationship,guardian_row.is_primary,false,null
    );
  end loop;

  insert into public.class_enrolments(
    school_id,student_id,class_id,academic_year_id,start_date,status
  ) values (
    request_row.destination_school_id,new_student_id,p_destination_class_id,
    p_destination_academic_year_id,current_date,'active'
  );

  -- End the source enrolment and mark the original record transferred. Its
  -- invoices, receipts, payment allocations, and fee balance remain untouched.
  update public.class_enrolments
  set status='transferred',end_date=greatest(start_date,current_date),updated_at=now()
  where school_id=request_row.source_school_id
    and student_id=request_row.student_id
    and status='active';

  update public.students
  set status='transferred',updated_at=now()
  where id=request_row.student_id and school_id=request_row.source_school_id;

  update public.student_transfer_requests
  set status='completed',
      destination_student_id=new_student_id,
      destination_class_id=p_destination_class_id,
      destination_academic_year_id=p_destination_academic_year_id,
      handed_over_at=now(),
      handed_over_by=actor_profile_id,
      academic_history_snapshot=jsonb_build_object(
        'assessments',academic_snapshot,
        'attendance',attendance_snapshot,
        'enrolments',enrolment_snapshot,
        'sourceSchool',source_school_name,
        'sourceStudentIdNumber',source_student.student_id_number
      ),
      guardian_snapshot=guardians_snapshot
  where id=request_row.id;

  return query select 'completed'::text,new_student_id,new_student_number,
    new_admission_number,academic_count,attendance_count,guardian_total;
end;
$function$;

revoke all on function public.complete_student_transfer(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.complete_student_transfer(text,uuid,uuid) to authenticated;
