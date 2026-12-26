create or replace function public.get_fee_account_mapping_workspace(p_school_id uuid)
returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('categoryId',c.id,'name',c.name,
    'incomeAccountId',m.income_account_id) order by c.name)
    from public.fee_categories c left join public.school_fee_category_income_accounts m
      on m.school_id=c.school_id and m.category_id=c.id
    where c.school_id=p_school_id and c.is_active),'[]'::jsonb);
end;
$function$;
revoke all on function public.get_fee_account_mapping_workspace(uuid) from public,anon;
grant execute on function public.get_fee_account_mapping_workspace(uuid) to authenticated;
