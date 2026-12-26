-- Category-to-income mapping foundation. No historical payments are changed.
create table public.school_fee_category_income_accounts (
  school_id uuid not null,
  category_id uuid not null,
  income_account_id uuid not null,
  updated_by uuid not null references public.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (school_id,category_id),
  foreign key (school_id,category_id) references public.fee_categories(school_id,id) on delete restrict,
  foreign key (school_id,income_account_id) references public.school_chart_of_accounts(school_id,id) on delete restrict
);
alter table public.school_fee_category_income_accounts enable row level security;
create policy school_fee_category_income_accounts_read
  on public.school_fee_category_income_accounts for select to authenticated
  using (private.has_school_permission(school_id,'finance:read'));
revoke insert,update,delete on public.school_fee_category_income_accounts from public,anon,authenticated;
grant select on public.school_fee_category_income_accounts to authenticated;

create or replace function public.set_fee_category_income_account(
  p_school_id uuid,p_category_id uuid,p_income_account_id uuid
) returns void
language plpgsql security definer
set search_path = public,private,auth,pg_temp
as $function$
declare actor_id uuid;
begin
  select u.id into actor_id from public.users u
    where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null or not private.has_school_permission(p_school_id,'finance:write') then
    raise exception 'Finance write permission is required';
  end if;
  if not exists(select 1 from public.fee_categories c
    where c.school_id=p_school_id and c.id=p_category_id and c.is_active) then
    raise exception 'An active fee category in this school is required';
  end if;
  if not exists(select 1 from public.school_chart_of_accounts a
    where a.school_id=p_school_id and a.id=p_income_account_id
      and a.account_type='income' and a.is_active and a.allow_posting) then
    raise exception 'An active postable income account in this school is required';
  end if;
  insert into public.school_fee_category_income_accounts(school_id,category_id,income_account_id,updated_by)
  values(p_school_id,p_category_id,p_income_account_id,actor_id)
  on conflict (school_id,category_id) do update set
    income_account_id=excluded.income_account_id,updated_by=excluded.updated_by,updated_at=now();
  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'finance.fee_category.income_account_set','fee_category',p_category_id,
    jsonb_build_object('income_account_id',p_income_account_id));
end;
$function$;
revoke all on function public.set_fee_category_income_account(uuid,uuid,uuid) from public,anon;
grant execute on function public.set_fee_category_income_account(uuid,uuid,uuid) to authenticated;
