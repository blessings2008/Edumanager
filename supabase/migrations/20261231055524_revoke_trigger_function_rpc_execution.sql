-- Trigger-only SECURITY DEFINER functions are not public RPC endpoints.
-- Existing triggers continue to invoke these functions; callers cannot invoke
-- the functions directly through the Supabase RPC surface.
REVOKE ALL ON FUNCTION public.assign_active_class_fee_packages_to_enrolment() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.seed_school_chart_of_accounts_after_school_insert() FROM PUBLIC, anon, authenticated, service_role;
