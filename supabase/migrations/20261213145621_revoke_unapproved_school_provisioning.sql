-- Founder-controlled provisioning: no signed-in school-less user may invoke
-- either the current or legacy school-creation RPC directly.
--
-- Keep service_role access for a future reviewed, Founder-authorized server path.
-- This migration does not create schools or appoint administrators.

revoke all on function public.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) from public, anon, authenticated;
revoke all on function private.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) from public, anon, authenticated;
revoke all on function public.complete_school_onboarding(
  text,text,date,date,text
) from public, anon, authenticated;
revoke all on function private.complete_school_onboarding(
  text,text,date,date,text
) from public, anon, authenticated;

grant execute on function public.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) to service_role;
grant execute on function private.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) to service_role;
grant execute on function public.complete_school_onboarding(
  text,text,date,date,text
) to service_role;
grant execute on function private.complete_school_onboarding(
  text,text,date,date,text
) to service_role;

-- The private schema is not exposed through the Data API. Explicitly allow the
-- server-side service role to resolve its private provisioning routines.
grant usage on schema private to service_role;
