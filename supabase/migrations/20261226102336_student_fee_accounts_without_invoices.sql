-- Replace per-student invoice generation with direct student fee balances.
-- Historical invoices and their payment allocations remain untouched and readable.

alter table public.fee_payments
  add column account_student_id uuid,
  add column account_academic_year_id uuid;
alter table public.fee_payments
  add constraint fee_payments_account_student_fk
    foreign key (school_id,account_student_id) references public.students(school_id,id) on delete restrict,
  add constraint fee_payments_account_year_fk
    foreign key (school_id,account_academic_year_id) references public.academic_years(school_id,id) on delete restrict;
create index fee_payments_school_account_student_idx
  on public.fee_payments(school_id,account_student_id,account_academic_year_id,paid_at desc)
  where account_student_id is not null;

create table public.student_fee_charges (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  student_id uuid not null,
  academic_year_id uuid not null,
  class_id uuid not null,
  package_id uuid not null,
  package_item_id uuid not null,
  category_id uuid not null,
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  due_date date,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint student_fee_charges_school_student_fk foreign key (school_id,student_id)
    references public.students(school_id,id) on delete restrict,
  constraint student_fee_charges_school_year_fk foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint student_fee_charges_school_package_fk foreign key (school_id,package_id)
    references public.fee_packages(school_id,id) on delete restrict,
  constraint student_fee_charges_school_item_fk foreign key (school_id,package_item_id)
    references public.fee_package_items(school_id,id) on delete restrict,
  constraint student_fee_charges_school_category_fk foreign key (school_id,category_id)
    references public.fee_categories(school_id,id) on delete restrict,
  constraint student_fee_charges_package_student_item_unique unique (package_id,student_id,package_item_id),
  constraint student_fee_charges_school_id_unique unique (school_id,id)
);

create table public.fee_payment_account_allocations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  payment_id uuid not null,
  student_id uuid not null,
  academic_year_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  constraint fee_payment_account_allocations_school_payment_fk foreign key (school_id,payment_id)
    references public.fee_payments(school_id,id) on delete restrict,
  constraint fee_payment_account_allocations_school_student_fk foreign key (school_id,student_id)
    references public.students(school_id,id) on delete restrict,
  constraint fee_payment_account_allocations_school_year_fk foreign key (school_id,academic_year_id)
    references public.academic_years(school_id,id) on delete restrict,
  constraint fee_payment_account_allocations_payment_year_unique unique (payment_id,academic_year_id),
  constraint fee_payment_account_allocations_school_id_unique unique (school_id,id)
);

create index student_fee_charges_account_idx
  on public.student_fee_charges(school_id,student_id,academic_year_id);
create index fee_payment_account_allocations_account_idx
  on public.fee_payment_account_allocations(school_id,student_id,academic_year_id);

alter table public.student_fee_charges enable row level security;
alter table public.fee_payment_account_allocations enable row level security;
create policy student_fee_charges_school_read on public.student_fee_charges
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy fee_payment_account_allocations_school_read on public.fee_payment_account_allocations
  for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
revoke insert,update,delete on public.student_fee_charges,public.fee_payment_account_allocations
  from public,anon,authenticated;

create or replace view public.student_fee_account_balances
with (security_invoker = true) as
select
  c.school_id,
  c.student_id,
  c.academic_year_id,
  c.currency_code,
  min(c.due_date) as due_date,
  coalesce(sum(c.amount),0)::numeric(14,2) as charged_total,
  coalesce((
    select sum(a.amount)
    from public.fee_payment_account_allocations a
    join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
    where a.school_id=c.school_id and a.student_id=c.student_id
      and a.academic_year_id=c.academic_year_id and p.status='confirmed'
  ),0)::numeric(14,2) as paid_total,
  (coalesce(sum(c.amount),0) - coalesce((
    select sum(a.amount)
    from public.fee_payment_account_allocations a
    join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
    where a.school_id=c.school_id and a.student_id=c.student_id
      and a.academic_year_id=c.academic_year_id and p.status='confirmed'
  ),0))::numeric(14,2) as outstanding_balance
from public.student_fee_charges c
group by c.school_id,c.student_id,c.academic_year_id,c.currency_code;

grant select on public.student_fee_charges,public.fee_payment_account_allocations to authenticated;
grant select on public.student_fee_account_balances to authenticated;

-- The package now creates one charge per mandatory item per enrolled student.
-- No invoice records are created by this workflow.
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
  student_count integer := 0;
  charge_count integer := 0;
  student_row record;
  package_item record;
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
    select distinct s.id as student_id, ce.class_id
    from public.class_enrolments ce
    join public.students s on s.id=ce.student_id and s.school_id=ce.school_id
    where ce.school_id=p_school_id and ce.academic_year_id=p_academic_year_id
      and ce.status='active' and s.status='active'
      and (p_class_id is null or ce.class_id=p_class_id)
    order by s.id,ce.class_id
  loop
    for package_item in
      select i.* from public.fee_package_items i
      where i.school_id=p_school_id and i.package_id=package_id and i.is_mandatory
      order by i.position
    loop
      insert into public.student_fee_charges(
        school_id,student_id,academic_year_id,class_id,package_id,package_item_id,
        category_id,description,amount,currency_code,due_date,created_by
      ) values (
        p_school_id,student_row.student_id,p_academic_year_id,student_row.class_id,
        package_id,package_item.id,package_item.category_id,package_item.name,
        package_item.amount,school_currency,p_due_date,actor_user_id
      ) on conflict(package_id,student_id,package_item_id) do nothing;
      if found then charge_count:=charge_count+1; end if;
    end loop;
    student_count:=student_count+1;
  end loop;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_package.created','fee_package',package_id,
    jsonb_build_object('name',btrim(p_name),'academic_year_id',p_academic_year_id,
      'academic_term_id',p_academic_term_id,'class_id',p_class_id,'item_count',item_count,
      'student_count',student_count,'charge_count',charge_count,'currency_code',school_currency));

  return jsonb_build_object('package_id',package_id,'name',btrim(p_name),
    'item_count',item_count,'student_count',student_count,'charge_count',charge_count,
    'currency_code',school_currency,'status','active');
end;
$function$;

-- Students enrolled after a package is created receive the same mandatory charges.
create or replace function public.assign_active_class_fee_packages_to_enrolment()
returns trigger
language plpgsql
security definer
set search_path = public,pg_temp
as $function$
declare
  school_currency char(3);
begin
  if new.status <> 'active' then return new; end if;
  select s.currency_code into school_currency
  from public.schools s where s.id=new.school_id and s.status='active';
  if school_currency is null then return new; end if;

  insert into public.student_fee_charges(
    school_id,student_id,academic_year_id,class_id,package_id,package_item_id,
    category_id,description,amount,currency_code,due_date,created_by
  )
  select p.school_id,new.student_id,p.academic_year_id,new.class_id,p.id,i.id,
    i.category_id,i.name,i.amount,school_currency,p.due_date,p.created_by
  from public.fee_packages p
  join public.fee_package_items i on i.school_id=p.school_id and i.package_id=p.id
  where p.school_id=new.school_id and p.academic_year_id=new.academic_year_id
    and p.status='active' and i.is_mandatory
    and (p.class_id is null or p.class_id=new.class_id)
  on conflict(package_id,student_id,package_item_id) do nothing;
  return new;
end;
$function$;

create trigger class_enrolments_assign_fee_packages
  after insert or update of status,class_id,academic_year_id on public.class_enrolments
  for each row execute function public.assign_active_class_fee_packages_to_enrolment();

-- Payments are receipts against a student's academic-year account, not invoices.
create or replace function public.record_fee_account_payment(
  p_school_id uuid,
  p_student_id uuid,
  p_academic_year_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_reference text default '',
  p_payer_name text default '',
  p_paid_at timestamptz default now(),
  p_notes text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public,private,auth,pg_temp
as $function$
declare
  actor_user_id uuid;
  account_row record;
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','airtel_money','mpamba','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_student_id::text||':'||p_academic_year_id::text,0));
  select c.school_id,c.student_id,c.academic_year_id,c.currency_code,
    coalesce(sum(c.amount),0)::numeric(14,2) as charged_total
  into account_row
  from public.student_fee_charges c
  where c.school_id=p_school_id and c.student_id=p_student_id
    and c.academic_year_id=p_academic_year_id
  group by c.school_id,c.student_id,c.academic_year_id,c.currency_code;
  if account_row.student_id is null then
    raise exception 'No fee balance exists for this student and academic year';
  end if;
  select account_row.charged_total-coalesce(sum(a.amount),0) into outstanding
  from public.fee_payment_account_allocations a
  join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
  where a.school_id=p_school_id and a.student_id=p_student_id
    and a.academic_year_id=p_academic_year_id and p.status='confirmed';
  outstanding:=coalesce(outstanding,account_row.charged_total);
  if outstanding<=0 or p_amount>outstanding then
    raise exception 'Payment exceeds the student''s outstanding fee balance';
  end if;

  loop
    receipt:='EDU-'||to_char(coalesce(p_paid_at,now()),'YYYY')||'-'||private.random_numeric_code(8);
    exit when not exists(select 1 from public.fee_payments p
      where p.school_id=p_school_id and p.receipt_number=receipt);
  end loop;

  insert into public.fee_payments(
    school_id,receipt_number,amount,currency_code,payment_method,payer_name,
    reference,notes,paid_at,recorded_by,account_student_id,account_academic_year_id
  ) values (
    p_school_id,receipt,p_amount,account_row.currency_code,p_payment_method,
    coalesce(nullif(btrim(p_payer_name),''),''),coalesce(nullif(btrim(p_reference),''),''),
    coalesce(nullif(btrim(p_notes),''),''),coalesce(p_paid_at,now()),actor_user_id,
    p_student_id,p_academic_year_id
  ) returning id into payment_id;

  insert into public.fee_payment_account_allocations(
    school_id,payment_id,student_id,academic_year_id,amount
  ) values(p_school_id,payment_id,p_student_id,p_academic_year_id,p_amount);

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_payment.recorded','fee_payment',payment_id,
    jsonb_build_object('student_id',p_student_id,'academic_year_id',p_academic_year_id,
      'amount',p_amount,'currency_code',account_row.currency_code,
      'payment_method',p_payment_method,'receipt_number',receipt));

  return jsonb_build_object('payment_id',payment_id,'receipt_number',receipt,
    'amount',p_amount,'currency_code',account_row.currency_code,
    'outstanding_balance',outstanding-p_amount);
end;
$function$;

revoke all on function public.record_fee_account_payment(uuid,uuid,uuid,numeric,text,text,text,timestamptz,text) from public,anon;
grant execute on function public.record_fee_account_payment(uuid,uuid,uuid,numeric,text,text,text,timestamptz,text) to authenticated;
revoke all on function public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) from public,anon;
grant execute on function public.create_class_fee_package(uuid,uuid,uuid,uuid,text,date,jsonb) to authenticated;
