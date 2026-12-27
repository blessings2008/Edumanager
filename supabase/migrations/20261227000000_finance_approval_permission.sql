-- Add a dedicated permission for reviewing school expenses.
-- Existing membership overrides are intentionally not expanded: school owners
-- must explicitly grant finance:approve to members who should review expenses.
create or replace function private.school_role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select case p_role
    when 'school_owner' then array['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','finance:approve','reports:read']::text[]
    when 'school_admin' then array['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','finance:approve','reports:read']::text[]
    when 'school_staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','finance:approve','reports:read']::text[]
    when 'staff' then array['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','finance:approve','reports:read']::text[]
    when 'teacher' then array['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[]
    when 'student' then array['portal:self:read']::text[]
    when 'guardian' then array['portal:self:read']::text[]
    else array[]::text[]
  end;
$$;


-- Make expense approval delegable to school staff without granting it by default.
-- Approval is included in the role ceiling so the owner can explicitly select it,
-- but staff-role defaults omit it unless it appears in permissions_override.
create or replace function private.school_member_effective_permissions(p_school_id uuid, p_user_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $function$
declare
  member_role text;
  member_override text[];
  role_permissions text[];
begin
  if p_school_id is null or p_user_id is null then return array[]::text[]; end if;
  select m.role, m.permissions_override
    into member_role, member_override
  from public.school_memberships m
  join public.schools s on s.id = m.school_id and s.status = 'active'
  join public.users u on u.id = m.user_id and u.status = 'active'
  where m.school_id = p_school_id and m.user_id = p_user_id and m.status = 'active';
  if member_role is null then return array[]::text[]; end if;
  role_permissions := private.school_role_permissions(member_role);
  if member_role = 'school_owner' then return role_permissions; end if;
  if member_override is null then
    if member_role in ('school_staff','staff') then
      return coalesce(array(
        select permission from unnest(role_permissions) permission
        where permission <> 'finance:approve' order by permission
      ), array[]::text[]);
    end if;
    return role_permissions;
  end if;
  return coalesce(array(
    select permission
    from unnest(role_permissions) permission
    where permission = any(member_override)
       or (permission = 'finance:read' and 'finance:approve' = any(member_override))
    order by permission
  ), array[]::text[]);
end;
$function$;

create or replace function public.review_school_finance_expense(
  p_school_id uuid,p_expense_id uuid,p_decision text,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
declare actor_user_id uuid; expense_row public.school_finance_expenses%rowtype;
  period_row public.school_financial_periods%rowtype; payable_account_id uuid; journal_result jsonb;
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
  select * into period_row from public.school_financial_periods p
    where p.school_id=p_school_id and p.status='open'
      and expense_row.expense_date between p.period_start and p.period_end
    order by p.period_start desc limit 1;
  if not found then raise exception 'Create an open financial period covering the expense date before approval'; end if;
  select a.id into payable_account_id from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.system_key='accounts_payable' and a.is_active and a.allow_posting;
  if payable_account_id is null then raise exception 'The accounts payable ledger account is unavailable'; end if;
  journal_result:=public.post_school_finance_journal(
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
