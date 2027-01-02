-- Restrict private SECURITY DEFINER helpers to the roles that need them.
-- The trial function is invoked by its registered trigger, not by a client RPC.
-- The runtime entitlement helper is referenced by authenticated RLS policies and
-- by the dedicated edumanager_runtime database role.

begin;

revoke execute on function private.grant_school_free_trial_on_first_admin()
  from public, anon, authenticated, service_role, edumanager_runtime;

revoke execute on function private.has_runtime_school_subscription_access(uuid, text, boolean)
  from public;

grant execute on function private.has_runtime_school_subscription_access(uuid, text, boolean)
  to authenticated, edumanager_runtime;

commit;
