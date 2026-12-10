-- Internal counters are accessed only by trusted trigger functions.
-- They are not part of the client API and require no direct client policies.

alter table public.student_number_counters enable row level security;
alter table public.student_stage_counters enable row level security;

revoke all on table public.student_number_counters from public, anon, authenticated, service_role;
revoke all on table public.student_stage_counters from public, anon, authenticated, service_role;
