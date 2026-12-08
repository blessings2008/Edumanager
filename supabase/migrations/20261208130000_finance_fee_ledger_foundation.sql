-- Fee billing and student payment ledger foundation.
-- Repository-only migration. Do not apply to production without Founder approval.
-- Currency defaults to MWK for Malawi schools; every fee record stores its own
-- currency code so historical statements remain stable if school settings change.

alter table public.schools
  add column if not exists currency_code char(3) not null default 'MWK';
alter table public.schools
  add constraint schools_currency_code_format
  check (currency_code ~ '^[A-Z]{3}$');

create table public.fee_categories (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  code text not null,
  name text not null,
  description text not null default '',
  is_active boolean not null default true,
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fee_categories_code_nonblank check (length(btrim(code)) between 2 and 32),
  constraint fee_categories_name_nonblank check (length(btrim(name)) between 2 and 100),
  constraint fee_categories_school_code_unique unique (school_id, code),
  constraint fee_categories_school_id_unique unique (school_id, id)
);

create table public.fee_structures (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  academic_year_id uuid not null,
  class_id uuid,
  category_id uuid not null,
  name text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null default 'MWK' check (currency_code ~ '^[A-Z]{3}$'),
  due_date date,
  is_mandatory boolean not null default true,
  status text not null default 'active' check (status in ('active','inactive','archived')),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fee_structures_name_nonblank check (length(btrim(name)) between 2 and 120),
  constraint fee_structures_school_id_unique unique (school_id, id),
  constraint fee_structures_school_year_class_category_name_unique
    unique nulls not distinct (school_id, academic_year_id, class_id, category_id, name),
  constraint fee_structures_school_year_fk
    foreign key (school_id, academic_year_id)
    references public.academic_years(school_id, id) on delete restrict,
  constraint fee_structures_school_class_year_fk
    foreign key (school_id, class_id, academic_year_id)
    references public.school_classes(school_id, id, academic_year_id) on delete restrict,
  constraint fee_structures_school_category_fk
    foreign key (school_id, category_id)
    references public.fee_categories(school_id, id) on delete restrict
);

create table public.student_invoices (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  student_id uuid not null,
  academic_year_id uuid not null,
  invoice_number text not null,
  issue_date date not null default current_date,
  due_date date,
  status text not null default 'draft' check (status in ('draft','issued','void')),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  notes text not null default '',
  created_by uuid not null references public.users(id) on delete restrict,
  issued_by uuid references public.users(id) on delete restrict,
  issued_at timestamptz,
  voided_by uuid references public.users(id) on delete restrict,
  voided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint student_invoices_number_nonblank check (length(btrim(invoice_number)) between 2 and 64),
  constraint student_invoices_status_timestamps_check check (
    (status = 'draft' and issued_at is null and voided_at is null)
    or (status = 'issued' and issued_at is not null and voided_at is null)
    or (status = 'void' and issued_at is not null and voided_at is not null)
  ),
  constraint student_invoices_school_number_unique unique (school_id, invoice_number),
  constraint student_invoices_school_id_unique unique (school_id, id),
  constraint student_invoices_school_student_fk
    foreign key (school_id, student_id)
    references public.students(school_id, id) on delete restrict,
  constraint student_invoices_school_year_fk
    foreign key (school_id, academic_year_id)
    references public.academic_years(school_id, id) on delete restrict
);

create table public.student_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  invoice_id uuid not null,
  fee_structure_id uuid,
  category_id uuid,
  description text not null,
  quantity numeric(12,3) not null default 1 check (quantity > 0),
  unit_amount numeric(14,2) not null check (unit_amount >= 0),
  line_total numeric(14,2) generated always as (round(quantity * unit_amount, 2)) stored,
  created_at timestamptz not null default now(),
  constraint student_invoice_lines_description_nonblank check (length(btrim(description)) between 2 and 200),
  constraint student_invoice_lines_school_invoice_fk
    foreign key (school_id, invoice_id)
    references public.student_invoices(school_id, id) on delete restrict,
  constraint student_invoice_lines_school_structure_fk
    foreign key (school_id, fee_structure_id)
    references public.fee_structures(school_id, id) on delete restrict,
  constraint student_invoice_lines_school_category_fk
    foreign key (school_id, category_id)
    references public.fee_categories(school_id, id) on delete restrict,
  constraint student_invoice_lines_school_id_unique unique (school_id, id)
);

create table public.student_fee_adjustments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  invoice_id uuid not null,
  adjustment_type text not null check (adjustment_type in ('scholarship','discount','waiver','credit','debit')),
  amount numeric(14,2) not null check (amount > 0),
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_by uuid not null references public.users(id) on delete restrict,
  reviewed_by uuid references public.users(id) on delete restrict,
  reviewed_at timestamptz,
  review_note text not null default '',
  created_at timestamptz not null default now(),
  constraint student_fee_adjustments_reason_nonblank check (length(btrim(reason)) between 3 and 500),
  constraint student_fee_adjustments_review_state_check check (
    (status = 'pending' and reviewed_by is null and reviewed_at is null)
    or (status in ('approved','rejected') and reviewed_by is not null and reviewed_at is not null)
  ),
  constraint student_fee_adjustments_school_invoice_fk
    foreign key (school_id, invoice_id)
    references public.student_invoices(school_id, id) on delete restrict,
  constraint student_fee_adjustments_school_id_unique unique (school_id, id)
);

create table public.fee_payments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete restrict,
  receipt_number text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  payment_method text not null check (payment_method in ('cash','bank_transfer','mobile_money','cheque','other')),
  status text not null default 'confirmed' check (status in ('confirmed','reversed')),
  payer_name text not null default '',
  reference text not null default '',
  notes text not null default '',
  paid_at timestamptz not null default now(),
  recorded_by uuid not null references public.users(id) on delete restrict,
  reversed_by uuid references public.users(id) on delete restrict,
  reversed_at timestamptz,
  reversal_reason text not null default '',
  created_at timestamptz not null default now(),
  constraint fee_payments_receipt_nonblank check (length(btrim(receipt_number)) between 3 and 64),
  constraint fee_payments_status_timestamps_check check (
    (status = 'confirmed' and reversed_by is null and reversed_at is null)
    or (status = 'reversed' and reversed_by is not null and reversed_at is not null
      and length(btrim(reversal_reason)) >= 3)
  ),
  constraint fee_payments_school_receipt_unique unique (school_id, receipt_number),
  constraint fee_payments_school_id_unique unique (school_id, id)
);

create table public.fee_payment_allocations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  payment_id uuid not null,
  invoice_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  constraint fee_payment_allocations_school_payment_fk
    foreign key (school_id, payment_id)
    references public.fee_payments(school_id, id) on delete restrict,
  constraint fee_payment_allocations_school_invoice_fk
    foreign key (school_id, invoice_id)
    references public.student_invoices(school_id, id) on delete restrict,
  constraint fee_payment_allocations_payment_invoice_unique unique (payment_id, invoice_id),
  constraint fee_payment_allocations_school_id_unique unique (school_id, id)
);

create index fee_structures_school_year_class_idx
  on public.fee_structures(school_id, academic_year_id, class_id, status);
create index student_invoices_school_student_date_idx
  on public.student_invoices(school_id, student_id, issue_date desc);
create index student_invoice_lines_school_invoice_idx
  on public.student_invoice_lines(school_id, invoice_id);
create index student_fee_adjustments_school_invoice_status_idx
  on public.student_fee_adjustments(school_id, invoice_id, status);
create index fee_payments_school_paid_at_idx
  on public.fee_payments(school_id, paid_at desc);
create index fee_payment_allocations_school_invoice_idx
  on public.fee_payment_allocations(school_id, invoice_id);

create sequence public.fee_receipt_number_seq;
revoke all on sequence public.fee_receipt_number_seq from public, anon, authenticated;

create trigger fee_categories_set_updated_at
  before update on public.fee_categories
  for each row execute function public.set_updated_at();
create trigger fee_structures_set_updated_at
  before update on public.fee_structures
  for each row execute function public.set_updated_at();
create trigger student_invoices_set_updated_at
  before update on public.student_invoices
  for each row execute function public.set_updated_at();

-- Invoice lines become immutable as soon as the invoice is issued.
create or replace function private.guard_draft_invoice_line()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  invoice_status text;
  target_school uuid;
  target_invoice uuid;
begin
  if tg_op in ('UPDATE','DELETE') then
    select status into invoice_status
    from public.student_invoices
    where school_id = old.school_id and id = old.invoice_id
    for update;
    if invoice_status is distinct from 'draft' then
      raise exception 'Invoice lines can only be changed while the invoice is a draft';
    end if;
  end if;
  if tg_op in ('INSERT','UPDATE') then
    select status into invoice_status
    from public.student_invoices
    where school_id = new.school_id and id = new.invoice_id
    for update;
    if invoice_status is distinct from 'draft' then
      raise exception 'Invoice lines can only be changed while the invoice is a draft';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

create trigger student_invoice_lines_draft_only
  before insert or update or delete on public.student_invoice_lines
  for each row execute function private.guard_draft_invoice_line();

-- A payment can only be created by this atomic, permission-checked operation.
-- It records a verified/manual payment against one issued invoice and prevents
-- concurrent over-allocation by locking that invoice before calculating its balance.
create or replace function public.record_fee_payment(
  p_school_id uuid,
  p_invoice_id uuid,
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
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  invoice_row public.student_invoices%rowtype;
  invoice_total numeric(14,2);
  paid_total numeric(14,2);
  outstanding numeric(14,2);
  payment_id uuid;
  receipt text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to record fee payments';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter a valid payment amount with no more than two decimal places';
  end if;
  if p_payment_method not in ('cash','bank_transfer','mobile_money','cheque','other') then
    raise exception 'Select a supported payment method';
  end if;
  select * into invoice_row
  from public.student_invoices
  where id = p_invoice_id and school_id = p_school_id
  for update;
  if invoice_row.id is null or invoice_row.status <> 'issued' then
    raise exception 'An issued invoice in this school is required';
  end if;

  select coalesce(sum(line_total),0) into invoice_total
  from public.student_invoice_lines
  where school_id = p_school_id and invoice_id = p_invoice_id;
  select coalesce(sum(a.amount),0) into paid_total
  from public.fee_payment_allocations a
  join public.fee_payments p on p.id = a.payment_id and p.school_id = a.school_id
  where a.school_id = p_school_id and a.invoice_id = p_invoice_id and p.status = 'confirmed';
  select invoice_total
    + coalesce(sum(case when adjustment_type='debit' then amount else -amount end),0)
  into invoice_total
  from public.student_fee_adjustments
  where school_id = p_school_id and invoice_id = p_invoice_id and status = 'approved';
  outstanding := invoice_total - paid_total;
  if outstanding <= 0 or p_amount > outstanding then
    raise exception 'Payment exceeds the outstanding invoice balance';
  end if;

  receipt := 'EDU-' || to_char(coalesce(p_paid_at,now()), 'YYYY') || '-'
    || lpad(nextval('public.fee_receipt_number_seq')::text, 8, '0');
  insert into public.fee_payments(
    school_id, receipt_number, amount, currency_code, payment_method,
    payer_name, reference, notes, paid_at, recorded_by
  ) values (
    p_school_id, receipt, p_amount, invoice_row.currency_code, p_payment_method,
    coalesce(nullif(btrim(p_payer_name),''),''), coalesce(nullif(btrim(p_reference),''),''),
    coalesce(nullif(btrim(p_notes),''),''), coalesce(p_paid_at,now()), actor_user_id
  ) returning id into payment_id;

  insert into public.fee_payment_allocations(school_id,payment_id,invoice_id,amount)
  values(p_school_id,payment_id,p_invoice_id,p_amount);

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_payment.recorded','fee_payment',payment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'amount',p_amount,'currency_code',invoice_row.currency_code,
      'payment_method',p_payment_method,'receipt_number',receipt));

  return jsonb_build_object('payment_id',payment_id,'receipt_number',receipt,'amount',p_amount,
    'currency_code',invoice_row.currency_code,'outstanding_balance',outstanding-p_amount);
end;
$function$;

create or replace function public.issue_fee_invoice(p_school_id uuid, p_invoice_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  line_total numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u where u.auth_user_id = auth.uid() and u.status = 'active';
  if actor_user_id is null or not private.has_school_permission(p_school_id, 'finance:write') then
    raise exception 'You do not have permission to issue fee invoices';
  end if;
  perform 1 from public.student_invoices
  where id=p_invoice_id and school_id=p_school_id and status='draft'
  for update;
  if not found then raise exception 'A draft invoice in this school is required'; end if;
  select coalesce(sum(l.line_total),0) into line_total
  from public.student_invoice_lines l
  where l.school_id=p_school_id and l.invoice_id=p_invoice_id;
  select line_total + coalesce(sum(case when a.adjustment_type='debit' then a.amount else -a.amount end),0)
    into line_total
  from public.student_fee_adjustments a
  where a.school_id=p_school_id and a.invoice_id=p_invoice_id and a.status='approved';
  if line_total <= 0 then raise exception 'An invoice must have a positive balance after approved adjustments'; end if;
  update public.student_invoices
  set status='issued', issued_at=now(), issued_by=actor_user_id, updated_at=now()
  where id=p_invoice_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_invoice.issued','student_invoice',p_invoice_id,
    jsonb_build_object('total_amount',line_total));
  return true;
end;
$function$;

create or replace function public.review_fee_adjustment(
  p_school_id uuid,
  p_adjustment_id uuid,
  p_decision text,
  p_review_note text default ''
)
returns boolean
language plpgsql
security definer
set search_path = public, private, auth, pg_temp
as $function$
declare
  actor_user_id uuid;
  adjustment_row public.student_fee_adjustments%rowtype;
  invoice_status text;
  base_total numeric(14,2);
  other_adjustments numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id
  from public.users u where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'You do not have permission to review fee adjustments';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'Choose approve or reject';
  end if;
  select a.* into adjustment_row
  from public.student_fee_adjustments a
  where a.id=p_adjustment_id and a.school_id=p_school_id and a.status='pending'
  for update;
  if adjustment_row.id is null then raise exception 'A pending adjustment in this school is required'; end if;
  select status into invoice_status
  from public.student_invoices
  where id=adjustment_row.invoice_id and school_id=p_school_id
  for update;
  if invoice_status <> 'draft' then raise exception 'Adjustments can only be reviewed before invoice issue'; end if;

  if p_decision='approved' and adjustment_row.adjustment_type <> 'debit' then
    select coalesce(sum(line_total),0) into base_total
    from public.student_invoice_lines where school_id=p_school_id and invoice_id=adjustment_row.invoice_id;
    select coalesce(sum(case when adjustment_type='debit' then amount else -amount end),0)
    into other_adjustments
    from public.student_fee_adjustments
    where school_id=p_school_id and invoice_id=adjustment_row.invoice_id
      and status='approved' and id<>adjustment_row.id;
    if adjustment_row.amount > base_total + other_adjustments then
      raise exception 'Approved credits and waivers cannot exceed the invoice value';
    end if;
  end if;

  update public.student_fee_adjustments
  set status=p_decision, reviewed_by=actor_user_id, reviewed_at=now(),
      review_note=coalesce(nullif(btrim(p_review_note),''),'')
  where id=p_adjustment_id and school_id=p_school_id;
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_user_id,'finance.fee_adjustment.'||p_decision,'student_fee_adjustment',p_adjustment_id,
    jsonb_build_object('invoice_id',adjustment_row.invoice_id,'adjustment_type',adjustment_row.adjustment_type,
      'amount',adjustment_row.amount));
  return true;
end;
$function$;

create or replace view public.student_invoice_balances
with (security_invoker = true)
as
select
  i.school_id,
  i.id as invoice_id,
  i.invoice_number,
  i.student_id,
  i.academic_year_id,
  i.issue_date,
  i.due_date,
  i.status,
  i.currency_code,
  coalesce(lines.subtotal,0)::numeric(14,2) as subtotal,
  coalesce(adjustments.adjustment_total,0)::numeric(14,2) as adjustment_total,
  (coalesce(lines.subtotal,0)+coalesce(adjustments.adjustment_total,0))::numeric(14,2) as invoice_total,
  coalesce(payments.paid_total,0)::numeric(14,2) as paid_total,
  (coalesce(lines.subtotal,0)+coalesce(adjustments.adjustment_total,0)-coalesce(payments.paid_total,0))::numeric(14,2) as outstanding_balance
from public.student_invoices i
left join lateral (
  select sum(l.line_total) as subtotal from public.student_invoice_lines l
  where l.school_id=i.school_id and l.invoice_id=i.id
) lines on true
left join lateral (
  select sum(case when a.adjustment_type='debit' then a.amount else -a.amount end) as adjustment_total
  from public.student_fee_adjustments a
  where a.school_id=i.school_id and a.invoice_id=i.id and a.status='approved'
) adjustments on true
left join lateral (
  select sum(a.amount) as paid_total
  from public.fee_payment_allocations a
  join public.fee_payments p on p.id=a.payment_id and p.school_id=a.school_id
  where a.school_id=i.school_id and a.invoice_id=i.id and p.status='confirmed'
) payments on true
where i.status <> 'void';

alter table public.fee_categories enable row level security;
alter table public.fee_structures enable row level security;
alter table public.student_invoices enable row level security;
alter table public.student_invoice_lines enable row level security;
alter table public.student_fee_adjustments enable row level security;
alter table public.fee_payments enable row level security;
alter table public.fee_payment_allocations enable row level security;

revoke all on table public.fee_categories, public.fee_structures, public.student_invoices,
  public.student_invoice_lines, public.student_fee_adjustments, public.fee_payments,
  public.fee_payment_allocations from public, anon, authenticated, service_role;
grant select, insert, update on public.fee_categories, public.fee_structures
to authenticated;
grant select, insert on public.student_invoices, public.student_fee_adjustments to authenticated;
grant select, insert, update, delete on public.student_invoice_lines to authenticated;
grant select on public.fee_payments, public.fee_payment_allocations to authenticated;
grant select on public.student_invoice_balances to authenticated;

create policy fee_categories_finance_read on public.fee_categories
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy fee_categories_finance_write on public.fee_categories
for insert to authenticated with check (private.has_school_permission(school_id,'finance:write'));
create policy fee_categories_finance_update on public.fee_categories
for update to authenticated using (private.has_school_permission(school_id,'finance:write'))
with check (private.has_school_permission(school_id,'finance:write'));

create policy fee_structures_finance_read on public.fee_structures
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy fee_structures_finance_write on public.fee_structures
for insert to authenticated with check (private.has_school_permission(school_id,'finance:write'));
create policy fee_structures_finance_update on public.fee_structures
for update to authenticated using (private.has_school_permission(school_id,'finance:write'))
with check (private.has_school_permission(school_id,'finance:write'));

create policy student_invoices_finance_read on public.student_invoices
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy student_invoices_finance_write on public.student_invoices
for insert to authenticated with check (private.has_school_permission(school_id,'finance:write'));
create policy student_invoice_lines_finance_read on public.student_invoice_lines
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy student_invoice_lines_finance_write on public.student_invoice_lines
for insert to authenticated with check (private.has_school_permission(school_id,'finance:write'));
create policy student_invoice_lines_finance_update on public.student_invoice_lines
for update to authenticated using (private.has_school_permission(school_id,'finance:write'))
with check (private.has_school_permission(school_id,'finance:write'));
create policy student_invoice_lines_finance_delete_draft on public.student_invoice_lines
for delete to authenticated using (
  private.has_school_permission(school_id,'finance:write')
  and exists(select 1 from public.student_invoices i
    where i.id=student_invoice_lines.invoice_id
      and i.school_id=student_invoice_lines.school_id and i.status='draft')
);

create policy student_fee_adjustments_finance_read on public.student_fee_adjustments
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy student_fee_adjustments_finance_write on public.student_fee_adjustments
for insert to authenticated with check (
  private.has_school_permission(school_id,'finance:write')
  and exists (
    select 1 from public.student_invoices i
    where i.id=student_fee_adjustments.invoice_id
      and i.school_id=student_fee_adjustments.school_id and i.status='draft'
  )
);

create policy fee_payments_finance_read on public.fee_payments
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));
create policy fee_payment_allocations_finance_read on public.fee_payment_allocations
for select to authenticated using (private.has_school_permission(school_id,'finance:read'));

revoke all on function private.guard_draft_invoice_line() from public, anon, authenticated;
revoke all on function public.issue_fee_invoice(uuid,uuid) from public, anon;
revoke all on function public.record_fee_payment(uuid,uuid,numeric,text,text,text,timestamptz,text) from public, anon;
revoke all on function public.review_fee_adjustment(uuid,uuid,text,text) from public, anon;
grant execute on function public.issue_fee_invoice(uuid,uuid) to authenticated;
grant execute on function public.record_fee_payment(uuid,uuid,numeric,text,text,text,timestamptz,text) to authenticated;
grant execute on function public.review_fee_adjustment(uuid,uuid,text,text) to authenticated;

comment on table public.fee_structures is 'School fee schedules scoped to academic year and optional class.';
comment on table public.student_invoices is 'Student fee invoices. Draft lines are editable; issued invoices are immutable.';
comment on table public.fee_payments is 'Confirmed, manually recorded fee receipts. Gateway callbacks must use a separate verified idempotent integration.';
comment on view public.student_invoice_balances is 'Derived invoice totals, confirmed allocations and outstanding balances; not a stored balance.';

-- Parent sessions read the same issued-invoice ledger as finance staff, but only
-- for the student and school already bound to the validated parent session.
create or replace function private.parent_finance_snapshot(p_school_id uuid, p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  school_currency text;
  outstanding_total numeric(14,2);
  paid_total numeric(14,2);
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
      'currency', coalesce(school_currency,'MWK'),
      'outstanding', null,
      'totalPaid', null,
      'available', false,
      'payments', '[]'::jsonb
    );
  end if;

  select coalesce(sum(b.outstanding_balance),0),
         coalesce(sum(b.paid_total),0)
  into outstanding_total, paid_total
  from public.student_invoice_balances b
  where b.school_id=p_school_id and b.student_id=p_student_id and b.status='issued';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'date', p.paid_at,
      'reference', p.receipt_number,
      'amount', a.amount,
      'description', 'Fee payment for invoice ' || i.invoice_number
    ) order by p.paid_at desc, p.created_at desc
  ), '[]'::jsonb)
  into payment_history
  from public.fee_payment_allocations a
  join public.fee_payments p
    on p.id=a.payment_id and p.school_id=a.school_id and p.status='confirmed'
  join public.student_invoices i
    on i.id=a.invoice_id and i.school_id=a.school_id and i.status='issued'
  where a.school_id=p_school_id and i.student_id=p_student_id;

  return jsonb_build_object(
    'currency', school_currency,
    'outstanding', outstanding_total,
    'totalPaid', paid_total,
    'available', true,
    'payments', payment_history
  );
end;
$function$;

revoke all on function private.parent_finance_snapshot(uuid,uuid) from public, anon, authenticated, service_role;

create or replace function public.get_parent_portal_session(p_session_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  session_row record;
  fees_snapshot jsonb;
begin
  if p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  select ps.id as session_id, ps.school_id, ps.student_id,
         st.student_id_number,
         concat_ws(' ', nullif(st.first_name,''), nullif(st.other_names,''), nullif(st.last_name,'')) as full_name,
         sc.name as school_name
  into session_row
  from public.parent_portal_sessions ps
  join public.parent_access_codes pac
    on pac.id=ps.access_code_id and pac.status='active'
    and pac.school_id=ps.school_id and pac.student_id=ps.student_id and pac.guardian_id=ps.guardian_id
  join public.students st
    on st.id=ps.student_id and st.school_id=ps.school_id and st.status='active'
  join public.student_guardians sg
    on sg.student_id=st.id and sg.guardian_id=ps.guardian_id and sg.school_id=ps.school_id
  join public.schools sc on sc.id=ps.school_id and sc.status='active'
  where ps.token_hash=p_session_hash
    and ps.revoked_at is null and ps.expires_at>now()
  limit 1;
  if session_row.session_id is null then return null; end if;

  update public.parent_portal_sessions set last_seen_at=now() where id=session_row.session_id;
  fees_snapshot := private.parent_finance_snapshot(session_row.school_id,session_row.student_id);

  return jsonb_build_object(
    'student', jsonb_build_object(
      'name', session_row.full_name,
      'studentIdNumber', session_row.student_id_number,
      'schoolName', session_row.school_name
    ),
    'fees', fees_snapshot,
    'results', '[]'::jsonb,
    'resultsAvailable', false
  );
end;
$function$;
revoke all on function public.get_parent_portal_session(text) from public, anon, authenticated;
grant execute on function public.get_parent_portal_session(text) to service_role;

-- Parent statements aggregate one currency per school. Keep every fee schedule
-- and invoice in that school's configured currency; lock the setting once used.
alter table public.fee_structures alter column currency_code drop default;

create or replace function private.enforce_school_finance_currency()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  configured_currency char(3);
begin
  select s.currency_code into configured_currency
  from public.schools s where s.id=new.school_id;
  if configured_currency is null then
    raise exception 'The school's configured currency could not be found';
  end if;
  if new.currency_code is null then new.currency_code := configured_currency; end if;
  if new.currency_code is distinct from configured_currency then
    raise exception 'Fee schedules and invoices must use the school's configured currency';
  end if;
  return new;
end;
$function$;

create trigger fee_structures_school_currency
  before insert or update of school_id, currency_code on public.fee_structures
  for each row execute function private.enforce_school_finance_currency();
create trigger student_invoices_school_currency
  before insert or update of school_id, currency_code on public.student_invoices
  for each row execute function private.enforce_school_finance_currency();

create or replace function private.prevent_school_currency_change_after_finance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if new.currency_code is distinct from old.currency_code and (
    exists (select 1 from public.fee_structures f where f.school_id=old.id)
    or exists (select 1 from public.student_invoices i where i.school_id=old.id)
  ) then
    raise exception 'A school's currency cannot change after fee schedules or invoices have been created';
  end if;
  return new;
end;
$function$;

create trigger schools_currency_locked_after_finance
  before update of currency_code on public.schools
  for each row execute function private.prevent_school_currency_change_after_finance();

revoke all on function private.enforce_school_finance_currency() from public, anon, authenticated, service_role;
revoke all on function private.prevent_school_currency_change_after_finance() from public, anon, authenticated, service_role;
