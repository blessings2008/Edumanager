-- Class-based fee packages with atomic invoice generation.
-- A package is reusable for one academic year/term and optional class.
-- Only mandatory items are invoiced automatically; optional items remain in the package catalogue.

create table public.fee_packages (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  academic_year_id uuid not null,
  academic_term_id uuid,
  class_id uuid,
  name text not null,
  due_date date,
  status text not null default 'active' check (status in ('active','archived')),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint fee_packages_name_nonblank check (length(btrim(name)) between 2 and 120),
  constraint fee_packages_school_id_unique unique (school_id,id),
  constraint fee_packages_school_year_fk foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint fee_packages_school_class_year_fk foreign key (school_id,class_id,academic_year_id)
    references public.school_classes(school_id,id,academic_year_id) on delete restrict,
  constraint fee_packages_school_term_fk foreign key (school_id,academic_term_id)
    references public.academic_terms(school_id,id) on delete restrict
);

create table public.fee_package_items (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  package_id uuid not null,
  category_id uuid not null,
  name text not null,
  amount numeric(14,2) not null check (amount > 0),
  is_mandatory boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  constraint fee_package_items_name_nonblank check (length(btrim(name)) between 2 and 120),
  constraint fee_package_items_school_package_fk foreign key (school_id,package_id)
    references public.fee_packages(school_id,id) on delete restrict,
  constraint fee_package_items_school_category_fk foreign key (school_id,category_id)
    references public.fee_categories(school_id,id) on delete restrict,
  constraint fee_package_items_school_id_unique unique (school_id,id)
);

create table public.fee_package_invoices (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  package_id uuid not null,
  student_id uuid not null,
  invoice_id uuid not null,
  created_at timestamptz not null default now(),
  constraint fee_package_invoices_school_package_fk foreign key (school_id,package_id)
    references public.fee_packages(school_id,id) on delete restrict,
  constraint fee_package_invoices_school_student_fk foreign key (school_id,student_id)
    references public.students(school_id,id) on delete restrict,
  constraint fee_package_invoices_school_invoice_fk foreign key (school_id,invoice_id)
    references public.student_invoices(school_id,id) on delete restrict,
  constraint fee_package_invoices_student_unique unique (package_id,student_id),
  constraint fee_package_invoices_school_id_unique unique (school_id,id)
);

create index fee_packages_school_year_class_idx
  on public.fee_packages(school_id,academic_year_id,class_id,status);
create index fee_package_items_package_idx
  on public.fee_package_items(school_id,package_id,position);
create index fee_package_invoices_package_idx
  on public.fee_package_invoices(school_id,package_id,student_id);

alter table public.fee_packages enable row level security;
alter table public.fee_package_items enable row level security;
alter table public.fee_package_invoices enable row level security;

create policy fee_packages_school_read on public.fee_packages
  for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
create policy fee_package_items_school_read on public.fee_package_items
  for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
create policy fee_package_invoices_school_read on public.fee_package_invoices
  for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));

revoke insert,update,delete on public.fee_packages,public.fee_package_items,public.fee_package_invoices
  from public,anon,authenticated;

create or replace function public.create_class_fee_package(
  p_school_id uuid,
  p_academic_year_id uuid,
  p_academic_term_id uuid,
  p_class_id uuid,
  p_name text,
  p_due_date date,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  school_currency char(3);
  package_id uuid;
  item jsonb;
  item_category uuid;
  item_name text;
  item_amount numeric(14,2);
  item_mandatory boolean;
  item_position integer := 0;
  item_count integer := 0;
  invoice_count integer := 0;
  student_row record;
  invoice_id uuid;
  invoice_number text;
  line_count integer;
  package_total numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to create class fee packages';
  end if;

  select s.currency_code into school_currency from public.schools s
    where s.id=p_school_id and s.status='active';
  if school_currency is null then raise exception 'An active school is required'; end if;

  if not exists(select 1 from public.academic_years y
    where y.id=p_academic_year_id and y.school_id=p_school_id and y.status in ('planned','active')) then
    raise exception 'An available academic year in this school is required';
  end if;
  if p_academic_term_id is not null and not exists(select 1 from public.academic_terms t
    where t.id=p_academic_term_id and t.school_id=p_school_id and t.academic_year_id=p_academic_year_id) then
    raise exception 'The selected term does not belong to this academic year';
  end if;
  if p_class_id is not null and not exists(select 1 from public.school_classes c
    where c.id=p_class_id and c.school_id=p_school_id and c.academic_year_id=p_academic_year_id) then
    raise exception 'The selected class does not belong to this academic year';
  end if;
  if length(btrim(coalesce(p_name,''))) not between 2 and 120 then
    raise exception 'Enter a valid fee package name';
  end if;
  if p_items is null or jsonb_typeof(p_items)<>'array'
    or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>50 then
    raise exception 'A fee package must contain between 1 and 50 items';
  end if;

  insert into public.fee_packages(school_id,academic_year_id,academic_term_id,class_id,name,due_date,created_by)
  values(p_school_id,p_academic_year_id,p_academic_term_id,p_class_id,btrim(p_name),p_due_date,actor_user_id)
  returning id into package_id;

  for item in select value from jsonb_array_elements(p_items)
  loop
    item_category := nullif(item->>'categoryId','')::uuid;
    item_name := btrim(coalesce(item->>'name',''));
    item_amount := nullif(item->>'amount','')::numeric;
    item_mandatory := coalesce((item->>'isMandatory')::boolean,true);
    if jsonb_typeof(item)<>'object' or item_category is null
      or length(item_name) not between 2 and 120
      or item_amount is null or item_amount<=0 or item_amount<>round(item_amount,2) then
      raise exception 'A fee package item contains invalid category, name or amount';
    end if;
    if not exists(select 1 from public.fee_categories c
      where c.id=item_category and c.school_id=p_school_id and c.is_active) then
      raise exception 'Every package item must use an active fee category in this school';
    end if;
    insert into public.fee_package_items(school_id,package_id,category_id,name,amount,is_mandatory,position)
    values(p_school_id,package_id,item_category,item_name,item_amount,item_mandatory,item_position);
    item_position := item_position+1;
    item_count := item_count+1;
  end loop;

  if not exists(select 1 from public.fee_package_items i
    where i.school_id=p_school_id and i.package_id=package_id and i.is_mandatory) then
    raise exception 'At least one item must be mandatory so student balances can be created';
  end if;

  for student_row in
    select distinct s.id as student_id
    from public.class_enrolments ce
    join public.students s on s.id=ce.student_id and s.school_id=ce.school_id
    where ce.school_id=p_school_id and ce.academic_year_id=p_academic_year_id
      and ce.status='active' and s.status='active'
      and (p_class_id is null or ce.class_id=p_class_id)
    order by s.id
  loop
    if exists(select 1 from public.fee_package_invoices x
      where x.school_id=p_school_id and x.package_id=package_id and x.student_id=student_row.student_id) then
      continue;
    end if;
    invoice_number := 'INV-'||to_char(current_date,'YYYY')||'-'
      ||lpad(nextval('public.fee_invoice_number_seq')::text,8,'0');
    insert into public.student_invoices(
      school_id,student_id,academic_year_id,invoice_number,due_date,status,currency_code,notes,created_by
    ) values(
      p_school_id,student_row.student_id,p_academic_year_id,invoice_number,p_due_date,
      'draft',school_currency,'Generated from fee package: '||btrim(p_name),actor_user_id
    ) returning id into invoice_id;

    insert into public.student_invoice_lines(
      school_id,invoice_id,category_id,description,quantity,unit_amount
    )
    select p_school_id,invoice_id,i.category_id,i.name,1,i.amount
    from public.fee_package_items i
    where i.school_id=p_school_id and i.package_id=package_id and i.is_mandatory
    order by i.position;

    select count(*) into line_count from public.student_invoice_lines l
      where l.school_id=p_school_id and l.invoice_id=invoice_id;
    select coalesce(sum(l.line_total),0) into package_total from public.student_invoice_lines l
      where l.school_id=p_school_id and l.invoice_id=invoice_id;
    if line_count=0 or package_total<=0 then
      raise exception 'The package produced an invalid student invoice';
    end if;

    update public.student_invoices set status='issued',issued_at=now(),issued_by=actor_user_id,updated_at=now()
      where id=invoice_id and school_id=p_school_id;
    insert into public.fee_package_invoices(school_id,package_id,student_id,invoice_id)
      values(p_school_id,package_id,student_row.student_id,invoice_id);
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_school_id,actor_user_id,'finance.fee_invoice.issued','student_invoice',invoice_id,
        jsonb_build_object('invoice_number',invoice_number,'student_id',student_row.student_id,
          'package_id',package_id,'total_amount',package_total,'currency_code',school_currency));
    invoice_count := invoice_count+1;
  end loop;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_school_id,actor_user_id,'finance.fee_package.created','fee_package',package_id,
      jsonb_build_object('name',btrim(p_name),'academic_year_id',p_academic_year_id,
        'academic_term_id',p_academic_term_id,'class_id',p_class_id,'item_count',item_count,
        'invoice_count',invoice_count,'currency_code',school_currency));

  return jsonb_build_object('package_id',package_id,'name',btrim(p_name),
    'item_count',item_count,'invoice_count',invoice_count,'currency_code',school_currency,
    'status','active');
end;
$function$;

revoke all on function public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) from public,anon;
grant execute on function public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) to authenticated;
