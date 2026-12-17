-- Read-only school fee collection summary for finance reporting.
-- Reversed receipts remain visible separately and are not counted as confirmed collections.

create or replace function public.get_school_fee_collection_report(
  p_school_id uuid,
  p_from_date date,
  p_to_date date
)
returns table (
  payment_date date,
  currency_code text,
  payment_method text,
  confirmed_count integer,
  confirmed_amount numeric,
  reversed_count integer,
  reversed_amount numeric
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'finance:read') then
    raise exception 'You do not have permission to view fee collection reports';
  end if;
  if p_from_date is null or p_to_date is null or p_from_date > p_to_date then
    raise exception 'Select a valid fee collection report date range';
  end if;
  if p_to_date - p_from_date > 365 then
    raise exception 'Fee collection reports are limited to a maximum range of 366 days';
  end if;

  return query
  select p.paid_at::date,p.currency_code::text,p.payment_method,
    count(*) filter (where p.status='confirmed')::integer,
    coalesce(sum(p.amount) filter (where p.status='confirmed'),0)::numeric,
    count(*) filter (where p.status='reversed')::integer,
    coalesce(sum(p.amount) filter (where p.status='reversed'),0)::numeric
  from public.fee_payments p
  where p.school_id=p_school_id
    and p.paid_at::date between p_from_date and p_to_date
  group by p.paid_at::date,p.currency_code,p.payment_method
  order by p.paid_at::date desc,p.currency_code,p.payment_method;
end;
$function$;

revoke all on function public.get_school_fee_collection_report(uuid,date,date) from public,anon;
grant execute on function public.get_school_fee_collection_report(uuid,date,date) to authenticated;

comment on function public.get_school_fee_collection_report(uuid,date,date) is
  'Aggregates recorded fee receipts by date, currency and method. Reversed receipts are reported separately from confirmed collections; this is not a bank settlement report.';
