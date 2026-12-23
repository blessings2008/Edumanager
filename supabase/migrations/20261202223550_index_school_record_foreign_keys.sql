-- Cover foreign-key lookups that were reported by the Supabase performance advisor.
-- The guardians index is partial because user_id is nullable.
CREATE INDEX IF NOT EXISTS class_enrolments_school_class_year_fk_idx
  ON public.class_enrolments (school_id, class_id, academic_year_id);

CREATE INDEX IF NOT EXISTS guardians_user_id_fk_idx
  ON public.guardians (user_id)
  WHERE user_id IS NOT NULL;
