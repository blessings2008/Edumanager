-- Atomic staff-side draft invoice creation.
-- Repository-only migration; do not apply to production without explicit approval.

create sequence if not exists public.fee_invoice_number_seq;
revoke all on sequence public.fee_invoice_number_seq from public, anon, authenticated;

create or replace function public.create_fee_invoice_draft(
  p_school_id uuid,
  p_student_id uuid,
  p_academic_year_id uuid,
  p_due_date date default null,
  p_notes text default '',
  p_lines jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  invoice_id uuid;
  invoice_number text;
  line_item jsonb;
  line_description text;
  line_quantity numeric(12,3);
  line_amount numeric(14,2);
  line_category_id uuid;
  line_structure_id uuid;
  inserted_lines integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;

  select u.id into actor_user_id
  from public.users u
  where u.auth_user_id = auth.uid() and u.status = 'active';

  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to create fee invoices';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 50 then
    raise exception 'An invoice must contain between 1 and 50 line items';
  end if;

  select s.currency_code into school_currency
  from public.schools s
  where s.id = p_school_id and s.status = 'active';

  if school_currency is null then raise exception 'An active school is required'; end if;

  if not exists (
    select 1 from public.students s
    where s.id = p_student_id and s.school_id = p_school_id and s.status = 'active'
  ) then raise exception 'An active student in this school is required'; end if;

  if not exists (
    select 1 from public.academic_years y
    where y.id = p_academic_year_id and y.school_id = p_school_id
      and y.status in ('planned','active')
  ) then raise exception 'An available academic year in this school is required'; end if;

  invoice_number := 'INV-' || to_char(current_date, 'YYYY') || '-'
    || lpad(nextval('public.fee_invoice_number_seq')::text, 8, '0');

  insert into public.student_invoices(
    school_id, student_id, academic_year_id, invoice_number,
    due_date, status, currency_code, notes, created_by
  ) values (
    p_school_id, p_student_id, p_academic_year_id, invoice_number,
    p_due_date, 'draft', school_currency, coalesce(nullif(btrim(p_notes), ''), ''), actor_user_id
  ) returning id into invoice_id;

  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(line_item) <> 'object' then
      raise exception 'Each invoice line must be an object';
    end if;
    line_description := btrim(coalesce(line_item->>'description', ''));
    line_quantity := coalesce(nullif(line_item->>'quantity','')::numeric, 1);
    line_amount := nullif(line_item->>'unitAmount','')::numeric;
    line_category_id := nullif(line_item->>'categoryId','')::uuid;
    line_structure_id := nullif(line_item->>'feeStructureId','')::uuid;

    if length(line_description) < 2 or length(line_description) > 200
      or line_quantity <= 0 or line_quantity <> round(line_quantity, 3)
      or line_amount is null or line_amount < 0 or line_amount <> round(line_amount, 2) then
      raise exception 'An invoice line contains invalid description, quantity or amount';
    end if;

    if line_category_id is not null and not exists (
      select 1 from public.fee_categories c
      where c.id=line_category_id and c.school_id=p_school_id and c.is_active=true
    ) then
      raise exception 'An active fee category in this school is required';
    end if;

    if line_structure_id is not null and not exists (
      select 1 from public.fee_structures fs
      where fs.id=line_structure_id and fs.school_id=p_school_id
        and fs.academic_year_id=p_academic_year_id and fs.category_id=line_category_id
        and fs.amount=line_amount and fs.status='active'
        and (
          fs.class_id is null or exists (
            select 1 from public.class_enrolments ce
            where ce.school_id=p_school_id and ce.student_id=p_student_id
              and ce.class_id=fs.class_id and ce.academic_year_id=p_academic_year_id
              and ce.status='active'
          )
        )
    ) then
      raise exception 'The selected fee structure is not active or does not apply to this student';
    end if;

    insert into public.student_invoice_lines(
      school_id, invoice_id, category_id, fee_structure_id,
      description, quantity, unit_amount
    ) values (
      p_school_id, invoice_id, line_category_id, line_structure_id,
      line_description, line_quantity, line_amount
    );
    inserted_lines := inserted_lines + 1;
  end loop;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_invoice.draft_created','student_invoice',invoice_id,
    jsonb_build_object('invoice_number',invoice_number,'student_id',p_student_id,
      'academic_year_id',p_academic_year_id,'line_count',inserted_lines,'currency_code',school_currency));

  return jsonb_build_object('invoice_id',invoice_id,'invoice_number',invoice_number,
    'status','draft','currency_code',school_currency,'line_count',inserted_lines);
end;
$function$;

revoke all on function public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) from public, anon;
grant execute on function public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb) to authenticated;
