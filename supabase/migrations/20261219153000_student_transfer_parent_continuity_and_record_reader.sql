
-- A transferred student's original-school parent account remains usable for
-- that school's historic fee ledger. Destination guardians must receive new
-- credentials; no parent access code or session is copied to the new school.
create or replace function public.set_parent_pin(
  p_student_id_number text,
  p_activation_hash text,
  p_pin_hash text,
  p_attempt_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  attempt_row public.parent_portal_attempts%rowtype;
  matched_code_id uuid;
  next_attempts integer;
begin
  if p_student_id_number is null or length(btrim(p_student_id_number)) < 1
    or length(btrim(p_student_id_number)) > 80
    or p_activation_hash is null or p_activation_hash !~ '^[0-9a-f]{64}$'
    or p_pin_hash is null or p_pin_hash !~ '^[0-9a-f]{64}$'
    or p_attempt_key is null or p_attempt_key !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  insert into public.parent_portal_attempts(attempt_key)
  values (p_attempt_key)
  on conflict (attempt_key) do nothing;

  select * into attempt_row
  from public.parent_portal_attempts
  where attempt_key = p_attempt_key
  for update;

  if attempt_row.blocked_until is not null and attempt_row.blocked_until > now() then
    return false;
  end if;

  if attempt_row.window_started_at < now() - interval '15 minutes' then
    update public.parent_portal_attempts
    set attempts = 0, window_started_at = now(), blocked_until = null, updated_at = now()
    where attempt_key = p_attempt_key;
  end if;

  select pac.id into matched_code_id
  from public.parent_access_codes pac
  join public.students s on s.id = pac.student_id and s.school_id = pac.school_id
  join public.student_guardians sg on sg.student_id = s.id
    and sg.guardian_id = pac.guardian_id and sg.school_id = s.school_id
  join public.guardians g on g.id = sg.guardian_id and g.school_id = sg.school_id
  join public.schools sc on sc.id = s.school_id
  where s.student_id_number = btrim(p_student_id_number)
    and s.status in ('active','transferred')
    and g.id = pac.guardian_id
    and sc.status = 'active'
    and pac.status = 'active'
    and pac.code_hash = p_activation_hash
  limit 1
  for update of pac;

  if matched_code_id is null then
    update public.parent_portal_attempts
    set attempts = case
          when window_started_at < now() - interval '15 minutes' then 1
          else attempts + 1
        end,
        window_started_at = case
          when window_started_at < now() - interval '15 minutes' then now()
          else window_started_at
        end,
        blocked_until = case
          when (case when window_started_at < now() - interval '15 minutes' then 1 else attempts + 1 end) >= 5
            then now() + interval '15 minutes'
          else null
        end,
        updated_at = now()
    where attempt_key = p_attempt_key;
    return false;
  end if;

  update public.parent_access_codes
  set code_hash = p_pin_hash, last_used_at = now()
  where id = matched_code_id and status = 'active';

  update public.parent_portal_attempts
  set attempts = 0, blocked_until = null, window_started_at = now(), updated_at = now()
  where attempt_key = p_attempt_key;

  return true;
end;
$function$;

create or replace function public.verify_parent_access(
  p_student_id_number text,
  p_code_hash text,
  p_attempt_key text,
  p_session_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  attempt_row public.parent_portal_attempts%rowtype;
  matched_code public.parent_access_codes%rowtype;
  student_row record;
begin
  if p_student_id_number is null or length(trim(p_student_id_number)) < 1
    or length(trim(p_student_id_number)) > 80
    or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
    or p_attempt_key is null or p_attempt_key !~ '^[0-9a-f]{64}$'
    or p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('verified', false, 'limited', false);
  end if;

  insert into public.parent_portal_attempts(attempt_key)
  values (p_attempt_key)
  on conflict (attempt_key) do nothing;

  select * into attempt_row
  from public.parent_portal_attempts
  where attempt_key = p_attempt_key
  for update;

  if attempt_row.blocked_until is not null and attempt_row.blocked_until > now() then
    return jsonb_build_object('verified', false, 'limited', true);
  end if;

  if attempt_row.window_started_at < now() - interval '15 minutes' then
    update public.parent_portal_attempts
    set attempts = 0, window_started_at = now(), blocked_until = null, updated_at = now()
    where attempt_key = p_attempt_key;
  end if;

  select pac.* into matched_code
  from public.parent_access_codes pac
  join public.students s on s.id = pac.student_id and s.school_id = pac.school_id
  join public.student_guardians sg on sg.student_id = s.id and sg.guardian_id = pac.guardian_id and sg.school_id = s.school_id
  join public.guardians g on g.id = sg.guardian_id and g.school_id = sg.school_id
  join public.schools sc on sc.id = s.school_id
  where s.student_id_number = trim(p_student_id_number)
    and s.status in ('active','transferred')
    and g.id = pac.guardian_id
    and sc.status = 'active'
    and pac.status = 'active'
    and pac.code_hash = p_code_hash
  limit 1;

  if matched_code.id is null then
    update public.parent_portal_attempts
    set attempts = case
          when window_started_at < now() - interval '15 minutes' then 1
          else attempts + 1
        end,
        window_started_at = case
          when window_started_at < now() - interval '15 minutes' then now()
          else window_started_at
        end,
        blocked_until = case
          when (case when window_started_at < now() - interval '15 minutes' then 1 else attempts + 1 end) >= 5
            then now() + interval '15 minutes'
          else null
        end,
        updated_at = now()
    where attempt_key = p_attempt_key;
    return jsonb_build_object('verified', false, 'limited',
      (select blocked_until is not null and blocked_until > now()
       from public.parent_portal_attempts where attempt_key = p_attempt_key));
  end if;

  select s.id, s.school_id, s.student_id_number,
         concat_ws(' ', nullif(s.first_name,''), nullif(s.other_names,''), nullif(s.last_name,'')) as full_name,
         sc.name as school_name
  into student_row
  from public.students s
  join public.schools sc on sc.id = s.school_id
  where s.id = matched_code.student_id and s.school_id = matched_code.school_id;

  insert into public.parent_portal_sessions(
    access_code_id, school_id, student_id, guardian_id, token_hash, expires_at
  ) values (
    matched_code.id, matched_code.school_id, matched_code.student_id,
    matched_code.guardian_id, p_session_hash, now() + interval '8 hours'
  );

  update public.parent_access_codes set last_used_at = now() where id = matched_code.id;
  update public.parent_portal_attempts
  set attempts = 0, blocked_until = null, window_started_at = now(), updated_at = now()
  where attempt_key = p_attempt_key;

  return jsonb_build_object(
    'verified', true,
    'student', jsonb_build_object(
      'name', student_row.full_name,
      'studentIdNumber', student_row.student_id_number,
      'schoolName', student_row.school_name
    ),
    'fees', jsonb_build_object(
      'currency', 'MWK',
      'outstanding', null,
      'totalPaid', null,
      'payments', '[]'::jsonb,
      'available', false
    ),
    'results', '[]'::jsonb,
    'resultsAvailable', false
  );
end;
$function$;

create or replace function private.parent_finance_snapshot(p_school_id uuid, p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  school_currency text;
  billed_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding_total numeric(14,2);
  invoice_history jsonb;
  payment_history jsonb;
begin
  select s.currency_code into school_currency
  from public.schools s
  where s.id=p_school_id and s.status='active';

  if school_currency is null or not exists (
    select 1 from public.students st
    where st.id=p_student_id and st.school_id=p_school_id and st.status in ('active','transferred')
  ) then
    return jsonb_build_object(
      'currency',coalesce(school_currency,'MWK'),
      'totalBilled',null,'totalPaid',null,'outstanding',null,
      'available',false,'invoices','[]'::jsonb,'payments','[]'::jsonb
    );
  end if;

  select coalesce(sum(b.invoice_total),0),
         coalesce(sum(b.paid_total),0),
         coalesce(sum(greatest(b.outstanding_balance,0)),0)
  into billed_total,paid_total,outstanding_total
  from public.student_invoice_balances b
  where b.school_id=p_school_id and b.student_id=p_student_id and b.status='issued';

  select coalesce(jsonb_agg(jsonb_build_object(
    'invoiceNumber',b.invoice_number,
    'issueDate',b.issue_date,
    'dueDate',b.due_date,
    'total',b.invoice_total,
    'paid',b.paid_total,
    'outstanding',greatest(b.outstanding_balance,0),
    'currency',b.currency_code
  ) order by b.issue_date desc,b.invoice_number desc),'[]'::jsonb)
  into invoice_history
  from public.student_invoice_balances b
  where b.school_id=p_school_id and b.student_id=p_student_id and b.status='issued';

  select coalesce(jsonb_agg(jsonb_build_object(
    'receiptNumber',p.receipt_number,
    'reference',p.receipt_number,
    'date',p.paid_at,
    'paidAt',p.paid_at,
    'amount',a.amount,
    'method',p.payment_method,
    'description','Fee payment for invoice ' || i.invoice_number
  ) order by p.paid_at desc,p.created_at desc),'[]'::jsonb)
  into payment_history
  from public.fee_payment_allocations a
  join public.fee_payments p
    on p.id=a.payment_id and p.school_id=a.school_id and p.status='confirmed'
  join public.student_invoices i
    on i.id=a.invoice_id and i.school_id=a.school_id and i.status='issued'
  where a.school_id=p_school_id and i.student_id=p_student_id;

  return jsonb_build_object(
    'currency',school_currency,
    'totalBilled',billed_total,
    'totalPaid',paid_total,
    'outstanding',outstanding_total,
    'available',true,
    'invoices',invoice_history,
    'payments',payment_history
  );
end;
$function$;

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

revoke all on function public.set_parent_pin(text,text,text,text) from public,anon,authenticated;
grant execute on function public.set_parent_pin(text,text,text,text) to service_role;
revoke all on function public.verify_parent_access(text,text,text,text) from public,anon,authenticated;
grant execute on function public.verify_parent_access(text,text,text,text) to service_role;
revoke all on function private.parent_finance_snapshot(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.get_parent_portal_session(text) from public,anon,authenticated;
grant execute on function public.get_parent_portal_session(text) to service_role;

create or replace function public.accept_student_transfer(p_transfer_code text)
returns table(
  student_id_number text,
  student_name text,
  source_school_name text,
  transfer_status text
)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  actor_id uuid := auth.uid();
  actor_profile_id uuid;
  request_row public.student_transfer_requests%rowtype;
begin
  if actor_id is null then raise exception 'Authentication is required'; end if;

  select u.id into actor_profile_id
  from public.users u
  where u.auth_user_id = actor_id and u.status = 'active';

  if actor_profile_id is null then
    raise exception 'An active EduManager profile is required';
  end if;

  select *
  into request_row
  from public.student_transfer_requests r
  where r.transfer_code = upper(btrim(p_transfer_code))
  for update;

  if request_row.id is null then
    raise exception 'Transfer reference was not found';
  end if;

  if not exists (
    select 1
    from public.school_memberships m
    where m.user_id = actor_profile_id
      and m.school_id = request_row.destination_school_id
      and m.status = 'active'
      and m.role in ('school_owner', 'school_admin')
  ) or not private.has_school_permission(request_row.destination_school_id, 'students:write') then
    raise exception 'Only school owners or administrators with student write permission can accept this transfer';
  end if;

  if request_row.status not in ('pending','accepted','completed') then
    raise exception 'This transfer request is no longer pending';
  end if;

  if request_row.status = 'pending' and request_row.expires_at <= now() then
    update public.student_transfer_requests
    set status = 'expired'
    where id = request_row.id;

    -- Return an explicit expired result instead of raising after the UPDATE.
    -- An exception would roll back the status change in PostgreSQL.
    return query
    select s.student_id_number,
           concat_ws(' ', s.first_name, s.other_names, s.last_name),
           source.name,
           'expired'::text
    from public.students s
    join public.schools source on source.id = request_row.source_school_id
    where s.id = request_row.student_id;
    return;
  end if;

  if request_row.status = 'pending' then
    update public.student_transfer_requests
    set status = 'accepted',
        accepted_by = actor_profile_id,
        accepted_at = now()
    where id = request_row.id;
    request_row.status := 'accepted';
  end if;

  return query
  select s.student_id_number,
         concat_ws(' ', s.first_name, s.other_names, s.last_name),
         source.name,
         request_row.status
  from public.students s
  join public.schools source on source.id = request_row.source_school_id
  where s.id = request_row.student_id;
end;
$function$;

create or replace function public.get_student_transfer_handover(p_transfer_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_profile_id uuid;
  transfer_row public.student_transfer_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_profile_id
  from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_profile_id is null then raise exception 'An active EduManager profile is required'; end if;

  select * into transfer_row
  from public.student_transfer_requests r
  where r.transfer_code=upper(btrim(p_transfer_code))
  for share;

  if transfer_row.id is null or transfer_row.status <> 'completed' then
    raise exception 'Completed transfer records were not found';
  end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.user_id=actor_profile_id
      and m.school_id=transfer_row.destination_school_id
      and m.status='active'
      and m.role in ('school_owner','school_admin')
  ) or not (
    private.has_school_permission(transfer_row.destination_school_id,'students:read')
    or private.has_school_permission(transfer_row.destination_school_id,'students:write')
  ) then
    raise exception 'You are not authorised to view these transferred records';
  end if;

  return jsonb_build_object(
    'transferId',transfer_row.id,
    'status',transfer_row.status,
    'handedOverAt',transfer_row.handed_over_at,
    'destinationStudentId',transfer_row.destination_student_id,
    'destinationStudentIdNumber',(select s.student_id_number from public.students s where s.id=transfer_row.destination_student_id and s.school_id=transfer_row.destination_school_id),
    'destinationAdmissionNumber',(select s.admission_number from public.students s where s.id=transfer_row.destination_student_id and s.school_id=transfer_row.destination_school_id),
    'academicHistory',transfer_row.academic_history_snapshot,
    'guardians',transfer_row.guardian_snapshot,
    'financialRecordsTransferred',false
  );
end;
$function$;
revoke all on function public.get_student_transfer_handover(text) from public,anon,authenticated,service_role;
grant execute on function public.get_student_transfer_handover(text) to authenticated;
