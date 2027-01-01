-- SMS delivery is Coming Soon. Internal queue and wallet RPCs must not be
-- callable directly by browser-authenticated clients while dispatch is paused.
-- The API/provider integration uses the service role for these operations.
revoke all on function public.claim_school_notice_sms_recipients(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_school_notice_sms_recipients(uuid, uuid)
  to service_role;

revoke all on function public.get_school_sms_wallet(uuid)
  from public, anon, authenticated;
grant execute on function public.get_school_sms_wallet(uuid)
  to service_role;

revoke all on function public.record_school_notice_sms_batch(uuid, uuid, uuid[], text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_school_notice_sms_batch(uuid, uuid, uuid[], text, text, text)
  to service_role;
