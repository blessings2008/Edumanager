# ADR-0002: Supabase Auth and RLS-scoped API access

- **Status:** Accepted for the pilot foundation
- **Date:** 2026-12-03
- **Decision owner:** Founder
- **Supersedes:** ADR-0001's provider-neutral evaluation hold for the pilot implementation

## Decision

Use Supabase Auth as EduManager's global identity provider. The API accepts a Supabase user access token in the Authorization: Bearer header and verifies it server-side against the project's Auth endpoint. The verified Auth subject is mapped to public.users.auth_user_id; email address is not used as the identity key.

The API then uses the same user access token and the project's publishable key for Supabase Data API reads. PostgreSQL RLS remains the enforcement boundary. The API never uses a service-role/secret key for user-scoped reads.

## Environment

Required API variables:

- SUPABASE_URL
- SUPABASE_PUBLISHABLE_KEY

The API does not require DATABASE_URL for this access path. The existing PostgreSQL transaction helpers remain available for a separately reviewed future direct-connection strategy; they are not part of the current request path.

## Initial access scope

The first migration adds a unique nullable auth_user_id mapping to public.users and read-only RLS policies for:

- A user reading only their own application user row.
- A user reading only their own active school memberships.
- A user reading only schools for which they have an active membership.

Only SELECT is granted to the Supabase authenticated role on those three tables. No browser write permissions, public signup provisioning, audit-event access or school-record write access is added.

## Account provisioning

An Auth account alone is not an EduManager account. A trusted school/platform onboarding process must create the corresponding public.users row with its Auth subject mapping and create the school membership. No automatic self-provisioning or email-based account linking is enabled by this change.

## Remaining security work

- Add and test role-specific RLS policies for academic years, terms, classes, students, guardians, guardian links and enrolments before exposing those tables.
- Implement account invitation, recovery, logout and frontend session lifecycle.
- Verify two-school isolation against real PostgreSQL/Supabase requests.
- Add write routes only after role-specific API authorization and RLS checks are complete.
- Keep audit events inaccessible to end users; write them through a separately designed trusted path.

The pilot API remains fail-closed if Supabase configuration is missing, the Auth token is invalid, the Auth subject has no application user mapping, or the requested school lacks an active membership.
