# School-record API read endpoints

All endpoints require a verified Supabase Auth access token in the Authorization: Bearer header and an active membership in the requested school.

## Endpoint

GET /api/v1/schools/{schoolId}/records/{resource}

Allowed resources:

- academic-years
- academic-terms
- classes
- students
- guardians
- student-guardians
- enrolments

Optional query parameters:

- limit: 1–100; defaults to 50
- offset: 0–1,000,000; defaults to 0

Responses use the shape:

{
  "data": [],
  "pagination": {
    "limit": 50,
    "offset": 0
  }
}

## Initial authorization

The API permits school_owner, school_admin and school_staff roles. Database RLS independently checks that the authenticated Supabase identity maps to an active EduManager user with an active membership in the same school and one of those roles.

The first release is read-only. Teachers, students and guardians are not granted broad access to school records; class, student and guardian relationship-specific policies must be implemented before their portals are enabled. No create, update or delete endpoints are exposed.
