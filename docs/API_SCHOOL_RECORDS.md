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


## Current user's school memberships

GET /api/v1/me/schools

Returns the signed-in user's active school memberships and the RLS-visible school profile fields required to choose a workspace. The user ID is derived from the verified Supabase Auth session; callers cannot supply another user ID. The API queries memberships using the same user bearer token so database RLS remains the final access boundary.

Response:

```json
{
  "data": [
    {
      "id": "school-uuid",
      "name": "Example School",
      "slug": "example-school",
      "role": "school_admin",
      "countryCode": "MW",
      "timezone": "Africa/Blantyre",
      "status": "active"
    }
  ]
}
```

The response is marked `Cache-Control: no-store`. An account with no active memberships receives an empty `data` array.
