-- The public directory RPC is SECURITY INVOKER and delegates to this
-- owner-checked SECURITY DEFINER helper. Allow authenticated callers to
-- execute the helper; its own auth.uid() and membership checks remain the
-- authorization boundary.
grant execute on function private.list_school_people(uuid) to authenticated;
