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
| 20261202223550_index_school_record_foreign_keys | Add indexes covering composite class-enrolment and guardian-user foreign keys |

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
- Current deployment includes Supabase Auth, tenant resolution, school profile reads, authenticated current-user school membership discovery (GET /api/v1/me/schools) and paginated read-only school-record endpoints.

The web frontend is now deployed on Render at https://edumanager-web-mvtd.onrender.com. Its production build uses the Supabase project URL and publishable key as browser-safe configuration, and calls https://edumanager-api-live.onrender.com for identity verification. The API's WEB_ORIGIN is set to the deployed frontend origin. The static-site service currently tracks feature/web-auth-session-onboarding; PR #73 has been merged to main, and the service branch should be switched to main during the next Render service maintenance pass.

The web entry point now presents a sign-in-only Supabase Auth flow with password reset, persisted PKCE sessions and sign-out. It has no self-registration form. The founder confirmed on 2026-12-03 that the Supabase Auth URL configuration and global signup restriction have been completed in the dashboard. After sign-in, it calls GET /api/v1/me and GET /api/v1/me/schools. The latter returns only the caller's RLS-visible active memberships and the limited school profile fields needed for workspace selection; responses are not cached. It does not render the previous sample-data dashboard. If an Auth identity has no matching public.users mapping, the user sees an account-setup-pending state and no school data is shown.

The Supabase Auth Site URL and redirect allow-list have been configured for https://edumanager-web-mvtd.onrender.com, as confirmed by the founder on 2026-12-03. The available Supabase connector does not expose Auth URL-configuration or Admin invite operations, so the first administrator invitation must be completed through the Supabase Dashboard or a separately reviewed trusted provisioning workflow.

The intended first administrator email has been supplied by the founder. No Auth user, application user, school or membership has been created yet; all four production counts were rechecked as zero on 2026-12-03.

## Account provisioning

A Supabase Auth account alone is not an EduManager school account. A trusted onboarding process must create the matching public.users row with auth_user_id and create the school_memberships row. Email-based auto-linking is not enabled. The frontend has no public self-registration form, and the founder has confirmed that public signup has been disabled in Supabase Auth settings.

There are currently no users, schools, memberships or school records in the production project. The next end-to-end verification requires a real Auth account and its explicitly provisioned school membership.

## Remaining work

1. Configure Supabase Auth Site URL and redirect allow-list for the deployed frontend.
2. Build and test the trusted first-admin invitation and school-provisioning flow.
3. Add role- and relationship-scoped access for teachers, students and guardians.
4. Add write endpoints only after matching API authorization, database policies and cross-school tests exist.
5. Design a trusted audit-event write path and school-domain verification workflow.
6. Add backups, restore drills, monitoring and operational alerts before a live school pilot.
\n\n## Password recovery\n\nThe web client detects the Supabase Auth PASSWORD_RECOVERY event and displays a dedicated password update screen. Password updates require a matching password of at least 10 characters and are submitted directly to Supabase Auth using the active recovery session. This flow is included in PR #76 and deployed to Render.\n