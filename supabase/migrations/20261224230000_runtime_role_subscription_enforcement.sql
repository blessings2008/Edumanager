-- Bring the internal transaction role under the same subscription boundary.
-- Its tenant policies previously checked membership only, which allowed the
-- runtime role to bypass subscription read-only mode.
alter function public.platform_check_school_entitlement(uuid, uuid, text) stable;

create or replace function private.has_runtime_school_subscription_access(
  p_school_id uuid,
  p_entitlement_key text,
  p_write boolean default false
) returns boolean
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  context_school_id uuid;
  context_user_id uuid;
  actor_auth_user_id uuid;
  access_result jsonb;
begin
  context_school_id := nullif(current_setting('app.school_id', true), '')::uuid;
  context_user_id := nullif(current_setting('app.user_id', true), '')::uuid;

  if context_school_id is null or context_user_id is null
    or p_school_id is null or p_school_id <> context_school_id
    or p_entitlement_key is null
  then
    return false;
  end if;

  select u.auth_user_id into actor_auth_user_id
  from public.users u
  where u.id = context_user_id and u.status = 'active';

  if actor_auth_user_id is null then
    return false;
  end if;

  access_result := public.platform_check_school_entitlement(
    actor_auth_user_id, p_school_id, p_entitlement_key
  );
  if coalesce((access_result ->> 'allowed')::boolean, false) is not true then
    return false;
  end if;

  if p_write then
    access_result := public.platform_check_school_entitlement(
      actor_auth_user_id, p_school_id, 'school_access'
    );
    if coalesce((access_result ->> 'allowed')::boolean, false) is not true
      or access_result ->> 'accessMode' = 'read_only'
    then
      return false;
    end if;
  end if;

  return true;
end;
$function$;

grant execute on function private.has_runtime_school_subscription_access(uuid, text, boolean) to edumanager_runtime;

drop policy if exists academic_terms_active_member_tenant on public.academic_terms;
create policy academic_terms_runtime_select on public.academic_terms for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', false)));
create policy academic_terms_runtime_insert on public.academic_terms for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy academic_terms_runtime_update on public.academic_terms for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy academic_terms_runtime_delete on public.academic_terms for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));

drop policy if exists academic_years_active_member_tenant on public.academic_years;
create policy academic_years_runtime_select on public.academic_years for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', false)));
create policy academic_years_runtime_insert on public.academic_years for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy academic_years_runtime_update on public.academic_years for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy academic_years_runtime_delete on public.academic_years for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));

drop policy if exists class_enrolments_active_member_tenant on public.class_enrolments;
create policy class_enrolments_runtime_select on public.class_enrolments for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', false)));
create policy class_enrolments_runtime_insert on public.class_enrolments for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy class_enrolments_runtime_update on public.class_enrolments for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy class_enrolments_runtime_delete on public.class_enrolments for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));

drop policy if exists guardians_active_member_tenant on public.guardians;
create policy guardians_runtime_select on public.guardians for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', false)));
create policy guardians_runtime_insert on public.guardians for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy guardians_runtime_update on public.guardians for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy guardians_runtime_delete on public.guardians for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));

drop policy if exists school_classes_active_member_tenant on public.school_classes;
create policy school_classes_runtime_select on public.school_classes for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', false)));
create policy school_classes_runtime_insert on public.school_classes for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy school_classes_runtime_update on public.school_classes for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));
create policy school_classes_runtime_delete on public.school_classes for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'academics', true)));

drop policy if exists student_guardians_active_member_tenant on public.student_guardians;
create policy student_guardians_runtime_select on public.student_guardians for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', false)));
create policy student_guardians_runtime_insert on public.student_guardians for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy student_guardians_runtime_update on public.student_guardians for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy student_guardians_runtime_delete on public.student_guardians for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));

drop policy if exists students_active_member_tenant on public.students;
create policy students_runtime_select on public.students for select to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', false)));
create policy students_runtime_insert on public.students for insert to edumanager_runtime with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy students_runtime_update on public.students for update to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true))) with check (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));
create policy students_runtime_delete on public.students for delete to edumanager_runtime using (school_id = nullif(current_setting('app.school_id', true), '')::uuid and (select private.has_runtime_school_subscription_access(nullif(current_setting('app.school_id', true), '')::uuid, 'students', true)));

