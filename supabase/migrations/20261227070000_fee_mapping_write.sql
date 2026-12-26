-- Return a JSON response for the API after the existing audited mapping operation.
create or replace function public.configure_fee_income_account(p_school_id uuid,p_category_id uuid,p_income_account_id uuid)
returns jsonb language plpgsql security invoker
set search_path=public,pg_temp
as $function$
begin
  perform public.set_fee_category_income_account(p_school_id,p_category_id,p_income_account_id);
  return jsonb_build_object('categoryId',p_category_id,'incomeAccountId',p_income_account_id);
end;
$function$;
revoke all on function public.configure_fee_income_account(uuid,uuid,uuid) from public,anon;
grant execute on function public.configure_fee_income_account(uuid,uuid,uuid) to authenticated;
