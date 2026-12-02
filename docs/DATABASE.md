# EduManager database and runtime status

**Last verified:** 2026-12-03

## Supabase project

- Provider: Supabase
- Project reference: rtcpeatxwuisefdymocp
- Region: eu-west-1
- Database: PostgreSQL 17
- Project status at last check: ACTIVE_HEALTHY

## Applied production migrations

| Migration | Purpose |
|---|---|
| 20261111174756_initial_school_tenancy_foundation | Global users, schools, memberships, domains and audit-event foundation |
| 20261202220653_align_identity_schema_contracts | Align persisted school, membership and domain values with application contracts |
| 20261202220659_supabase_auth_identity_mapping | Map Supabase Auth subjects to internal users and enable read-only identity RLS |
| 20261202221434_school_records_foundation | Academic years, terms, classes, students, guardians, guardian links and class enrolments |
| 20261202221440_school_records_authenticated_read_policies | Read-only school-record access for active school administrators and staff |
| 20261202221854_scope_transaction_rls_to_runtime_role | Restrict transaction-local RLS policies to a dedicated non-login runtime role |

All seven school-record tables were verified with RLS enabled. They currently contain zero rows. No school or student data has been seeded.

## Authentication and API connection

Supabase Auth is the global identity provider for the pilot.

1. The API verifies each bearer access token server-side through the Supabase Auth user endpoint.
2. The verified Auth subject is mapped to exactly one active row in public.users through the unique auth_user_id column. Email is not used as a durable identity key.
3. The API resolves the requested school through persisted active membership and active school records.
4. The API forwards the same user access token to Supabase Data API. PostgreSQL RLS remains the database-level enforcement boundary.

Render API environment:

- SUPABASE_URL
- SUPABASE_PUBLISHABLE_KEY
- API_PORT
- API_HOST
- NODE_VERSION

The API uses the publishable key together with each user's verified access token. It does not use a service-role/secret key or DATABASE_URL. This is an RLS-scoped Data API connection, not a direct PostgreSQL TCP pool.

## Current tables and access rules

### Identity and tenancy

- users: a signed-in user can read only their own mapped application identity.
- school_memberships: a signed-in user can read only their own active memberships.
- schools: a signed-in user can read a school only when they have an active membership.
- school_domains and audit_events: RLS is enabled and no end-user policies or grants are installed. These tables remain closed.

### School records

- academic_years
- academic_terms
- school_classes
- students
- guardians
- student_guardians
- class_enrolments

The initial Data API policy allows read-only access to school_owner, school_admin and school_staff memberships for the same school. No INSERT, UPDATE or DELETE grants are given to anon or authenticated. Teachers, students and guardians do not receive broad school-record access until class, student and guardian relationship-specific policies are implemented.

The school-record tables also retain transaction-local policies for a future direct PostgreSQL application path. Those policies target only the edumanager_runtime role, not PUBLIC or authenticated.

## Runtime-role boundary

edumanager_runtime is a NOLOGIN role with no superuser, database-creation, role-creation or BYPASSRLS privileges. It has no password and is not currently used by the API. It exists only as a scoped policy target for a separately reviewed future direct PostgreSQL runtime connection.

The API currently uses Supabase Auth plus the RLS-protected Data API. Do not add a DATABASE_URL or provision a login member for edumanager_runtime until the direct-connection implementation, least-privilege grants and live isolation tests are reviewed.

## Render API

- Service: edumanager-api-live
- URL: https://edumanager-api-live.onrender.com
- Runtime: Node 22.12.0
- Port: 10000
- Current deployment includes Supabase Auth, tenant resolution, school profile reads and paginated read-only school-record endpoints.

The frontend has not yet been connected to this production API. WEB_ORIGIN should be updated when the frontend is deployed.

## Account provisioning

A Supabase Auth account alone is not an EduManager school account. A trusted onboarding process must create the matching public.users row with auth_user_id and create the school_memberships row. No public self-signup or email-based auto-linking is enabled.

There are currently no users, schools, memberships or school records in the production project. The next end-to-end verification requires a real Auth account and its explicitly provisioned school membership.

## Remaining work

1. Connect the frontend login/session lifecycle to Supabase Auth and the production API.
2. Build the trusted school and first-admin provisioning flow.
3. Add role- and relationship-scoped access for teachers, students and guardians.
4. Add write endpoints only after matching API authorization, database policies and cross-school tests exist.
5. Design a trusted audit-event write path and school-domain verification workflow.
6. Add backups, restore drills, monitoring and operational alerts before a live school pilot.
