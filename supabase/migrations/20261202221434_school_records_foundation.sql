DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'edumanager_runtime') THEN
    EXECUTE 'CREATE ROLE edumanager_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  END IF;
END
$role$;

-- Core school records: academic structure, students and guardians.
-- Repository-only migration. Do not apply to the hosted project until the
-- authentication/runtime-role/RLS rollout is approved and preflighted.

CREATE TABLE public.academic_years (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE RESTRICT,
  name text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'active', 'completed', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT academic_years_date_order CHECK (ends_on >= starts_on),
  CONSTRAINT academic_years_name_nonblank CHECK (length(btrim(name)) > 0),
  CONSTRAINT academic_years_school_name_unique UNIQUE (school_id, name),
  CONSTRAINT academic_years_school_id_unique UNIQUE (school_id, id)
);

CREATE TABLE public.academic_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  name text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'active', 'completed', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT academic_terms_date_order CHECK (ends_on >= starts_on),
  CONSTRAINT academic_terms_name_nonblank CHECK (length(btrim(name)) > 0),
  CONSTRAINT academic_terms_school_year_name_unique
    UNIQUE (school_id, academic_year_id, name),
  CONSTRAINT academic_terms_school_id_unique UNIQUE (school_id, id),
  CONSTRAINT academic_terms_year_same_school_fk
    FOREIGN KEY (school_id, academic_year_id)
    REFERENCES public.academic_years (school_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE public.school_classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  name text NOT NULL,
  level_code text,
  stream text,
  capacity integer CHECK (capacity IS NULL OR capacity > 0),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT school_classes_name_nonblank CHECK (length(btrim(name)) > 0),
  CONSTRAINT school_classes_school_year_name_stream_unique
    UNIQUE NULLS NOT DISTINCT (school_id, academic_year_id, name, stream),
  CONSTRAINT school_classes_school_id_unique UNIQUE (school_id, id),
  CONSTRAINT school_classes_school_id_year_unique UNIQUE (school_id, id, academic_year_id),
  CONSTRAINT school_classes_year_same_school_fk
    FOREIGN KEY (school_id, academic_year_id)
    REFERENCES public.academic_years (school_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE public.students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE RESTRICT,
  admission_number text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  other_names text,
  date_of_birth date,
  admission_date date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('applicant', 'active', 'transferred', 'withdrawn', 'graduated', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT students_admission_number_nonblank CHECK (length(btrim(admission_number)) > 0),
  CONSTRAINT students_first_name_nonblank CHECK (length(btrim(first_name)) > 0),
  CONSTRAINT students_last_name_nonblank CHECK (length(btrim(last_name)) > 0),
  CONSTRAINT students_school_admission_number_unique UNIQUE (school_id, admission_number),
  CONSTRAINT students_school_id_unique UNIQUE (school_id, id)
);

CREATE TABLE public.guardians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE RESTRICT,
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  full_name text NOT NULL,
  phone text,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT guardians_full_name_nonblank CHECK (length(btrim(full_name)) > 0),
  CONSTRAINT guardians_school_id_unique UNIQUE (school_id, id)
);

CREATE UNIQUE INDEX guardians_school_user_unique_idx
  ON public.guardians (school_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE TABLE public.student_guardians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  student_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  relationship text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  can_receive_sms boolean NOT NULL DEFAULT true,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_guardians_relationship_nonblank CHECK (length(btrim(relationship)) > 0),
  CONSTRAINT student_guardians_school_id_unique UNIQUE (school_id, id),
  CONSTRAINT student_guardians_student_guardian_unique UNIQUE (school_id, student_id, guardian_id),
  CONSTRAINT student_guardians_student_same_school_fk
    FOREIGN KEY (school_id, student_id)
    REFERENCES public.students (school_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT student_guardians_guardian_same_school_fk
    FOREIGN KEY (school_id, guardian_id)
    REFERENCES public.guardians (school_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX student_guardians_one_primary_per_student_idx
  ON public.student_guardians (school_id, student_id)
  WHERE is_primary;

CREATE TABLE public.class_enrolments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  student_id uuid NOT NULL,
  class_id uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  end_date date,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'transferred', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_enrolments_date_order CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT class_enrolments_school_id_unique UNIQUE (school_id, id),
  CONSTRAINT class_enrolments_student_class_year_unique
    UNIQUE (school_id, student_id, class_id, academic_year_id),
  CONSTRAINT class_enrolments_student_same_school_fk
    FOREIGN KEY (school_id, student_id)
    REFERENCES public.students (school_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT class_enrolments_class_year_same_school_fk
    FOREIGN KEY (school_id, class_id, academic_year_id)
    REFERENCES public.school_classes (school_id, id, academic_year_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX class_enrolments_one_active_class_per_student_idx
  ON public.class_enrolments (school_id, student_id)
  WHERE status = 'active';

CREATE INDEX academic_terms_school_year_dates_idx
  ON public.academic_terms (school_id, academic_year_id, starts_on, ends_on);
CREATE INDEX school_classes_school_year_status_idx
  ON public.school_classes (school_id, academic_year_id, status);
CREATE INDEX students_school_name_idx
  ON public.students (school_id, last_name, first_name);
CREATE INDEX guardians_school_phone_idx
  ON public.guardians (school_id, phone);
CREATE INDEX student_guardians_guardian_idx
  ON public.student_guardians (school_id, guardian_id);
CREATE INDEX class_enrolments_school_class_status_idx
  ON public.class_enrolments (school_id, class_id, status);

-- Reuse the timestamp trigger function from the initial identity migration.
CREATE TRIGGER academic_years_set_updated_at
  BEFORE UPDATE ON public.academic_years
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER academic_terms_set_updated_at
  BEFORE UPDATE ON public.academic_terms
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER school_classes_set_updated_at
  BEFORE UPDATE ON public.school_classes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER students_set_updated_at
  BEFORE UPDATE ON public.students
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER guardians_set_updated_at
  BEFORE UPDATE ON public.guardians
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER class_enrolments_set_updated_at
  BEFORE UPDATE ON public.class_enrolments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- RLS is enabled immediately. The only membership row visible to an
-- application request is its own active membership for the installed context.
-- New school-data tables are visible only when both transaction-local identity
-- settings match an active persisted membership. API permissions remain a
-- separate mandatory check; this policy enforces tenant isolation, not roles.
ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guardians ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_guardians ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_enrolments ENABLE ROW LEVEL SECURITY;

CREATE POLICY school_memberships_active_self_read
  ON public.school_memberships
  FOR SELECT
  TO edumanager_runtime
  USING (
    user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
    AND school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND status = 'active'
  );

CREATE POLICY academic_years_active_member_tenant
  ON public.academic_years
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = academic_years.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = academic_years.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY academic_terms_active_member_tenant
  ON public.academic_terms
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = academic_terms.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = academic_terms.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY school_classes_active_member_tenant
  ON public.school_classes
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = school_classes.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = school_classes.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY students_active_member_tenant
  ON public.students
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = students.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = students.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY guardians_active_member_tenant
  ON public.guardians
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = guardians.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = guardians.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY student_guardians_active_member_tenant
  ON public.student_guardians
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = student_guardians.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = student_guardians.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE POLICY class_enrolments_active_member_tenant
  ON public.class_enrolments
  FOR ALL TO edumanager_runtime
  USING (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = class_enrolments.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    school_id = NULLIF((SELECT pg_catalog.current_setting('app.school_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.school_memberships membership
      WHERE membership.school_id = class_enrolments.school_id
        AND membership.user_id = NULLIF((SELECT pg_catalog.current_setting('app.user_id', true)), '')::uuid
        AND membership.status = 'active'
    )
  );

-- No browser or privileged Supabase service-role grants are added here.
-- A dedicated non-BYPASSRLS application role must receive narrowly scoped
-- grants only after the runtime credential strategy is approved.
REVOKE ALL ON TABLE
  public.academic_years,
  public.academic_terms,
  public.school_classes,
  public.students,
  public.guardians,
  public.student_guardians,
  public.class_enrolments
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_updated_at()
FROM PUBLIC, anon, authenticated, service_role;
