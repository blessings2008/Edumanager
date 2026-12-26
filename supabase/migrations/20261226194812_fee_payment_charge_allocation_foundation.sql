-- Foundation only: no historical allocations are inferred or posted.
-- The payment-to-charge link is school-scoped on both sides.
create table public.fee_payment_charge_allocations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  payment_id uuid not null,
  charge_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  created_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint fee_payment_charge_allocations_payment_fk
    foreign key (school_id,payment_id) references public.fee_payments(school_id,id) on delete restrict,
  constraint fee_payment_charge_allocations_charge_fk
    foreign key (school_id,charge_id) references public.student_fee_charges(school_id,id) on delete restrict,
  constraint fee_payment_charge_allocations_payment_charge_unique unique (payment_id,charge_id)
);
create index fee_payment_charge_allocations_charge_idx
  on public.fee_payment_charge_allocations(school_id,charge_id);
alter table public.fee_payment_charge_allocations enable row level security;
create policy fee_payment_charge_allocations_read
  on public.fee_payment_charge_allocations for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
revoke insert,update,delete on public.fee_payment_charge_allocations from public,anon,authenticated;
grant select on public.fee_payment_charge_allocations to authenticated;
comment on table public.fee_payment_charge_allocations is
  'Allocation foundation only. Writes require a future transactional workflow validating student, year, currency, amounts and reversals.';
