create or replace function public.verify_student_id_for_school(
  p_school_id uuid,
  p_student_id_number text
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    exists (
      select 1
      from public.users u
      join public.school_memberships m on m.user_id = u.id
      join public.students s on s.school_id = m.school_id
      where u.auth_user_id = auth.uid()
        and u.status = 'active'
        and m.school_id = p_school_id
        and m.status = 'active'
        and s.student_id_number = upper(btrim(p_student_id_number))
    );
$$;

revoke all on function public.verify_student_id_for_school(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.verify_student_id_for_school(uuid, text)
  to authenticated;
