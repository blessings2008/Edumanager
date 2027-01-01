-- SMS messaging is intentionally unavailable for the initial EduManager launch.
-- Keep the delivery schema and provider integration in place for later activation,
-- but stop automatically creating SMS delivery jobs when notices are published.
drop trigger if exists school_notices_queue_parent_sms on public.school_notices;

comment on function private.queue_school_notice_sms() is
  'Retained for future SMS activation; intentionally detached from school_notices while SMS messaging is marked Coming Soon.';
