import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../../", import.meta.url);
const migration = await readFile(new URL("../../../supabase/migrations/20261231110000_teacher_class_assignment_security.sql", import.meta.url), "utf8");
const academicMigration = await readFile(new URL("../../../supabase/migrations/20261231120000_teacher_academic_scope_guards.sql", import.meta.url), "utf8");
const attendance = await readFile(new URL("../src/Attendance.tsx", import.meta.url), "utf8");
const schedules = await readFile(new URL("../src/SchoolSchedules.tsx", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");
const integration = await readFile(new URL("../../api/test/school-records-migration-postgres.integration.test.ts", import.meta.url), "utf8");

test("teacher class assignments are tenant-scoped and cannot be self-managed", () => {
  assert.match(migration, /create table public\.school_class_teacher_assignments/);
  assert.match(migration, /foreign key \(school_id,class_id,academic_year_id\)/);
  assert.match(migration, /foreign key \(membership_id,school_id\)/);
  assert.match(migration, /Only school owners and administrators can manage class teacher assignments/);
  assert.match(migration, /m\.role='teacher'/);
  assert.match(migration, /create policy students_authenticated_admin_read[\s\S]*?private\.current_user_can_read_student\(school_id,id\)/);
  assert.match(migration, /create policy class_enrolments_authenticated_admin_read[\s\S]*?private\.current_user_has_class_teacher_assignment\(school_id,class_id\)/);
  assert.match(migration, /create policy schedule_entries_active_member_read[\s\S]*?private\.current_user_has_class_teacher_assignment\(school_id,class_id\)/);
});

test("teacher attendance read, reporting and writes enforce the assigned class", () => {
  const guards = migration.match(/You are not assigned to this class/g) ?? [];
  assert.equal(guards.length, 3, "Register read, register write and attendance report must all check the assignment");
  assert.match(migration, /public\.get_my_teaching_classes/);
  assert.match(academicMigration, /private\.current_user_has_class_teacher_assignment\(p_school_id,a\.class_id\)/);
  assert.match(academicMigration, /You are not assigned to this class/g);
  assert.match(academicMigration, /private\.current_user_can_read_student\(p_school_id,p_student_id\)/);
  assert.match(academicMigration, /not private\.current_user_is_school_admin\(p_school_id\)/);
});

test("timetable teacher selections use school membership IDs, not free-text names", () => {
  assert.match(migration, /add column if not exists teacher_membership_id uuid/);
  assert.match(migration, /public\.validate_schedule_entry_teacher/);
  assert.match(migration, /other_entry\.teacher_membership_id=new\.teacher_membership_id/);
  assert.match(schedules, /get_school_staff_directory/);
  assert.match(schedules, /set_school_class_teacher/);
  assert.match(schedules, /teacher_membership_id/);
  assert.doesNotMatch(schedules, /Teacher \(optional\)<input/);
  assert.match(workspace, /canManage=\{canWriteAcademics && \(selectedSchool\?\.role === "school_owner" \|\| selectedSchool\?\.role === "school_admin"\)\}/);
});

test("PostgreSQL integration harness applies and exercises the teacher-scope migration", () => {
  assert.match(integration, /teacherClassAssignmentMigration/);
  assert.match(integration, /unassignedTeacherVisibility/);
  assert.match(integration, /assignedTeacherVisibility/);
  assert.match(integration, /timetableAssignment/);
  assert.match(integration, /Removing a class assignment must immediately revoke/);
});
