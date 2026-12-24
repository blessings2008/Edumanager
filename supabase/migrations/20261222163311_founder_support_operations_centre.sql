-- Founder Support & Operations Centre.
-- Support tickets are platform-owned operational records, not school records.
-- All reads and writes pass through server-only RPCs that re-check Founder identity.

CREATE SEQUENCE IF NOT EXISTS public.platform_support_ticket_number_seq;

CREATE TABLE public.platform_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number text NOT NULL UNIQUE,
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE RESTRICT,
  reporter_name text NOT NULL,
  reporter_email text,
  category text NOT NULL CHECK (category IN ('academic','student_records','finance','access','technical','administration','feature_request','other')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical','high','normal','low')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','investigating','waiting_on_school','escalated','resolved','closed')),
  title text NOT NULL CHECK (length(title) BETWEEN 5 AND 180),
  description text NOT NULL CHECK (length(description) BETWEEN 10 AND 5000),
  assignee text,
  resolution text,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_by_auth_user_id uuid NOT NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX platform_support_tickets_status_created_idx ON public.platform_support_tickets(status, created_at DESC);
CREATE INDEX platform_support_tickets_school_created_idx ON public.platform_support_tickets(school_id, created_at DESC);
CREATE INDEX platform_support_tickets_priority_status_idx ON public.platform_support_tickets(priority, status);

CREATE TABLE public.platform_support_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.platform_support_tickets(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility = 'internal'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_support_notes_ticket_created_idx ON public.platform_support_notes(ticket_id, created_at DESC);

CREATE TRIGGER platform_support_tickets_set_updated_at
  BEFORE UPDATE ON public.platform_support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.platform_support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_support_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_support_tickets, public.platform_support_notes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.platform_support_tickets, public.platform_support_notes TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.platform_support_ticket_number_seq TO service_role;

CREATE OR REPLACE FUNCTION public.platform_admin_list_support_tickets(
  p_actor_auth_user_id uuid, p_search text DEFAULT NULL, p_status text DEFAULT NULL,
  p_priority text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE ignored_app_user_id uuid; result jsonb;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC), '[]'::jsonb) INTO result
  FROM (
    SELECT t.created_at, jsonb_build_object(
      'id', t.id, 'ticketNumber', t.ticket_number, 'schoolId', t.school_id,
      'schoolName', s.name, 'reporterName', t.reporter_name, 'reporterEmail', t.reporter_email,
      'category', t.category, 'priority', t.priority, 'status', t.status, 'title', t.title,
      'description', t.description, 'assignee', t.assignee, 'resolution', t.resolution,
      'createdAt', t.created_at, 'updatedAt', t.updated_at, 'resolvedAt', t.resolved_at,
      'notes', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', n.id, 'body', n.body, 'authorName', u.full_name, 'createdAt', n.created_at
      ) ORDER BY n.created_at DESC) FROM public.platform_support_notes n
      JOIN public.users u ON u.id = n.author_user_id WHERE n.ticket_id = t.id), '[]'::jsonb)
    ) AS row_data
    FROM public.platform_support_tickets t
    JOIN public.schools s ON s.id = t.school_id
    WHERE (p_status IS NULL OR t.status = p_status)
      AND (p_priority IS NULL OR t.priority = p_priority)
      AND (nullif(btrim(coalesce(p_search,'')), '') IS NULL
        OR t.ticket_number ILIKE '%' || left(btrim(p_search),100) || '%'
        OR t.title ILIKE '%' || left(btrim(p_search),100) || '%'
        OR t.reporter_name ILIKE '%' || left(btrim(p_search),100) || '%'
        OR coalesce(t.reporter_email,'') ILIKE '%' || left(btrim(p_search),100) || '%'
        OR s.name ILIKE '%' || left(btrim(p_search),100) || '%')
    ORDER BY t.created_at DESC, t.id
    LIMIT greatest(1, least(coalesce(p_limit,50),100))
    OFFSET greatest(0, least(coalesce(p_offset,0),10000))
  ) q;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.platform_admin_create_support_ticket(
  p_actor_auth_user_id uuid, p_school_id uuid, p_reporter_name text, p_reporter_email text,
  p_category text, p_priority text, p_title text, p_description text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE ignored_app_user_id uuid; new_id uuid; ticket_no text;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  IF NOT EXISTS (SELECT 1 FROM public.schools WHERE id = p_school_id) THEN
    RAISE EXCEPTION 'School not found' USING ERRCODE = '23503';
  END IF;
  ticket_no := 'EDU-' || lpad(nextval('public.platform_support_ticket_number_seq')::text, 6, '0');
  INSERT INTO public.platform_support_tickets(
    ticket_number, school_id, reporter_name, reporter_email, category, priority, title,
    description, created_by_user_id, created_by_auth_user_id
  ) VALUES (
    ticket_no, p_school_id, btrim(p_reporter_name), nullif(lower(btrim(coalesce(p_reporter_email,''))), ''),
    p_category, p_priority, btrim(p_title), btrim(p_description), ignored_app_user_id, p_actor_auth_user_id
  ) RETURNING id INTO new_id;
  INSERT INTO public.audit_events(school_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (p_school_id, ignored_app_user_id, 'support_ticket_created', 'platform_support_ticket', new_id,
    jsonb_build_object('ticketNumber', ticket_no, 'priority', p_priority, 'category', p_category));
  RETURN jsonb_build_object('id', new_id, 'ticketNumber', ticket_no);
END;
$function$;

CREATE OR REPLACE FUNCTION public.platform_admin_update_support_ticket(
  p_actor_auth_user_id uuid, p_ticket_id uuid, p_status text DEFAULT NULL,
  p_priority text DEFAULT NULL, p_assignee text DEFAULT NULL, p_resolution text DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE ignored_app_user_id uuid; old_row public.platform_support_tickets%ROWTYPE;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT * INTO old_row FROM public.platform_support_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF nullif(btrim(coalesce(p_reason,'')), '') IS NULL OR length(p_reason) > 500 THEN
    RAISE EXCEPTION 'An audit reason is required' USING ERRCODE = '22023';
  END IF;
  UPDATE public.platform_support_tickets SET
    status = coalesce(p_status, status),
    priority = coalesce(p_priority, priority),
    assignee = CASE WHEN p_assignee IS NULL THEN assignee WHEN btrim(p_assignee) = '' THEN NULL ELSE btrim(p_assignee) END,
    resolution = coalesce(nullif(btrim(coalesce(p_resolution,'')), ''), resolution),
    resolved_at = CASE WHEN p_status IN ('resolved','closed') THEN coalesce(resolved_at, now())
      WHEN p_status IS NOT NULL AND p_status NOT IN ('resolved','closed') THEN NULL ELSE resolved_at END
  WHERE id = p_ticket_id;
  INSERT INTO public.audit_events(school_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (old_row.school_id, ignored_app_user_id, 'support_ticket_updated', 'platform_support_ticket', p_ticket_id,
    jsonb_build_object('fromStatus', old_row.status, 'toStatus', coalesce(p_status,old_row.status),
      'fromPriority', old_row.priority, 'toPriority', coalesce(p_priority,old_row.priority),
      'fromAssignee', old_row.assignee, 'toAssignee', CASE WHEN p_assignee IS NULL THEN old_row.assignee ELSE nullif(btrim(p_assignee),'') END,
      'resolutionRecorded', (p_resolution IS NOT NULL AND nullif(btrim(p_resolution),'') IS NOT NULL),
      'reason', btrim(p_reason)));
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.platform_admin_add_support_note(
  p_actor_auth_user_id uuid, p_ticket_id uuid, p_body text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE ignored_app_user_id uuid; note_id uuid; target_school_id uuid;
BEGIN
  ignored_app_user_id := private.assert_platform_founder(p_actor_auth_user_id);
  SELECT school_id INTO target_school_id FROM public.platform_support_tickets WHERE id = p_ticket_id;
  IF target_school_id IS NULL THEN RAISE EXCEPTION 'Ticket not found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.platform_support_notes(ticket_id, author_user_id, body, visibility)
  VALUES (p_ticket_id, ignored_app_user_id, btrim(p_body), 'internal') RETURNING id INTO note_id;
  INSERT INTO public.audit_events(school_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (target_school_id, ignored_app_user_id, 'support_internal_note_added', 'platform_support_ticket', p_ticket_id,
    jsonb_build_object('noteId', note_id));
  RETURN note_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_admin_list_support_tickets(uuid,text,text,text,integer,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_admin_create_support_ticket(uuid,uuid,text,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_admin_update_support_ticket(uuid,uuid,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_admin_add_support_note(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_list_support_tickets(uuid,text,text,text,integer,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_admin_create_support_ticket(uuid,uuid,text,text,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_admin_update_support_ticket(uuid,uuid,text,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_admin_add_support_note(uuid,uuid,text) TO service_role;
