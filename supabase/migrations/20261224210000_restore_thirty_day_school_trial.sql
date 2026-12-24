-- Restore the approved 30-day school trial duration.
-- A later migration accidentally changed new grants to 14 days; existing grants are
-- deliberately untouched. No school records are seeded or backfilled.

do $migration$
declare
  function_definition text;
begin
  function_definition := pg_get_functiondef(
    'private.grant_school_free_trial_on_first_admin()'::regprocedure
  );

  if position('14 days' in function_definition) = 0 then
    raise exception 'Expected 14-day trial function body was not found; refusing to alter an unexpected definition';
  end if;

  function_definition := replace(function_definition, '14 days', '30 days');
  function_definition := replace(function_definition, '14-day', '30-day');
  function_definition := replace(function_definition, '''durationDays'', 14', '''durationDays'', 30');

  execute function_definition;

  update private.platform_subscription_plans
  set display_name = 'Premium (30-day trial)',
      description = 'Internal trial entitlement only. Free for 30 calendar days; not a purchasable plan.'
  where code = 'premium_trial';
end;
$migration$;
