-- Keep the parent-facing finance summary aligned with the invoice ledger and receipt UI.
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
    where st.id=p_student_id and st.school_id=p_school_id and st.status='active'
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

revoke all on function private.parent_finance_snapshot(uuid,uuid) from public,anon,authenticated,service_role;

-- Expose only published assessment results to the verified student-parent portal session.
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
            'grade',grade.grade_code,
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

revoke all on function public.get_parent_portal_session(text) from public,anon,authenticated;
grant execute on function public.get_parent_portal_session(text) to service_role;
