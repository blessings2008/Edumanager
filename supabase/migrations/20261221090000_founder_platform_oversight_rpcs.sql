-- Founder-only read endpoints for the platform Control Centre.
-- These RPCs are server-only: each call requires service_role and re-verifies the Founder identity.

CREATE OR REPLACE FUNCTION public.platform_admin_control_centre_overview(p_actor_auth_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  ignored_app_user_id uuid;
  result jsonb;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT jsonb_build_object(
    'schoolsTotal', (SELECT count(*) FROM public.schools),
    'schoolsActive', (SELECT count(*) FROM public.schools WHERE status = 'active'),
    'usersTotal', (SELECT count(*) FROM public.users),
    'usersActive', (SELECT count(*) FROM public.users WHERE status = 'active'),
    'membershipsActive', (SELECT count(*) FROM public.school_memberships WHERE status = 'active'),
    'studentsTotal', (SELECT count(*) FROM public.students),
    'subscriptionsActive', (SELECT count(*) FROM private.school_subscriptions WHERE status IN ('active','trialing') AND starts_at <= now() AND current_period_start IS NOT NULL AND current_period_start <= now() AND current_period_end IS NOT NULL AND current_period_end > now()),
    'subscriptionsTrialing', (SELECT count(*) FROM private.school_subscriptions WHERE status = 'trialing' AND starts_at <= now() AND current_period_start IS NOT NULL AND current_period_start <= now() AND current_period_end IS NOT NULL AND current_period_end > now()),
    'auditEventsLast30Days', (SELECT count(*) FROM public.audit_events WHERE created_at >= now() - interval '30 days')
  ) INTO result;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.platform_admin_list_users(
  p_actor_auth_user_id uuid,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  ignored_app_user_id uuid;
  search_term text := nullif(left(btrim(coalesce(p_search, '')), 100), '');
  result jsonb;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC, user_id), '[]'::jsonb)
  INTO result
  FROM (
    SELECT
      u.id AS user_id,
      u.created_at,
      jsonb_build_object(
        'userId', u.id,
        'fullName', u.full_name,
        'email', u.email,
        'status', u.status,
        'createdAt', u.created_at,
        'memberships', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'schoolId', s.id,
            'schoolName', s.name,
            'role', m.role,
            'status', m.status
          ) ORDER BY s.name), '[]'::jsonb)
          FROM public.school_memberships m
          JOIN public.schools s ON s.id = m.school_id
          WHERE m.user_id = u.id
        )
      ) AS row_data
    FROM public.users u
    WHERE search_term IS NULL
      OR u.email ILIKE '%' || search_term || '%'
      OR coalesce(u.full_name, '') ILIKE '%' || search_term || '%'
      OR EXISTS (
        SELECT 1 FROM public.school_memberships sm
        JOIN public.schools ss ON ss.id = sm.school_id
        WHERE sm.user_id = u.id AND ss.name ILIKE '%' || search_term || '%'
      )
    ORDER BY u.created_at DESC, u.id
    LIMIT greatest(1, least(coalesce(p_limit, 50), 100))
    OFFSET greatest(0, least(coalesce(p_offset, 0), 10000))
  ) q;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.platform_admin_list_audit_events(
  p_actor_auth_user_id uuid,
  p_search text DEFAULT NULL,
  p_school_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  ignored_app_user_id uuid;
  search_term text := nullif(left(btrim(coalesce(p_search, '')), 100), '');
  result jsonb;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC, event_id DESC), '[]'::jsonb)
  INTO result
  FROM (
    SELECT
      a.id AS event_id,
      a.created_at,
      jsonb_build_object(
        'id', a.id,
        'schoolId', a.school_id,
        'schoolName', s.name,
        'actorUserId', a.actor_user_id,
        'actorName', u.full_name,
        'actorEmail', u.email,
        'action', a.action,
        'entityType', a.entity_type,
        'entityId', a.entity_id,
        'createdAt', a.created_at
      ) AS row_data
    FROM public.audit_events a
    LEFT JOIN public.schools s ON s.id = a.school_id
    LEFT JOIN public.users u ON u.id = a.actor_user_id
    WHERE (p_school_id IS NULL OR a.school_id = p_school_id)
      AND (
        search_term IS NULL
        OR a.action ILIKE '%' || search_term || '%'
        OR a.entity_type ILIKE '%' || search_term || '%'
        OR a.entity_id::text ILIKE '%' || search_term || '%' 
        OR coalesce(s.name, '') ILIKE '%' || search_term || '%'
        OR coalesce(u.full_name, '') ILIKE '%' || search_term || '%'
        OR coalesce(u.email, '') ILIKE '%' || search_term || '%'
      )
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT greatest(1, least(coalesce(p_limit, 50), 100))
    OFFSET greatest(0, least(coalesce(p_offset, 0), 10000))
  ) q;
  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_admin_control_centre_overview(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_admin_list_users(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_admin_list_audit_events(uuid, text, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_control_centre_overview(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_admin_list_users(uuid, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_admin_list_audit_events(uuid, text, uuid, integer, integer) TO service_role;
