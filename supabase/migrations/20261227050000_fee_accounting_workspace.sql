create or replace function public.get_fee_accounting_workspace(p_school_id uuid)
returns jsonb language plpgsql security definer
set search_path=public,private,auth,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'Finance read permission required';
  end if;
  return jsonb_build_object(
    'charges',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'studentId',c.student_id,'academicYearId',c.academic_year_id,
      'categoryId',c.category_id,'amount',c.amount,'currencyCode',c.currency_code,
      'posted',exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=p_school_id and j.source_type='fee_charge' and j.source_id=c.id and j.status='posted'),
      'allocated',coalesce((select sum(a.amount) from public.fee_payment_charge_allocations a
        join public.fee_payments p on p.school_id=a.school_id and p.id=a.payment_id
        where a.school_id=p_school_id and a.charge_id=c.id and p.status='confirmed'),0)
    ) order by c.id) from public.student_fee_charges c where c.school_id=p_school_id),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'studentId',p.account_student_id,'academicYearId',p.account_academic_year_id,
      'amount',p.amount,'currencyCode',p.currency_code,'receiptNumber',p.receipt_number,
      'paymentMethod',p.payment_method,
      'posted',exists(select 1 from public.school_finance_journal_entries j
        where j.school_id=p_school_id and j.source_type='fee_payment' and j.source_id=p.id and j.status='posted')
    ) order by p.paid_at desc) from public.fee_payments p
      where p.school_id=p_school_id and p.status='confirmed' and p.account_student_id is not null),'[]'::jsonb)
  );
end;
$function$;
revoke all on function public.get_fee_accounting_workspace(uuid) from public,anon;
grant execute on function public.get_fee_accounting_workspace(uuid) to authenticated;
