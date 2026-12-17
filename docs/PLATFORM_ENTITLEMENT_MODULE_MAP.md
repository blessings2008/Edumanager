# EduManager Platform Entitlement Module Map

**Status:** Engineering mapping proposal; not an approved commercial plan catalogue.
**Purpose:** Define consistent technical feature keys and identify every current access path that must be covered before subscription enforcement can be enabled.

## Non-negotiable separation

Platform entitlements decide whether a school subscription includes a capability. Existing school membership permissions decide whether a particular user may perform an action within that capability. Both checks must pass.

A hidden navigation item, React conditional, API route check, or successful subscription lookup is not a security boundary by itself. Direct Supabase table access and RPCs must also enforce the platform entitlement at the database boundary.

The current entitlement evaluator is service-role-only and its global rollout switch is OFF. It does not yet protect individual module operations. Do not enable the switch until all required enforcement surfaces below are covered and tested.

## Proposed canonical feature keys

| Key | Workspace capability | Included surfaces |
| --- | --- | --- |
| `students` | Student information management | Student register, profiles, guardians, enrolments and student records |
| `academics` | Academic administration and learning | Academic years/terms, classes, subjects, class-subject assignments, assessments, grade bands, marks, published results and schedules/timetables |
| `attendance` | Attendance management | Student registers, attendance submissions, reports, staff attendance and parent absence alerts |
| `finance` | School fee management | Fee structures, fee invoices, payment recording, adjustments, receipts and fee collection reports |
| `staff` | Staff administration | Staff directory, profiles, documents, leave requests, leave balances/policies and staff attendance |
| `payroll` | Payroll management | Compensation history, pay items, payroll runs, approval, payslips and payroll reports |
| `communications` | School notices and messaging | Notices, publication and related school communication surfaces |
| `transfers` | Inter-school student transfers | Transfer initiation, acceptance and decline workflows |
| `parent_portal` | Parent self-service | Parent access-code setup/verification, parent session, fee/result/notice views and parent alerts |

The Overview dashboard, account authentication, school switching, school invitations and subscription/billing views are platform/core administration surfaces, not separately billable feature keys in this proposal. Platform billing remains Founder-only. A school subscription view remains read-only for authorised school owners/admins.

These keys describe technical capabilities only. They do not decide which plan includes them, what a plan costs, or whether any school is entitled to them.

## Current enforcement surfaces discovered

### API-backed routes

| Current route family | Proposed key | Required enforcement |
| --- | --- | --- |
| `GET /api/v1/schools/:schoolId/records/students` and student record/profile operations | `students` | Check entitlement after authenticated tenant resolution and before reading or writing student data. |
| `GET /api/v1/schools/:schoolId/records/academic-years`, `academic-terms`, `classes`, `enrolments` | `academics` | Check before returning academic setup records. |
| `/api/v1/schools/:schoolId/finance/**` | `finance` | Check entitlement in addition to existing `finance:read` / `finance:write` permissions. |

The generic records endpoint must map each allow-listed resource to exactly one key. Unknown resources must remain rejected; never infer a key from an arbitrary client-supplied string.

### Direct Supabase and RPC-backed workspace modules

These components currently call Supabase directly, so API-only middleware would leave a bypass.

| Workspace component | Current database access | Proposed key |
| --- | --- | --- |
| `Attendance.tsx` | `get_student_attendance_register`, `get_student_attendance_report`, `get_staff_attendance_register`, `get_parent_absence_alerts`, `save_student_attendance_register`, `save_staff_attendance_register` | `attendance` |
| `Assessments.tsx` | `get_school_assessments`, `get_school_class_subjects`, `get_school_grade_bands`, `get_school_assessment_register`, assessment/score/grade-band save, delete and reopen RPCs | `academics` |
| `AcademicSubjects.tsx` | `get_school_subjects`, `get_school_class_subjects`, subject save and class-subject assignment RPCs | `academics` |
| `SchoolSchedules.tsx` | Direct reads/writes to `school_schedules` and `schedule_entries` | `academics` |
| `StaffManagement.tsx` | Staff directory/profile, leave request, review and cancellation RPCs | `staff` |
| `StaffDocuments.tsx` | Staff document list/register/delete RPCs | `staff` |
| `StaffLeaveBalances.tsx` | Leave balances/policies and balance/policy mutation RPCs | `staff` |
| `PayrollManagement.tsx` | Payroll staff, runs, compensation, pay items, run lines, create/approve/pay/void RPCs | `payroll` |
| `Notices.tsx` | Notice list and save/publish RPCs | `communications` |
| `StudentTransfers.tsx` | Transfer initiation, acceptance and decline RPCs | `transfers` |
| `StudentProfile.tsx` | Direct reads/writes of students, guardians, student_guardians and class_enrolments; enrolment-change RPC | `students` and/or `academics` according to operation |
| Parent portal routes and database functions | Parent code, session, fee, result and notice access | `parent_portal` |

The main workspace also loads students, academic years/terms, classes and enrolments through the API records endpoint. A route-level check alone is insufficient for the direct Supabase operations listed above.

## Current code coverage after this audit

The API now invokes the trusted entitlement evaluator for:
- The allow-listed school-record endpoint: `students` maps to `students`; academic years, terms, classes and enrolments map to `academics`; guardian-related resources map to `students`.
- Every school finance API route, using the `finance` key.

The API checker uses the caller's verified Supabase JWT and the publishable key. A JWT-bound database wrapper derives the caller with `auth.uid()` and checks the resolved tenant school; no actor ID is accepted from the browser and no service-role secret is needed for this read-only check. It fails closed with a service-unavailable response if the evaluator is missing, malformed or unavailable. A plan denial returns a stable subscription-entitlement 403. The existing school permission checks remain separate.

This is deliberately partial coverage. The direct Supabase/RPC calls listed above are not yet protected by subscription entitlements. Parent portal operations are also not yet wired to the evaluator. The default-off switch means this API middleware currently preserves existing access, but it is ready to deny these API-backed capabilities if a Founder later enables enforcement. Do not enable the global switch while direct database paths remain unprotected.

## Required implementation design

1. **One canonical registry:** keep the key list and resource/component mapping in a typed, tested contract. Reject unknown keys and unknown resource mappings.
2. **Server-side API guard:** after authentication and tenant resolution, evaluate the key using the authenticated user's identity and the selected school. Return a stable `403` response when the feature is not included. Preserve existing user-permission checks; an entitlement must never grant user permissions.
3. **Database enforcement:** add a narrowly scoped database helper that derives the caller from `auth.uid()`, verifies active membership, and checks the same entitlement decision. Use it inside the existing RLS policies and security-definer RPCs for all direct Supabase module surfaces. Do not expose the service-role evaluator to browser clients.
4. **No client-controlled identity:** never accept a user ID, Founder flag, entitlement result, plan ID or school membership claim from the browser as proof. The database must resolve the authenticated principal and school membership itself.
5. **Fail-safe and outage behaviour:** while global enforcement is OFF, preserve current access. When explicitly enabled, a missing subscription, missing feature key, inactive school, out-of-period subscription or unavailable settings row must not silently grant a paid feature. Billing-read failures must not mutate subscription state.
6. **Quantitative limits:** implement separately from boolean feature flags. Define semantics, units, scope, active/inactive treatment, concurrency and over-limit behaviour before enforcing student/staff/class/storage caps. Do not infer limits from plan names.
7. **Audit and rollout:** retain Founder-only, idempotent, audited control. Test a school-by-school dry run before any enforcement activation. The switch remains OFF until feature mapping, database coverage, limits policy and customer communication are approved.

## Acceptance tests before enabling enforcement

- Every feature key has a known route/RPC/table mapping; no unclassified module data path remains.
- Included feature + authorised user succeeds.
- Excluded feature + otherwise authorised user is denied at the API and database layers.
- Included feature + user lacking the relevant school permission is still denied.
- Cross-school identifiers cannot borrow another school's subscription or entitlement.
- Direct PostgREST table access and direct RPC calls cannot bypass entitlement checks.
- Parent portal checks the student's school subscription without disclosing whether a student ID or parent credential exists.
- School switching and account switching cannot retain cached entitlement decisions from the previous school/user.
- A missing/expired/inactive subscription is denied only when enforcement is deliberately enabled.
- Quantitative limit boundary, concurrent create and rollback tests pass.
- Default-off migration preserves all existing school access.
- A dry-run report identifies affected schools before the Founder explicitly enables rollout.

## Out of scope until separately approved

No plan-to-feature inclusions, prices, taxes, trials, grace periods, renewal terms, over-limit fees, suspension timing, or provider payment rules are defined here. This document is an engineering access map, not a commercial commitment.
