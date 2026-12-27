-- Add owner-managed, per-member expense approval ceilings.
create table private.school_finance_approval_limits (
  school_id uuid not null references public.schools(id) on delete cascade,
  membership_id uuid not null,
  max_approval_amount numeric(16,2) not null check (max_approval_amount > 0),
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  created_by uuid not null references public.users(id) on delete restrict,
  updated_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (school_id,membership_id),
  foreign key (membership_id,school_id)
    references public.school_memberships(id,school_id) on delete cascade
);

revoke all on table private.school_finance_approval_limits from public,anon,authenticated,service_role;

create or replace function public.manage_school_finance_approval_limit(
  p_school_id uuid,
  p_membership_id uuid,
  p_max_approval_amount numeric,
  p_currency_code text default 'MWK'
) returns jsonb
language plpgsql
security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; target_user_id uuid; normalized_currency text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not exists (
    select 1 from public.school_memberships owner_membership
    join public.schools s on s.id=owner_membership.school_id
    where owner_membership.school_id=p_school_id
      and owner_membership.user_id=actor_user_id
      and owner_membership.role='school_owner'
      and owner_membership.status='active'
      and s.status='active'
  ) then
    raise exception 'Only the school owner can manage expense approval limits';
  end if;

  select m.user_id into target_user_id
  from public.school_memberships m
  where m.id=p_membership_id and m.school_id=p_school_id
    and m.status='active' and m.role<>'school_owner'
  for update;
  if target_user_id is null then raise exception 'Active non-owner member not found'; end if;
  if not ('finance:approve'=any(private.school_member_effective_permissions(p_school_id,target_user_id))) then
    raise exception 'Grant expense approval permission before assigning an approval limit';
  end if;

  if p_max_approval_amount is null then
    delete from private.school_finance_approval_limits
      where school_id=p_school_id and membership_id=p_membership_id;
    insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
    values (p_school_id,actor_user_id,'school.finance.approval_limit.removed',
      'school_membership',p_membership_id,jsonb_build_object('max_approval_amount',null));
    return jsonb_build_object('membership_id',p_membership_id,'approval_limit',null);
  end if;

  if p_max_approval_amount<=0 then raise exception 'Approval limit must be greater than zero'; end if;
  normalized_currency:=upper(btrim(coalesce(p_currency_code,'')));
  if normalized_currency !~ '^[A-Z]{3}$' then raise exception 'A valid three-letter currency code is required'; end if;

  insert into private.school_finance_approval_limits(
    school_id,membership_id,max_approval_amount,currency_code,created_by,updated_by
  ) values (
    p_school_id,p_membership_id,p_max_approval_amount,normalized_currency,actor_user_id,actor_user_id
  )
  on conflict (school_id,membership_id) do update
    set max_approval_amount=excluded.max_approval_amount,
        currency_code=excluded.currency_code,
        updated_by=excluded.updated_by,
        updated_at=now();

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values (p_school_id,actor_user_id,'school.finance.approval_limit.updated',
    'school_membership',p_membership_id,
    jsonb_build_object('max_approval_amount',p_max_approval_amount,'currency_code',normalized_currency));

  return jsonb_build_object('membership_id',p_membership_id,
    'max_approval_amount',p_max_approval_amount,'currency_code',normalized_currency);
end;
$function$;

revoke all on function public.manage_school_finance_approval_limit(uuid,uuid,numeric,text) from public,anon;
grant execute on function public.manage_school_finance_approval_limit(uuid,uuid,numeric,text) to authenticated;

create or replace function public.get_school_finance_approval_limits(p_school_id uuid)
returns table(membership_id uuid,max_approval_amount numeric,currency_code text,updated_at timestamptz)
language plpgsql
security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare actor_user_id uuid;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not exists (
    select 1 from public.school_memberships m
    join public.schools s on s.id=m.school_id
    where m.school_id=p_school_id and m.user_id=actor_user_id
      and m.role='school_owner' and m.status='active' and s.status='active'
  ) then
    raise exception 'Only the school owner can view expense approval limits';
  end if;
  return query
    select l.membership_id,l.max_approval_amount,l.currency_code,l.updated_at
    from private.school_finance_approval_limits l
    where l.school_id=p_school_id
    order by l.membership_id;
end;
$function$;

revoke all on function public.get_school_finance_approval_limits(uuid) from public,anon;
grant execute on function public.get_school_finance_approval_limits(uuid) to authenticated;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
  actor_membership_role text; actor_membership_id uuid; approval_limit numeric(16,2); approval_currency text;
begin
  select u.id into actor_user_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_user_id is null or not private.has_school_permission(p_school_id,'finance:approve') then
    raise exception 'You do not have permission to approve or reject expenses';
  end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'Choose approve or reject'; end if;
  select * into expense_row from public.school_finance_expenses e
    where e.id=p_expense_id and e.school_id=p_school_id for update;
  if not found or expense_row.status<>'pending_approval' then
    raise exception 'This expense is no longer awaiting approval';
  end if;
  if expense_row.requested_by=actor_user_id then
    raise exception 'The person who recorded an expense cannot approve their own expense';
  end if;
  if p_decision='reject' then
    if char_length(btrim(coalesce(p_reason,'')))<3 then raise exception 'A rejection reason is required'; end if;
    update public.school_finance_expenses set status='rejected',rejection_reason=left(btrim(p_reason),500),
      reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
      where id=p_expense_id and school_id=p_school_id;
    return jsonb_build_object('id',p_expense_id,'status','rejected');
  end if;

  select m.id,m.role into actor_membership_id,actor_membership_role
  from public.school_memberships m
  where m.school_id=p_school_id and m.user_id=actor_user_id and m.status='active';
  if actor_membership_role is distinct from 'school_owner' then
    select l.max_approval_amount,l.currency_code
      into approval_limit,approval_currency
    from private.school_finance_approval_limits l
    where l.school_id=p_school_id and l.membership_id=actor_membership_id;
    if not found then
      raise exception 'The school owner must assign an approval limit before this member can approve expenses';
    end if;
    if approval_currency <> expense_row.currency_code then
      raise exception 'Your approval limit currency does not match this expense currency';
    end if;
    if expense_row.amount > approval_limit then
      raise exception 'This expense exceeds your approval limit';
    end if;
  end if;
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=private.post_school_finance_expense_journal(
    p_school_id,period_row.id,expense_row.expense_date,
    'Expense approved: '||expense_row.expense_number,'expense',expense_row.id,
    'expense-approval-'||expense_row.id::text,
    jsonb_build_array(
      jsonb_build_object('accountId',expense_row.expense_account_id,'description',expense_row.description,'debit',expense_row.amount,'credit',0),
      jsonb_build_object('accountId',payable_account_id,'description','Accounts payable · '||expense_row.expense_number,'debit',0,'credit',expense_row.amount)
    )
  );
  update public.school_finance_expenses set status='approved',journal_entry_id=(journal_result->>'id')::uuid,
    reviewed_by=actor_user_id,reviewed_at=now(),updated_at=now()
    where id=p_expense_id and school_id=p_school_id;
  return jsonb_build_object('id',p_expense_id,'status','approved','journalEntryId',journal_result->>'id');
end;
$function$;


revoke all on function public.review_school_finance_expense(uuid,uuid,text,text) from public,anon;
grant execute on function public.review_school_finance_expense(uuid,uuid,text,text) to authenticated;
