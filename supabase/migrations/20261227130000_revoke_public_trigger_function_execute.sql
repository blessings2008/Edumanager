-- Trigger functions are invoked by PostgreSQL through their registered triggers.
-- Remove direct EXECUTE access from API-facing roles without dropping or disabling
-- either trigger. Trigger execution remains attached to its table event.
begin;

revoke execute on function public.assign_active_class_fee_packages_to_enrolment()
  from public, anon, authenticated;

revoke execute on function public.seed_school_chart_of_accounts_after_school_insert()
  from public, anon, authenticated;

commit;
