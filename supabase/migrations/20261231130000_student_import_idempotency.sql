-- Idempotent row-level student imports.
-- Only a SHA-256 fingerprint and the resulting student ID are stored; no
-- imported personal data is duplicated in the import ledger.
create table public.student_import_row_receipts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  row_hash text not null check (row_hash ~ '^[0-9a-f]{64}$'),
  student_id uuid not null,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint student_import_row_receipts_school_hash_unique unique (school_id,row_hash),
  constraint student_import_row_receipts_student_fk
    foreign key (school_id,student_id)
    references public.students(school_id,id) on delete restrict
);
alter table public.student_import_row_receipts enable row level security;
revoke all on public.student_import_row_receipts from public,anon,authenticated,service_role;

create or replace function public.register_student_import_row(
  p_school_id uuid,
  p_row_hash text,
  p_student jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,pg_temp
as $function$
declare
  actor_id uuid;
  existing_student_id uuid;
  created_student_id uuid;
  existing_hash text;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'students:write') then
    raise exception 'You do not have permission to import students';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if p_row_hash is null or p_row_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'The import row fingerprint is invalid';
  end if;
  if p_student is null or jsonb_typeof(p_student)<>'object' then
    raise exception 'A valid student row is required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_row_hash,0));
  select r.student_id,r.row_hash into existing_student_id,existing_hash
  from public.student_import_row_receipts r
  where r.school_id=p_school_id and r.row_hash=p_row_hash
  for update;
  if existing_student_id is not null then
    if existing_hash is distinct from p_row_hash then
      raise exception 'This import row fingerprint is already linked to a different payload';
    end if;
    return jsonb_build_object('student_id',existing_student_id,'already_registered',true);
  end if;

  select registered.id into created_student_id
  from public.register_student(
    p_school_id,
    p_student->>'first_name',
    p_student->>'last_name',
    p_student->>'other_names',
    nullif(p_student->>'date_of_birth','')::date,
    nullif(p_student->>'admission_date','')::date,
    p_student->>'sex',
    p_student->>'nationality',
    p_student->>'district',
    p_student->>'traditional_authority',
    p_student->>'village',
    p_student->>'residential_address',
    p_student->>'student_phone',
    p_student->>'student_email',
    p_student->>'previous_school',
    p_student->>'guardian_1_name',
    p_student->>'guardian_1_relationship',
    p_student->>'guardian_1_phone',
    p_student->>'guardian_1_email',
    p_student->>'guardian_2_name',
    p_student->>'guardian_2_relationship',
    p_student->>'guardian_2_phone',
    p_student->>'guardian_2_email',
    nullif(p_student->>'class_id','')::uuid,
    nullif(p_student->>'academic_year_id','')::uuid
  ) as registered;

  if created_student_id is null then raise exception 'Student registration did not return a student record'; end if;
  insert into public.student_import_row_receipts(school_id,row_hash,student_id,created_by)
  values(p_school_id,p_row_hash,created_student_id,actor_id);

  return jsonb_build_object('student_id',created_student_id,'already_registered',false);
end;
$function$;

revoke all on function public.register_student_import_row(uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.register_student_import_row(uuid,text,jsonb) to authenticated;
