-- Keep the Founder account's existing school permissions, but do not present it as ordinary school staff.
-- Founder actions remain attributable through the existing audit trail.
-- The UUID below is the configured Supabase Auth subject for the platform Founder account.

CREATE OR REPLACE FUNCTION public.get_school_staff_directory(p_school_id uuid)
RETURNS TABLE(
  membership_id uuid, user_id uuid, full_name text, email text, member_role text,
  member_status text, employee_number text, job_title text, department text,
  employment_type text, employment_status text, start_date date, end_date date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT private.has_school_permission(p_school_id, 'staff:read') THEN
    RAISE EXCEPTION 'You do not have permission to view the staff directory';
  END IF;

  RETURN QUERY
  SELECT m.id, m.user_id, u.full_name, u.email, m.role, m.status,
    p.employee_number, p.job_title, p.department, p.employment_type,
    p.employment_status, p.start_date, p.end_date
  FROM public.school_memberships m
  JOIN public.users u ON u.id = m.user_id AND u.status = 'active'
  LEFT JOIN public.school_staff_profiles p
    ON p.school_id = m.school_id AND p.membership_id = m.id
  WHERE m.school_id = p_school_id
    AND m.status IN ('active', 'suspended')
    AND m.role IN ('school_owner', 'school_admin', 'teacher', 'school_staff', 'staff')
    AND u.auth_user_id <> '0f010e28-cfeb-4bef-845c-fc548dc07167'::uuid
  ORDER BY CASE m.status WHEN 'active' THEN 0 ELSE 1 END, m.role, u.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION private.list_school_people(p_school_id uuid)
RETURNS TABLE(
  record_type text, id uuid, user_id uuid, email text, full_name text, role text,
  status text, created_at timestamptz, expires_at timestamptz,
  permissions text[], role_permissions text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  actor_user_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  SELECT u.id INTO actor_user_id
  FROM public.users u
  WHERE u.auth_user_id = auth.uid() AND u.status = 'active';

  IF actor_user_id IS NULL OR NOT private.has_school_permission(p_school_id, 'users:manage') THEN
    RAISE EXCEPTION 'You do not have permission to view this school directory';
  END IF;

  RETURN QUERY
    SELECT 'member'::text, m.id, m.user_id, u.email, u.full_name,
      m.role, m.status, m.created_at, NULL::timestamptz,
      private.school_member_effective_permissions(m.school_id, m.user_id),
      private.school_role_permissions(m.role)
    FROM public.school_memberships m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.school_id = p_school_id
      AND u.auth_user_id <> '0f010e28-cfeb-4bef-845c-fc548dc07167'::uuid
    UNION ALL
    SELECT 'invitation'::text, i.id, i.accepted_user_id, i.email, NULL::text,
      i.role,
      CASE WHEN i.status = 'pending' AND i.expires_at <= now() THEN 'expired' ELSE i.status END,
      i.created_at, i.expires_at,
      private.school_role_permissions(i.role),
      private.school_role_permissions(i.role)
    FROM public.school_invitations i
    WHERE i.school_id = p_school_id AND i.status <> 'accepted'
    ORDER BY 8 DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_school_staff_leave_requests(p_school_id uuid)
RETURNS TABLE(
  request_id uuid, membership_id uuid, staff_name text, employee_number text,
  leave_type text, start_date date, end_date date, reason text, request_status text,
  review_note text, reviewed_at timestamptz, created_at timestamptz, is_own boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  actor_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT private.has_school_permission(p_school_id, 'users:manage') THEN
    RAISE EXCEPTION 'You do not have permission to review school staff leave requests';
  END IF;

  SELECT u.id INTO actor_id
  FROM public.users u
  WHERE u.auth_user_id = auth.uid() AND u.status = 'active';

  RETURN QUERY
  SELECT r.id, r.membership_id, u.full_name, p.employee_number, r.leave_type,
    r.start_date, r.end_date, r.reason, r.status, r.review_note, r.reviewed_at,
    r.created_at, (m.user_id = actor_id)
  FROM public.school_staff_leave_requests r
  JOIN public.school_memberships m ON m.id = r.membership_id AND m.school_id = r.school_id
  JOIN public.users u ON u.id = m.user_id
  LEFT JOIN public.school_staff_profiles p ON p.school_id = m.school_id AND p.membership_id = m.id
  WHERE r.school_id = p_school_id
    AND u.auth_user_id <> '0f010e28-cfeb-4bef-845c-fc548dc07167'::uuid
  ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, r.start_date;
END;
$function$;
