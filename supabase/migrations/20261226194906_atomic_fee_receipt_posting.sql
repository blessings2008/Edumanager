-- Allocate and post in one transaction: a failed journal rolls back allocations.
create or replace function public.allocate_and_post_fee_receipt(
  p_school_id uuid,p_payment_id uuid,p_period_id uuid,p_deposit_account_id uuid,
  p_entry_date date,p_allocations jsonb
) returns jsonb
language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
begin
  perform public.allocate_fee_payment_to_charges(p_school_id,p_payment_id,p_allocations);
  return public.post_allocated_fee_receipt(p_school_id,p_payment_id,p_period_id,p_deposit_account_id,p_entry_date);
end;
$function$;
revoke all on function public.allocate_and_post_fee_receipt(uuid,uuid,uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.allocate_and_post_fee_receipt(uuid,uuid,uuid,uuid,date,jsonb) to authenticated;
