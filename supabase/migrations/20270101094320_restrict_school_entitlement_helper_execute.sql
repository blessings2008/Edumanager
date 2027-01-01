-- This helper accepts an actor auth-user ID as an argument and is intended
-- for trusted server-side checks and SECURITY DEFINER wrappers only.
-- Browser callers must use platform_check_my_school_entitlement(), which binds
-- the actor identity to auth.uid().
revoke all on function public.platform_check_school_entitlement(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.platform_check_school_entitlement(uuid, uuid, text)
  to service_role;
