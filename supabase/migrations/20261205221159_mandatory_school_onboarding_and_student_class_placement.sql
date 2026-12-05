-- Mandatory school onboarding and class placement guard.
create or replace function public.require_student_class_enrolment()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
 if not exists(select 1 from public.class_enrolments ce join public.school_classes sc on sc.id=ce.class_id and sc.school_id=ce.school_id and sc.academic_year_id=ce.academic_year_id join public.academic_years ay on ay.id=ce.academic_year_id and ay.school_id=ce.school_id where ce.school_id=new.school_id and ce.student_id=new.id and ce.status='active' and sc.status='active' and ay.status='active') then
  raise exception 'A student must be enrolled in an active class and academic year before registration can complete';
 end if;
 return null;
end; $$;
revoke all on function public.require_student_class_enrolment() from public,anon,authenticated,service_role;
drop trigger if exists students_require_class_enrolment on public.students;
create constraint trigger students_require_class_enrolment after insert on public.students deferrable initially deferred for each row execute function public.require_student_class_enrolment();

create or replace function public.complete_school_onboarding(p_school_name text,p_academic_year_name text,p_year_starts_on date,p_year_ends_on date,p_initial_class_name text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare actor_id uuid; app_user_id uuid; new_school_id uuid; base_slug text; final_slug text; suffix integer:=1; new_year_id uuid;
begin
 actor_id:=auth.uid(); if actor_id is null then raise exception 'Authentication is required'; end if;
 select id into app_user_id from public.users where auth_user_id=actor_id and status='active';
 if app_user_id is null then raise exception 'An active EduManager user profile is required'; end if;
 if exists(select 1 from public.school_memberships where user_id=app_user_id and status='active') then raise exception 'This account already has an active school membership'; end if;
 if nullif(btrim(p_school_name),'') is null or nullif(btrim(p_academic_year_name),'') is null or nullif(btrim(p_initial_class_name),'') is null then raise exception 'School name, academic year and first class are required'; end if;
 if p_year_starts_on is null or p_year_ends_on is null or p_year_ends_on<p_year_starts_on then raise exception 'Enter a valid academic year date range'; end if;
 base_slug:=trim(both '-' from left(regexp_replace(lower(btrim(p_school_name)),'[^a-z0-9]+','-','g'),58));
 if length(base_slug)<2 then raise exception 'Please use a longer school name'; end if;
 final_slug:=base_slug;
 while exists(select 1 from public.schools where slug=final_slug) loop final_slug:=left(base_slug,54)||'-'||suffix::text; suffix:=suffix+1; end loop;
 insert into public.schools(name,slug,country_code,timezone,status) values(btrim(p_school_name),final_slug,'MW','Africa/Blantyre','active') returning id into new_school_id;
 insert into public.school_memberships(school_id,user_id,role,status) values(new_school_id,app_user_id,'school_owner','active');
 insert into public.academic_years(school_id,name,starts_on,ends_on,status) values(new_school_id,btrim(p_academic_year_name),p_year_starts_on,p_year_ends_on,'active') returning id into new_year_id;
 insert into public.school_classes(school_id,academic_year_id,name,status) values(new_school_id,new_year_id,btrim(p_initial_class_name),'active');
 return new_school_id;
end; $$;
revoke all on function public.complete_school_onboarding(text,text,date,date,text) from public,anon,authenticated,service_role;
grant execute on function public.complete_school_onboarding(text,text,date,date,text) to authenticated;
