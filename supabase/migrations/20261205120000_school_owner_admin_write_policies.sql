-- Allow school owners and administrators to create and update core academic records.
-- Tenant and role checks are enforced by RLS; no service-role access is granted.

grant insert, update on public.academic_years, public.academic_terms, public.school_classes, public.students to authenticated;

create policy academic_years_authenticated_admin_insert on public.academic_years for insert to authenticated
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_years.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));
create policy academic_years_authenticated_admin_update on public.academic_years for update to authenticated
using (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_years.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())))
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_years.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));

create policy academic_terms_authenticated_admin_insert on public.academic_terms for insert to authenticated
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_terms.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));
create policy academic_terms_authenticated_admin_update on public.academic_terms for update to authenticated
using (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_terms.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())))
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=academic_terms.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));

create policy school_classes_authenticated_admin_insert on public.school_classes for insert to authenticated
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=school_classes.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));
create policy school_classes_authenticated_admin_update on public.school_classes for update to authenticated
using (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=school_classes.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())))
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=school_classes.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));

create policy students_authenticated_admin_insert on public.students for insert to authenticated
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=students.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));
create policy students_authenticated_admin_update on public.students for update to authenticated
using (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=students.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())))
with check (exists (select 1 from public.school_memberships m join public.users u on u.id=m.user_id where m.school_id=students.school_id and m.status='active' and m.role in ('school_owner','school_admin') and u.status='active' and u.auth_user_id=(select auth.uid())));
